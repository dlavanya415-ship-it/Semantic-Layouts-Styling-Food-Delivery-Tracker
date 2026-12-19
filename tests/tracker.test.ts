/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {describe, it} from 'node:test';
import {FALLBACK_CONFIG, parseExternalConfig} from '../src/tracker/config.ts';
import {generateDeliveries} from '../src/tracker/generator.ts';
import {buildSafeCsvExport, queryDeliveries} from '../src/tracker/query.ts';
import {computeRiderZoneTelemetry} from '../src/tracker/telemetry.ts';
import {DeliveryStatus, SortDirection, SortField, TableViewMode} from '../src/tracker/types.ts';
import {
  sanitizeCsvCell,
  validateConfigShape,
  validateFilterCriteria,
  validateNewOrderInput,
  validatePageNumber,
  validatePageSize,
  validateRecordCount,
  validateRowIndexJump,
  validateSearchQuery,
  validateSeed,
  validateViewMode,
} from '../src/tracker/validation.ts';
import {computeVirtualWindow} from '../src/tracker/windowing.ts';

const externalConfigRaw: unknown = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'config/tracker-config.json'), 'utf8'),
);
const config = parseExternalConfig(externalConfigRaw).config;

describe('Externalized configuration validation', () => {
  it('accepts valid config/tracker-config.json', () => {
    const result = validateConfigShape(externalConfigRaw);
    assert.equal(result.ok, true);
    assert.equal(result.issues.length, 0);
    assert.equal(config.dataset.defaultRecordCount, 25000);
  });

  it('falls back safely on null, primitive, or malformed config JSON', () => {
    for (const bad of [null, undefined, 'bad', 42, [], {zones: []}]) {
      const res = parseExternalConfig(bad);
      assert.equal(res.source, 'fallback');
      assert.equal(res.config.dataset.defaultRecordCount, FALLBACK_CONFIG.dataset.defaultRecordCount);
      assert.ok(res.warning !== null && res.warning.length > 0);
    }
  });
});

describe('Empty inputs handling', () => {
  it('handles empty dataset without crashing and returns zero metrics', () => {
    const res = queryDeliveries([], {query: '', status: 'all', zone: 'all', page: 1, pageSize: 50}, config);
    assert.equal(res.totalMatched, 0);
    assert.equal(res.totalPages, 1);
    assert.equal(res.currentPage, 1);
    assert.equal(res.pageRecords.length, 0);
    assert.equal(res.metrics.avgEtaMinutes, 0);
    assert.equal(res.metrics.onTimeRatePercent, 0);
    assert.equal(res.warnings.length, 0);
  });

  it('handles empty and whitespace-only search, seed, and page inputs gracefully', () => {
    assert.deepEqual(validateSearchQuery('', config), {ok: true, value: '', issues: []});
    assert.equal(validateSearchQuery('   \t\n  ', config).value, '');
    assert.equal(validateSeed('', config.dataset.defaultSeed).value, config.dataset.defaultSeed);
    assert.equal(validateRecordCount('', config).value, config.dataset.defaultRecordCount);
    assert.equal(validatePageNumber('', 10).value, 1);
  });

  it('rejects empty new-order form fields with clear issues', () => {
    const res = validateNewOrderInput(
      {
        customerName: '   ',
        restaurantName: '',
        itemsSummary: '',
        courierName: '',
        zone: '',
        status: '',
        etaMinutes: '',
        distanceKm: '',
        amount: '',
      },
      config,
    );
    assert.equal(res.ok, false);
    assert.ok(res.issues.length >= 8);
  });
});

