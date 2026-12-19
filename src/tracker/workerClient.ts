/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {queryDeliveries} from './query.ts';
import {computeRiderZoneTelemetry} from './telemetry.ts';
import {
  DeliveryRecord,
  ExecutionEngine,
  FilterCriteria,
  TrackerConfig,
  WorkerQueryBundle,
} from './types.ts';
import {validateWorkerResponse, WorkerRequest} from './workerProtocol.ts';

export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  addEventListener(type: 'error', listener: (event: Event) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'error', listener: (event: Event) => void): void;
}

export type WorkerFactory = () => WorkerLike;

export interface WorkerClientStatus {
  readonly engine: ExecutionEngine;
  readonly fallbackReason: string | null;
  readonly consecutiveFailures: number;
  readonly datasetSynced: boolean;
  readonly workerSyncMs: number;
}

export interface TrackerWorkerClient {
  syncDataset(records: readonly DeliveryRecord[], config: TrackerConfig): Promise<WorkerClientStatus>;
  prependRecord(record: DeliveryRecord): Promise<WorkerClientStatus>;
  query(criteria: FilterCriteria): Promise<WorkerQueryBundle>;
  getStatus(): WorkerClientStatus;
  dispose(): void;
}

interface PendingRequest {
  readonly requestId: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly timeoutId: ReturnType<typeof setTimeout>;
}

