/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import {runSuiteBenchmark} from '../src/tracker/benchmark.ts';
import {parseExternalConfig} from '../src/tracker/config.ts';
import {queryDeliveries} from '../src/tracker/query.ts';
import {computeRiderZoneTelemetry} from '../src/tracker/telemetry.ts';
import {DeliveryRecord, DeliveryStatus, SortDirection, SortField} from '../src/tracker/types.ts';
import {createTrackerWorkerClient, WorkerLike} from '../src/tracker/workerClient.ts';
import {validateWorkerRequest, validateWorkerResponse, WorkerRequest, WorkerResponse} from '../src/tracker/workerProtocol.ts';

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function createHarnessWorker(initialConfig: ReturnType<typeof parseExternalConfig>['config']): WorkerLike {
  const listeners = new Set<(event: MessageEvent<unknown>) => void>();
  let dataset: DeliveryRecord[] = [];
  let workerConfig = initialConfig;

  const emit = (payload: WorkerResponse): void => {
    const evt = {data: payload} as MessageEvent<unknown>;
    for (const listener of listeners) {
      listener(evt);
    }
  };

  return {
    postMessage(message: WorkerRequest): void {
      const checked = validateWorkerRequest(message, workerConfig);
      if (!checked.ok || !checked.value) {
        emit({type: 'error', requestId: message.requestId, message: 'Invalid request'});
        return;
      }
      const req = checked.value;
      if (req.type === 'init') {
        const start = performance.now();
        workerConfig = req.config;
        dataset = [...req.records];
        emit({
          type: 'init_ack',
          requestId: req.requestId,
          recordCount: dataset.length,
          syncTimeMs: performance.now() - start,
        });
      } else if (req.type === 'prepend') {
        const start = performance.now();
        dataset.unshift(req.record);
        emit({
          type: 'init_ack',
          requestId: req.requestId,
          recordCount: dataset.length,
          syncTimeMs: performance.now() - start,
        });
      } else if (req.type === 'query') {
        const start = performance.now();
        const queryResult = queryDeliveries(dataset, req.criteria, workerConfig);
        const telemetry = computeRiderZoneTelemetry(queryResult.records, workerConfig);
        emit({
          type: 'query_result',
          requestId: req.requestId,
          queryResult,
          telemetry,
          computeTimeMs: performance.now() - start,
        });
      }
    },
    terminate(): void {
      listeners.clear();
    },
    addEventListener(type, listener): void {
      if (type === 'message') {
        listeners.add(listener as (event: MessageEvent<unknown>) => void);
      }
    },
    removeEventListener(type, listener): void {
      if (type === 'message') {
        listeners.delete(listener as (event: MessageEvent<unknown>) => void);
      }
    },
  };
}

const configPath = path.resolve(process.cwd(), 'config/tracker-config.json');
const rawConfig: unknown = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const {config, source, warning} = parseExternalConfig(rawConfig);

if (warning) {
  console.warn(`Config warning: ${warning}`);
}

const suite = runSuiteBenchmark(
  config,
  config.dataset.defaultRecordCount,
  config.dataset.defaultSeed,
);

// Extra single-pass stage breakdown (filter vs aggregate vs sort)
const stageRun = queryDeliveries(
  suite.sampleDataset,
  {
    query: '',
    status: DeliveryStatus.Delivered,
    zone: 'all',
    sortField: SortField.PlacedAt,
    sortDirection: SortDirection.Desc,
    page: 1,
    pageSize: config.pagination.defaultPageSize,
  },
  config,
);

// Worker protocol validation & round-trip overhead measurement (in-process WorkerLike harness)
const client = createTrackerWorkerClient(config, () => createHarnessWorker(config));
const syncStatus = await client.syncDataset(suite.sampleDataset, config);

const querySamples: number[] = [];
const criteria = {
  query: '',
  status: DeliveryStatus.Delayed,
  zone: 'all',
  sortField: SortField.PlacedAt,
  sortDirection: SortDirection.Desc,
  page: 1,
  pageSize: config.pagination.defaultPageSize,
};

let lastSampleMatched = 0;
for (let i = 0; i < 5; i++) {
  const bundle = await client.query(criteria);
  querySamples.push(bundle.roundTripMs);
  lastSampleMatched = bundle.queryResult.totalMatched;
}

const validationSamples: number[] = [];
for (let i = 0; i < 100; i++) {
  const t0 = performance.now();
  validateWorkerRequest({type: 'query', requestId: i + 1, criteria}, config);
  validateWorkerResponse({
    type: 'init_ack',
    requestId: i + 1,
    recordCount: suite.recordCount,
    syncTimeMs: syncStatus.workerSyncMs,
  });
  validationSamples.push(performance.now() - t0);
}
client.dispose();

console.log(`=== Dispatchline Benchmark (performance.now()) ===`);
console.log(`Runtime: Node ${process.version} | Platform: ${process.platform}/${process.arch}`);
console.log(`Config source: ${source} | Seed: ${suite.seed} | Records: ${suite.recordCount.toLocaleString()}`);
console.log('');
console.log('| Scenario | Matched | Min (ms) | Median (ms) | Max (ms) | Mean (ms) |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const m of suite.measurements) {
  console.log(
    `| ${m.label} | ${m.matchedCount.toLocaleString()} | ${m.minMs.toFixed(2)} | ${m.medianMs.toFixed(2)} | ${m.maxMs.toFixed(2)} | ${m.meanMs.toFixed(2)} |`,
  );
}
console.log('');
console.log(
  `Single-pass stage breakdown (Delivered filter): filter=${stageRun.filterTimeMs.toFixed(2)}ms, aggregate=${stageRun.aggregateTimeMs.toFixed(2)}ms, sort=${stageRun.sortTimeMs.toFixed(2)}ms, total=${stageRun.totalQueryTimeMs.toFixed(2)}ms`,
);
console.log(
  `Worker protocol harness (Node in-process): initSync=${syncStatus.workerSyncMs.toFixed(2)}ms, delayedQuery+TelemetryMedian=${median(querySamples).toFixed(2)}ms (matched=${lastSampleMatched.toLocaleString()}), req+resValidateMedian=${median(validationSamples).toFixed(4)}ms`,
);