describe('25,000-record dataset engine', () => {
  const fixedNow = Date.UTC(2026, 11, 19, 17, 0, 0);
  const runA = generateDeliveries(config, config.dataset.defaultSeed, 25000, fixedNow);
  const runB = generateDeliveries(config, config.dataset.defaultSeed, 25000, fixedNow);

  it('generates exactly 25,000 deterministic records with unique order IDs', () => {
    assert.equal(runA.records.length, 25000);
    assert.equal(runA.warnings.length, 0);
    assert.ok(runA.seedTimeMs >= 0);

    // Determinism across identical seeds
    assert.deepEqual(runA.records[0], runB.records[0]);
    assert.deepEqual(runA.records[12499], runB.records[12499]);
    assert.deepEqual(runA.records[24999], runB.records[24999]);

    const ids = new Set<string>();
    for (const r of runA.records) {
      ids.add(r.id);
    }
    assert.equal(ids.size, 25000);
  });

  it('filters, aggregates, sorts, and paginates accurately across 25,000 records', () => {
    const allRes = queryDeliveries(
      runA.records,
      {
        query: '',
        status: 'all',
        zone: 'all',
        sortField: SortField.OrderId,
        sortDirection: SortDirection.Asc,
        page: 1,
        pageSize: 50,
      },
      config,
    );

    assert.equal(allRes.totalMatched, 25000);
    assert.equal(allRes.totalPages, 500);
    assert.equal(allRes.pageRecords.length, 50);
    assert.equal(allRes.pageRecords[0].id, 'DL-100001');

    const statusSum =
      allRes.metrics.statusCounts.delivered +
      allRes.metrics.statusCounts.in_transit +
      allRes.metrics.statusCounts.preparing +
      allRes.metrics.statusCounts.delayed +
      allRes.metrics.statusCounts.cancelled;
    assert.equal(statusSum, 25000);

    // Verify all statuses are represented
    assert.ok(allRes.metrics.statusCounts.delivered > 10000);
    assert.ok(allRes.metrics.statusCounts.delayed > 1000);

    // Verify status + zone filter intersection
    const targetZone = config.zones[0];
    const filtered = queryDeliveries(
      runA.records,
      {
        query: '',
        status: DeliveryStatus.Delayed,
        zone: targetZone,
        sortField: SortField.Amount,
        sortDirection: SortDirection.Desc,
        page: 1,
        pageSize: 25,
      },
      config,
    );
    assert.ok(filtered.totalMatched > 0);
    assert.ok(filtered.pageRecords.every((r) => r.status === DeliveryStatus.Delayed && r.zone === targetZone));
    for (let i = 1; i < filtered.pageRecords.length; i++) {
      assert.ok(filtered.pageRecords[i - 1].amount >= filtered.pageRecords[i].amount);
    }

    // Verify deep pagination slice
    const deep = queryDeliveries(
      runA.records,
      {
        query: '',
        status: 'all',
        zone: 'all',
        sortField: SortField.OrderId,
        sortDirection: SortDirection.Asc,
        page: 500,
        pageSize: 50,
      },
      config,
    );
    assert.equal(deep.pageRecords.length, 50);
    assert.equal(deep.pageRecords[49].id, 'DL-125000');

    // Measure timings sanity (non-negative finite numbers)
    assert.ok(Number.isFinite(filtered.filterTimeMs) && filtered.filterTimeMs >= 0);
    assert.ok(Number.isFinite(filtered.sortTimeMs) && filtered.sortTimeMs >= 0);
  });

  it('supports multi-token search and returns empty state for impossible queries', () => {
    const sample = runA.records[10];
    const query = `${sample.restaurantName.split(' ')[0]} ${sample.zone.split(' ')[0]}`;
    const found = queryDeliveries(runA.records, {query, status: 'all', zone: 'all', page: 1, pageSize: 50}, config);
    assert.ok(found.totalMatched >= 1);
    assert.ok(found.records.some((r) => r.id === sample.id));

    const none = queryDeliveries(
      runA.records,
      {query: 'zzzz-no-such-order-token-99999', status: 'all', zone: 'all', page: 1, pageSize: 50},
      config,
    );
    assert.equal(none.totalMatched, 0);
    assert.equal(none.pageRecords.length, 0);
  });
});