function defaultWorkerFactory(): WorkerLike {
  if (typeof Worker === 'undefined') {
    throw new Error('Web Workers are unavailable in this runtime.');
  }
  return new Worker(new URL('./query.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

export function createTrackerWorkerClient(
  initialConfig: TrackerConfig,
  factory: WorkerFactory = defaultWorkerFactory,
): TrackerWorkerClient {
  let config = initialConfig;
  let localDataset: DeliveryRecord[] = [];
  let worker: WorkerLike | null = null;
  let engine: ExecutionEngine = config.worker.enabled ? 'worker' : 'main-thread-fallback';
  let fallbackReason: string | null = config.worker.enabled
    ? null
    : 'Web Worker disabled by config/tracker-config.json.';
  let consecutiveFailures = 0;
  let datasetSynced = false;
  let workerSyncMs = 0;
  let nextRequestId = 1;
  const pending = new Map<number, PendingRequest>();

  const onMessage = (event: MessageEvent<unknown>): void => {
    const checked = validateWorkerResponse(event?.data);
    if (!checked.ok || !checked.value) {
      recordFailure(checked.issues[0]?.message ?? 'Malformed message from Web Worker.');
      return;
    }
    const msg = checked.value;
    const entry = pending.get(msg.requestId);
    if (!entry) {
      // Stale or already-settled response; discard cleanly
      return;
    }
    clearTimeout(entry.timeoutId);
    pending.delete(msg.requestId);

    if (msg.type === 'error') {
      entry.reject(new Error(msg.message));
      return;
    }
    consecutiveFailures = 0;
    entry.resolve(msg);
  };

  const onError = (): void => {
    recordFailure('Web Worker encountered a runtime error.');
  };

  function clearPending(reason: string): void {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timeoutId);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  }

  function terminateWorker(): void {
    if (worker) {
      try {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        worker.terminate();
      } catch {
        // Ignore cleanup errors
      }
      worker = null;
    }
  }

  function activateFallback(reason: string): void {
    engine = 'main-thread-fallback';
    fallbackReason = reason;
    datasetSynced = false;
    terminateWorker();
    clearPending(reason);
  }

  function recordFailure(reason: string): void {
    consecutiveFailures++;
    if (consecutiveFailures >= config.worker.maxConsecutiveFailures) {
      activateFallback(`${reason} Switched to main-thread fallback.`);
    } else {
      clearPending(reason);
    }
  }

  function ensureWorker(): WorkerLike | null {
    if (engine === 'main-thread-fallback' || !config.worker.enabled) {
      return null;
    }
    if (worker) {
      return worker;
    }
    try {
      const instance = factory();
      instance.addEventListener('message', onMessage);
      instance.addEventListener('error', onError);
      worker = instance;
      return worker;
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Unable to start Web Worker.';
      activateFallback(`${reason} Running on main-thread fallback.`);
      return null;
    }
  }

  function sendRequest<T>(payload: WorkerRequest): Promise<T> {
    const instance = ensureWorker();
    if (!instance) {
      return Promise.reject(new Error(fallbackReason ?? 'Web Worker unavailable.'));
    }

    return new Promise<T>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        pending.delete(payload.requestId);
        recordFailure(`Worker request timed out after ${config.worker.requestTimeoutMs}ms.`);
        reject(new Error('Worker request timed out.'));
      }, config.worker.requestTimeoutMs);

      pending.set(payload.requestId, {
        requestId: payload.requestId,
        resolve: (value) => resolve(value as T),
        reject,
        timeoutId,
      });

      try {
        instance.postMessage(payload);
      } catch (err) {
        clearTimeout(timeoutId);
        pending.delete(payload.requestId);
        const msg = err instanceof Error ? err.message : 'Failed to post message to Web Worker.';
        recordFailure(msg);
        reject(new Error(msg));
      }
    });
  }

  function runFallbackQuery(criteria: FilterCriteria, roundTripStartMs: number): WorkerQueryBundle {
    const queryResult = queryDeliveries(localDataset, criteria, config);
    const telemetry = computeRiderZoneTelemetry(queryResult.records, config);
    const roundTripMs = performance.now() - roundTripStartMs;
    return {
      queryResult,
      telemetry,
      engine: 'main-thread-fallback',
      roundTripMs,
      computeTimeMs: queryResult.totalQueryTimeMs + telemetry.telemetryTimeMs,
      fallbackReason,
    };
  }

  return {
    async syncDataset(records: readonly DeliveryRecord[], nextConfig: TrackerConfig): Promise<WorkerClientStatus> {
      config = nextConfig;
      localDataset = Array.isArray(records) ? [...records] : [];

      if (!config.worker.enabled) {
        activateFallback('Web Worker disabled by config/tracker-config.json.');
        return this.getStatus();
      }

      if (engine === 'main-thread-fallback') {
        return this.getStatus();
      }

      if (localDataset.length > config.worker.maxPayloadRecords) {
        activateFallback(`Dataset exceeds worker payload limit (${config.worker.maxPayloadRecords}).`);
        return this.getStatus();
      }

      const requestId = nextRequestId++;
      try {
        const res = await sendRequest<{type: 'init_ack'; recordCount: number; syncTimeMs: number}>({
          type: 'init',
          requestId,
          config,
          records: localDataset,
        });
        datasetSynced = true;
        workerSyncMs = res.syncTimeMs;
      } catch {
        datasetSynced = false;
      }
      return this.getStatus();
    },

    async prependRecord(record: DeliveryRecord): Promise<WorkerClientStatus> {
      localDataset.unshift(record);
      if (engine !== 'worker' || !datasetSynced) {
        return this.getStatus();
      }
      const requestId = nextRequestId++;
      try {
        const res = await sendRequest<{type: 'init_ack'; recordCount: number; syncTimeMs: number}>({
          type: 'prepend',
          requestId,
          record,
        });
        workerSyncMs = res.syncTimeMs;
      } catch {
        // Fallback already handles localDataset seamlessly
      }
      return this.getStatus();
    },

    async query(criteria: FilterCriteria): Promise<WorkerQueryBundle> {
      const roundTripStart = performance.now();
      const requestId = nextRequestId++;

      if (engine === 'worker' && datasetSynced) {
        try {
          const res = await sendRequest<{
            type: 'query_result';
            requestId: number;
            queryResult: WorkerQueryBundle['queryResult'];
            telemetry: WorkerQueryBundle['telemetry'];
            computeTimeMs: number;
          }>({
            type: 'query',
            requestId,
            criteria,
          });
          return {
            queryResult: res.queryResult,
            telemetry: res.telemetry,
            engine: 'worker',
            roundTripMs: performance.now() - roundTripStart,
            computeTimeMs: res.computeTimeMs,
            fallbackReason: null,
          };
        } catch {
          return runFallbackQuery(criteria, roundTripStart);
        }
      }

      return runFallbackQuery(criteria, roundTripStart);
    },

    getStatus(): WorkerClientStatus {
      return {
        engine,
        fallbackReason,
        consecutiveFailures,
        datasetSynced,
        workerSyncMs,
      };
    },

    dispose(): void {
      clearPending('Worker client disposed.');
      terminateWorker();
    },
  };
}
