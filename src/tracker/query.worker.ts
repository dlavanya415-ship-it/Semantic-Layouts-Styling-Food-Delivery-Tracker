/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {FALLBACK_CONFIG} from './config.ts';
import {queryDeliveries} from './query.ts';
import {computeRiderZoneTelemetry} from './telemetry.ts';
import {DeliveryRecord, TrackerConfig} from './types.ts';
import {validateWorkerRequest, WorkerResponse} from './workerProtocol.ts';

interface WorkerScopeMinimal {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: WorkerResponse): void;
}

const workerScope = self as unknown as WorkerScopeMinimal;

let activeConfig: TrackerConfig = FALLBACK_CONFIG;
let activeRecords: DeliveryRecord[] = [];

function safePost(response: WorkerResponse): void {
  try {
    workerScope.postMessage(response);
  } catch {
    // Ignore detached worker channel errors
  }
}

workerScope.onmessage = (event: MessageEvent<unknown>) => {
  const checked = validateWorkerRequest(event?.data, activeConfig);
  if (!checked.ok || !checked.value) {
    const rawId =
      event?.data && typeof event.data === 'object' && 'requestId' in event.data
        ? Number((event.data as {requestId?: unknown}).requestId)
        : 0;
    safePost({
      type: 'error',
      requestId: Number.isInteger(rawId) && rawId > 0 ? rawId : 0,
      message: checked.issues[0]?.message ?? 'Invalid worker message received.',
    });
    return;
  }

  const req = checked.value;
  try {
    if (req.type === 'init') {
      const started = performance.now();
      activeConfig = req.config;
      activeRecords = [...req.records];
      safePost({
        type: 'init_ack',
        requestId: req.requestId,
        recordCount: activeRecords.length,
        syncTimeMs: performance.now() - started,
      });
      return;
    }

    if (req.type === 'prepend') {
      const started = performance.now();
      activeRecords.unshift(req.record);
      safePost({
        type: 'init_ack',
        requestId: req.requestId,
        recordCount: activeRecords.length,
        syncTimeMs: performance.now() - started,
      });
      return;
    }

    if (req.type === 'query') {
      const started = performance.now();
      const queryResult = queryDeliveries(activeRecords, req.criteria, activeConfig);
      const telemetry = computeRiderZoneTelemetry(queryResult.records, activeConfig);
      safePost({
        type: 'query_result',
        requestId: req.requestId,
        queryResult,
        telemetry,
        computeTimeMs: performance.now() - started,
      });
    }
  } catch (err) {
    safePost({
      type: 'error',
      requestId: req.requestId,
      message: err instanceof Error ? err.message : 'Unexpected worker execution error.',
    });
  }
};