describe('Wrong-type and invalid input resilience', () => {
  it('handles non-array datasets and non-object filter criteria without throwing', () => {
    const badInputs: unknown[] = [null, undefined, 123, 'text', {not: 'array'}, true];
    for (const bad of badInputs) {
      const res = queryDeliveries(bad, bad, config);
      assert.equal(res.totalMatched, 0);
      assert.ok(res.warnings.length > 0);
    }
  });

  it('clamps and normalizes invalid seeds, counts, page numbers, and page sizes', () => {
    assert.equal(validateSeed('abc', 42).ok, false);
    assert.equal(validateSeed('abc', 42).value, 42);
    assert.equal(validateSeed(-99, 42).value, 99);
    assert.equal(validateSeed(NaN, 42).value, 42);
    assert.equal(validateSeed(Infinity, 42).value, 42);

    assert.equal(validateRecordCount(-50, config).value, config.dataset.minRecordCount);
    assert.equal(validateRecordCount(99999999, config).value, config.dataset.maxRecordCount);
    assert.equal(validateRecordCount({count: 10}, config).value, config.dataset.defaultRecordCount);
    assert.equal(validateRecordCount(123.8, config).value, 123);

    assert.equal(validatePageNumber(-5, 10).value, 1);
    assert.equal(validatePageNumber(999, 10).value, 10);
    assert.equal(validatePageNumber('not-a-page', 10).value, 1);

    assert.equal(validatePageSize(9999, config).value, config.pagination.defaultPageSize);
    assert.equal(validatePageSize(true, config).value, config.pagination.defaultPageSize);
  });

  it('rejects unknown status/zone/sort and truncates oversized or non-string queries', () => {
    const checked = validateFilterCriteria(
      {
        query: 12345,
        status: 'teleported',
        zone: 'Atlantis',
        sortField: '__proto__',
        sortDirection: 'sideways',
        page: -2,
        pageSize: 7,
      },
      config,
    );
    assert.equal(checked.ok, false);
    assert.equal(checked.value.query, '');
    assert.equal(checked.value.status, 'all');
    assert.equal(checked.value.zone, 'all');
    assert.equal(checked.value.sortField, SortField.PlacedAt);
    assert.equal(checked.value.sortDirection, SortDirection.Desc);
    assert.equal(checked.value.page, 1);
    assert.equal(checked.value.pageSize, config.pagination.defaultPageSize);

    const longStr = 'a'.repeat(config.validation.maxSearchLength + 50);
    const trimmed = validateSearchQuery(longStr, config);
    assert.equal(trimmed.ok, false);
    assert.equal(trimmed.value.length, config.validation.maxSearchLength);
  });

  it('rejects out-of-range numeric fields and accepts literal script strings safely in new-order validation', () => {
    const badNums = validateNewOrderInput(
      {
        customerName: 'Sam',
        restaurantName: 'Bistro',
        itemsSummary: 'Soup',
        courierName: 'Alex',
        zone: config.zones[0],
        status: DeliveryStatus.Preparing,
        etaMinutes: 9999,
        distanceKm: -3,
        amount: 'not-a-number',
      },
      config,
    );
    assert.equal(badNums.ok, false);
    assert.equal(badNums.issues.length, 3);

    const xssPayload = validateNewOrderInput(
      {
        customerName: '<script>alert(1)</script>',
        restaurantName: 'Osteria Corso',
        itemsSummary: 'Pasta',
        courierName: 'Elena Novak',
        zone: config.zones[0],
        status: DeliveryStatus.InTransit,
        etaMinutes: 25,
        distanceKm: 2.5,
        amount: 24.5,
      },
      config,
    );
    assert.equal(xssPayload.ok, true);
    // Stored verbatim as data; rendered solely via safe textContent in the DOM pipeline.
    assert.equal(xssPayload.value.customerName, '<script>alert(1)</script>');
  });
});

describe('Security safeguards', () => {
  it('neutralizes CSV spreadsheet formula injection characters', () => {
    assert.equal(sanitizeCsvCell('=SUM(A1:A5)'), `"'=SUM(A1:A5)"`);
    assert.equal(sanitizeCsvCell('+cmd|"/C calc"!A0'), `"'+cmd|""/C calc""!A0"`);
    assert.equal(sanitizeCsvCell('-1+2'), `"'-1+2"`);
    assert.equal(sanitizeCsvCell('@HYPERLINK("http://evil")'), `"'@HYPERLINK(""http://evil"")"`);

    const dataset = generateDeliveries(config, 1, 5).records;
    const exported = buildSafeCsvExport(
      [
        {
          ...dataset[0],
          customerName: '=1+1',
        },
      ],
      config,
    );
    assert.ok(exported.csv.includes(`"'=1+1"`));
  });

  it('contains zero unsafe DOM or code-execution sinks in src/tracker/', () => {
    const trackerDir = path.resolve(process.cwd(), 'src/tracker');
    const files = fs.readdirSync(trackerDir).filter((f) => f.endsWith('.ts'));
    const forbidden = ['.innerHTML', '.outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function'];

    for (const file of files) {
      const content = fs.readFileSync(path.join(trackerDir, file), 'utf8');
      for (const token of forbidden) {
        assert.equal(content.includes(token), false, `${file} must not contain "${token}"`);
      }
    }
  });
});

describe('Windowed / virtualized DOM rendering math', () => {
  it('handles empty datasets and invalid dimensions safely', () => {
    const empty = computeVirtualWindow(
      {totalRows: 0, scrollTopPx: 500, viewportHeightPx: 504},
      config,
    );
    assert.equal(empty.visibleCount, 0);
    assert.equal(empty.startIndex, 0);
    assert.equal(empty.endIndex, 0);
    assert.equal(empty.topSpacerPx, 0);
    assert.equal(empty.bottomSpacerPx, 0);
    assert.equal(empty.totalHeightPx, 0);

    const bad = computeVirtualWindow(
      {
        totalRows: 'not-a-number',
        scrollTopPx: -120,
        viewportHeightPx: -50,
        rowHeightPx: 9999,
        overscanRows: 999,
      },
      config,
    );
    assert.equal(bad.totalRows, 0);
    assert.equal(bad.rowHeightPx, config.virtualization.maxRowHeightPx);
    assert.ok(bad.warnings.length >= 2);
  });

  it('bounds mounted rows and conserves spacer height across 25,000 records', () => {
    const rowH = config.virtualization.rowHeightPx;
    const viewportH = config.virtualization.viewportHeightPx;
    const overscan = config.virtualization.overscanRows;

    const top = computeVirtualWindow(
      {totalRows: 25000, scrollTopPx: 0, viewportHeightPx: viewportH, rowHeightPx: rowH, overscanRows: overscan},
      config,
    );
    assert.equal(top.startIndex, 0);
    assert.ok(top.visibleCount < 40);
    assert.equal(top.topSpacerPx + top.visibleCount * rowH + top.bottomSpacerPx, 25000 * rowH);

    const middle = computeVirtualWindow(
      {totalRows: 25000, scrollTopPx: 12500 * rowH, viewportHeightPx: viewportH, rowHeightPx: rowH, overscanRows: overscan},
      config,
    );
    assert.ok(middle.startIndex <= 12500 && middle.endIndex > 12500);
    assert.ok(middle.visibleCount < 40);
    assert.equal(middle.topSpacerPx + middle.visibleCount * rowH + middle.bottomSpacerPx, 25000 * rowH);

    const bottom = computeVirtualWindow(
      {totalRows: 25000, scrollTopPx: 999999999, viewportHeightPx: viewportH, rowHeightPx: rowH, overscanRows: overscan},
      config,
    );
    assert.equal(bottom.endIndex, 25000);
    assert.equal(bottom.bottomSpacerPx, 0);
    assert.equal(bottom.topSpacerPx + bottom.visibleCount * rowH + bottom.bottomSpacerPx, 25000 * rowH);
  });

  it('validates view modes and jump-to-row inputs cleanly', () => {
    assert.equal(validateViewMode('paginated').value, TableViewMode.Paginated);
    assert.equal(validateViewMode('virtualized').value, TableViewMode.Virtualized);
    assert.equal(validateViewMode('invalid-mode', TableViewMode.Paginated).ok, false);
    assert.equal(validateViewMode('invalid-mode', TableViewMode.Paginated).value, TableViewMode.Paginated);

    assert.equal(validateRowIndexJump(1, 25000).value, 0);
    assert.equal(validateRowIndexJump(25000, 25000).value, 24999);
    assert.equal(validateRowIndexJump(-10, 25000).ok, false);
    assert.equal(validateRowIndexJump(999999, 25000).value, 24999);
    assert.equal(validateRowIndexJump('abc', 25000).ok, false);
    assert.equal(validateRowIndexJump(5, 0).value, 0);
  });
});

describe('Rider & zone telemetry aggregation', () => {
  it('handles empty, non-array, and malformed records without crashing', () => {
    const empty = computeRiderZoneTelemetry([], config);
    assert.equal(empty.totalOrders, 0);
    assert.equal(empty.zones.length, 0);
    assert.equal(empty.riders.length, 0);
    assert.equal(empty.busiestZone, null);

    const nonArray = computeRiderZoneTelemetry({bad: true}, config);
    assert.equal(nonArray.totalOrders, 0);
    assert.ok(nonArray.warnings.length > 0);

    const sample = generateDeliveries(config, 42, 3).records;
    const mixed = computeRiderZoneTelemetry(
      [...sample, null, undefined, {zone: 'Bad', etaMinutes: NaN}],
      config,
    );
    assert.equal(mixed.totalOrders, 3);
    assert.ok(mixed.warnings.some((w) => w.message.includes('Skipped 3')));
  });

  it('conserves exact order counts across all zones and riders for 25,000 records', () => {
    const dataset = generateDeliveries(config, config.dataset.defaultSeed, 25000).records;
    const telemetry = computeRiderZoneTelemetry(dataset, config);

    assert.equal(telemetry.totalOrders, 25000);
    assert.equal(telemetry.warnings.length, 0);
    assert.ok(telemetry.zones.length === config.zones.length);
    assert.ok(telemetry.riders.length === config.couriers.length);
    assert.ok(telemetry.busiestZone !== null);
    assert.ok(telemetry.highestRiskZone !== null);
    assert.ok(telemetry.busiestRider !== null);

    const zoneTotal = telemetry.zones.reduce((sum, z) => sum + z.totalOrders, 0);
    const riderTotal = telemetry.riders.reduce((sum, r) => sum + r.totalOrders, 0);
    assert.equal(zoneTotal, 25000);
    assert.equal(riderTotal, 25000);

    for (const z of telemetry.zones) {
      assert.ok(z.onTimeRatePercent >= 0 && z.onTimeRatePercent <= 100);
      assert.ok(z.delayedRatePercent >= 0 && z.delayedRatePercent <= 100);
      assert.ok(z.avgEtaMinutes > 0);
    }
    assert.ok(Number.isFinite(telemetry.telemetryTimeMs) && telemetry.telemetryTimeMs >= 0);
  });

  it('rejects malformed virtualization and telemetry config blocks', () => {
    const badConfig = {
      ...(externalConfigRaw as Record<string, unknown>),
      virtualization: {defaultViewMode: 'bogus', rowHeightPx: -5},
      telemetry: {maxVisibleZones: 0, lateRiskPercentThreshold: 250},
    };
    const checked = validateConfigShape(badConfig);
    assert.equal(checked.ok, false);
    assert.ok(checked.issues.some((i) => i.field === 'virtualization'));
    assert.ok(checked.issues.some((i) => i.field === 'telemetry'));
  });
});

import {createTrackerWorkerClient, WorkerLike} from '../src/tracker/workerClient.ts';
import {
  validateWorkerRequest,
  validateWorkerResponse,
  WorkerRequest,
  WorkerResponse,
} from '../src/tracker/workerProtocol.ts';
import {DeliveryRecord, TrackerConfig} from '../src/tracker/types.ts';

function createHealthyMockWorker(initialConfig: TrackerConfig): WorkerLike {
  const messageListeners = new Set<(event: MessageEvent<unknown>) => void>();
  let records: DeliveryRecord[] = [];
  let workerConfig = initialConfig;

  const emit = (data: unknown): void => {
    const evt = {data} as MessageEvent<unknown>;
    for (const listener of messageListeners) {
      listener(evt);
    }
  };

  return {
    postMessage(message: WorkerRequest): void {
      const checked = validateWorkerRequest(message, workerConfig);
      if (!checked.ok || !checked.value) {
        emit({type: 'error', requestId: message.requestId, message: checked.issues[0]?.message ?? 'Bad request'});
        return;
      }
      const req = checked.value;
      if (req.type === 'init') {
        workerConfig = req.config;
        records = [...req.records];
        emit({type: 'init_ack', requestId: req.requestId, recordCount: records.length, syncTimeMs: 1.2});
      } else if (req.type === 'prepend') {
        records.unshift(req.record);
        emit({type: 'init_ack', requestId: req.requestId, recordCount: records.length, syncTimeMs: 0.2});
      } else {
        const queryResult = queryDeliveries(records, req.criteria, workerConfig);
        const telemetry = computeRiderZoneTelemetry(queryResult.records, workerConfig);
        emit({
          type: 'query_result',
          requestId: req.requestId,
          queryResult,
          telemetry,
          computeTimeMs: queryResult.totalQueryTimeMs + telemetry.telemetryTimeMs,
        });
      }
    },
    terminate(): void {
      messageListeners.clear();
    },
    addEventListener(type, listener): void {
      if (type === 'message') {
        messageListeners.add(listener as (event: MessageEvent<unknown>) => void);
      }
    },
    removeEventListener(type, listener): void {
      if (type === 'message') {
        messageListeners.delete(listener as (event: MessageEvent<unknown>) => void);
      }
    },
  };
}

describe('Web Worker protocol & resilient fallback', () => {
  it('validates worker requests and rejects null, wrong-type, and oversized payloads', () => {
    assert.equal(validateWorkerRequest(null, config).ok, false);
    assert.equal(validateWorkerRequest('bad', config).ok, false);
    assert.equal(validateWorkerRequest({type: 'query', requestId: 0, criteria: {}}, config).ok, false);
    assert.equal(validateWorkerRequest({type: 'unknown', requestId: 1}, config).ok, false);
    assert.equal(validateWorkerRequest({type: 'prepend', requestId: 2, record: {id: 123}}, config).ok, false);

    const cappedConfig: TrackerConfig = {
      ...config,
      worker: {...config.worker, maxPayloadRecords: 2},
    };
    const three = generateDeliveries(config, 7, 3).records;
    const oversized = validateWorkerRequest(
      {type: 'init', requestId: 3, config: cappedConfig, records: three},
      cappedConfig,
    );
    assert.equal(oversized.ok, false);
    assert.ok(oversized.issues.some((i) => i.field === 'records'));

    const validQuery = validateWorkerRequest(
      {
        type: 'query',
        requestId: 4,
        criteria: {query: '', status: DeliveryStatus.Delayed, zone: 'all', page: 1, pageSize: 50},
      },
      config,
    );
    assert.equal(validQuery.ok, true);
  });

  it('validates worker responses and rejects malformed messages', () => {
    assert.equal(validateWorkerResponse(null).ok, false);
    assert.equal(validateWorkerResponse({type: 'init_ack', requestId: -1, recordCount: 1, syncTimeMs: 1}).ok, false);
    assert.equal(validateWorkerResponse({type: 'init_ack', requestId: 1, recordCount: -5, syncTimeMs: 1}).ok, false);
    assert.equal(validateWorkerResponse({type: 'query_result', requestId: 1, queryResult: {}}).ok, false);
    assert.equal(validateWorkerResponse({type: 'mystery', requestId: 1}).ok, false);
    assert.equal(validateWorkerResponse({type: 'error', requestId: 1, message: 'Boom'}).ok, true);
    assert.equal(
      validateWorkerResponse({type: 'init_ack', requestId: 2, recordCount: 25000, syncTimeMs: 4.5}).ok,
      true,
    );
  });

  it('executes 25,000-record and empty queries via a healthy worker cleanly', async () => {
    const dataset = generateDeliveries(config, config.dataset.defaultSeed, 25000).records;
    const client = createTrackerWorkerClient(config, () => createHealthyMockWorker(config));

    const status = await client.syncDataset(dataset, config);
    assert.equal(status.engine, 'worker');
    assert.equal(status.datasetSynced, true);

    const bundle = await client.query({
      query: '',
      status: DeliveryStatus.Delayed,
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 50,
    });
    assert.equal(bundle.engine, 'worker');
    assert.ok(bundle.queryResult.totalMatched > 0);
    assert.equal(bundle.telemetry.totalOrders, bundle.queryResult.totalMatched);
    assert.ok(Number.isFinite(bundle.roundTripMs) && bundle.roundTripMs >= 0);
    assert.ok(Number.isFinite(bundle.computeTimeMs) && bundle.computeTimeMs >= 0);

    // Prepend record stays synchronized in worker state
    const extra: DeliveryRecord = {
      ...dataset[0],
      id: 'DL-999999',
      status: DeliveryStatus.Delayed,
      searchIndex: `dl-999999 ${dataset[0].searchIndex}`,
    };
    await client.prependRecord(extra);
    const afterPrepend = await client.query({
      query: 'DL-999999',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 50,
    });
    assert.equal(afterPrepend.queryResult.totalMatched, 1);

    // Empty dataset via worker
    await client.syncDataset([], config);
    const emptyBundle = await client.query({
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 50,
    });
    assert.equal(emptyBundle.engine, 'worker');
    assert.equal(emptyBundle.queryResult.totalMatched, 0);
    assert.equal(emptyBundle.telemetry.totalOrders, 0);

    client.dispose();
  });

  it('falls back safely when Worker constructor throws or worker is disabled in config', async () => {
    const dataset = generateDeliveries(config, 11, 200).records;

    const throwingClient = createTrackerWorkerClient(config, () => {
      throw new Error('Workers blocked by runtime');
    });
    const throwStatus = await throwingClient.syncDataset(dataset, config);
    assert.equal(throwStatus.engine, 'main-thread-fallback');
    assert.ok(throwStatus.fallbackReason?.includes('Workers blocked'));
    const fallbackBundle = await throwingClient.query({
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 25,
    });
    assert.equal(fallbackBundle.engine, 'main-thread-fallback');
    assert.equal(fallbackBundle.queryResult.totalMatched, 200);
    throwingClient.dispose();

    const disabledCfg: TrackerConfig = {
      ...config,
      worker: {...config.worker, enabled: false},
    };
    let created = false;
    const disabledClient = createTrackerWorkerClient(disabledCfg, () => {
      created = true;
      return createHealthyMockWorker(disabledCfg);
    });
    const disabledStatus = await disabledClient.syncDataset(dataset, disabledCfg);
    assert.equal(created, false);
    assert.equal(disabledStatus.engine, 'main-thread-fallback');
    disabledClient.dispose();
  });

  it('trips the circuit breaker on repeated runtime errors, malformed messages, or timeouts', async () => {
    const dataset = generateDeliveries(config, 13, 150).records;

    // 1. Runtime error events trip maxConsecutiveFailures
    let terminated = false;
    const errClient = createTrackerWorkerClient(
      {...config, worker: {...config.worker, maxConsecutiveFailures: 2}},
      () => {
        const errListeners = new Set<(event: Event) => void>();
        return {
          postMessage(): void {
            for (const l of errListeners) {
              l({} as Event);
            }
          },
          terminate(): void {
            terminated = true;
          },
          addEventListener(type, listener): void {
            if (type === 'error') {
              errListeners.add(listener as (event: Event) => void);
            }
          },
          removeEventListener(type, listener): void {
            if (type === 'error') {
              errListeners.delete(listener as (event: Event) => void);
            }
          },
        };
      },
    );
    await errClient.syncDataset(dataset, {...config, worker: {...config.worker, maxConsecutiveFailures: 2}});
    // First failure during sync; second failure on query trips fallback cleanly
    const resAfterError = await errClient.query({
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 25,
    });
    assert.equal(resAfterError.queryResult.totalMatched, 150);
    await errClient.syncDataset(dataset, {...config, worker: {...config.worker, maxConsecutiveFailures: 2}});
    assert.equal(errClient.getStatus().engine, 'main-thread-fallback');
    assert.equal(terminated, true);
    errClient.dispose();

    // 2. Malformed worker response switches safely to fallback
    const badMsgCfg: TrackerConfig = {...config, worker: {...config.worker, maxConsecutiveFailures: 1}};
    const badMsgClient = createTrackerWorkerClient(badMsgCfg, () => {
      const msgListeners = new Set<(event: MessageEvent<unknown>) => void>();
      return {
        postMessage(): void {
          for (const l of msgListeners) {
            l({data: {type: 'corrupted', requestId: 'oops'}} as MessageEvent<unknown>);
          }
        },
        terminate(): void {},
        addEventListener(type, listener): void {
          if (type === 'message') {
            msgListeners.add(listener as (event: MessageEvent<unknown>) => void);
          }
        },
        removeEventListener(type, listener): void {
          if (type === 'message') {
            msgListeners.delete(listener as (event: MessageEvent<unknown>) => void);
          }
        },
      };
    });
    const badMsgStatus = await badMsgClient.syncDataset(dataset, badMsgCfg);
    assert.equal(badMsgStatus.engine, 'main-thread-fallback');
    const badMsgQuery = await badMsgClient.query({
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 25,
    });
    assert.equal(badMsgQuery.queryResult.totalMatched, 150);
    badMsgClient.dispose();

    // 3. Timeout triggers fallback without hanging
    const timeoutCfg: TrackerConfig = {
      ...config,
      worker: {...config.worker, requestTimeoutMs: 50, maxConsecutiveFailures: 1},
    };
    const silentClient = createTrackerWorkerClient(timeoutCfg, () => ({
      postMessage(): void {
        // Deliberately never replies
      },
      terminate(): void {},
      addEventListener(): void {},
      removeEventListener(): void {},
    }));
    const timeoutStatus = await silentClient.syncDataset(dataset, timeoutCfg);
    assert.equal(timeoutStatus.engine, 'main-thread-fallback');
    assert.ok(timeoutStatus.fallbackReason?.includes('timed out'));
    const timeoutQuery = await silentClient.query({
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: 25,
    });
    assert.equal(timeoutQuery.queryResult.totalMatched, 150);
    silentClient.dispose();
  });

  it('rejects malformed worker and offline config blocks', () => {
    const badConfig = {
      ...(externalConfigRaw as Record<string, unknown>),
      worker: {enabled: 'yes', requestTimeoutMs: 10, maxConsecutiveFailures: 0, maxPayloadRecords: 100},
      offline: {enableServiceWorker: 'nope', cacheName: '', swCacheControl: ''},
    };
    const checked = validateConfigShape(badConfig);
    assert.equal(checked.ok, false);
    assert.ok(checked.issues.some((i) => i.field === 'worker'));
    assert.ok(checked.issues.some((i) => i.field === 'offline'));
  });
});

// Keep WorkerResponse type referenced for protocol checks
type _AssertResponseType = WorkerResponse;

