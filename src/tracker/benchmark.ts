/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {generateDeliveries} from './generator.ts';
import {queryDeliveries} from './query.ts';
import {computeRiderZoneTelemetry} from './telemetry.ts';
import {
  BenchmarkMeasurement,
  DeliveryRecord,
  DeliveryStatus,
  SortDirection,
  SortField,
  TrackerConfig,
} from './types.ts';
import {computeVirtualWindow} from './windowing.ts';

function computeStats(samples: readonly number[]): {
  minMs: number;
  medianMs: number;
  maxMs: number;
  meanMs: number;
} {
  const sorted = [...samples].sort((a, b) => a - b);
  const len = sorted.length;
  if (len === 0) {
    return {minMs: 0, medianMs: 0, maxMs: 0, meanMs: 0};
  }
  const mid = Math.floor(len / 2);
  const medianMs = len % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += sorted[i];
  }
  return {
    minMs: sorted[0],
    medianMs,
    maxMs: sorted[len - 1],
    meanMs: sum / len,
  };
}

export function runSuiteBenchmark(
  config: TrackerConfig,
  recordCount = config.dataset.defaultRecordCount,
  seed = config.dataset.defaultSeed,
): {
  recordCount: number;
  seed: number;
  measurements: BenchmarkMeasurement[];
  sampleDataset: DeliveryRecord[];
} {
  const warmup = Math.max(0, config.benchmarks.warmupRuns);
  const measured = Math.max(1, config.benchmarks.measuredRuns);

  // Benchmark 1: Dataset generation
  for (let i = 0; i < warmup; i++) {
    generateDeliveries(config, seed, recordCount);
  }
  const seedSamples: number[] = [];
  let sampleDataset: DeliveryRecord[] = [];
  for (let i = 0; i < measured; i++) {
    const res = generateDeliveries(config, seed, recordCount);
    seedSamples.push(res.seedTimeMs);
    sampleDataset = res.records;
  }

  const queryScenarios = [
    {
      label: 'Full scan + default sort (PlacedAt desc)',
      criteria: {
        query: '',
        status: 'all',
        zone: 'all',
        sortField: SortField.PlacedAt,
        sortDirection: SortDirection.Desc,
        page: 1,
        pageSize: config.pagination.defaultPageSize,
      },
    },
    {
      label: 'Status filter: Delayed',
      criteria: {
        query: '',
        status: DeliveryStatus.Delayed,
        zone: 'all',
        sortField: SortField.EtaMinutes,
        sortDirection: SortDirection.Desc,
        page: 1,
        pageSize: config.pagination.defaultPageSize,
      },
    },
    {
      label: 'Zone + Status filter (Downtown Core · Delivered)',
      criteria: {
        query: '',
        status: DeliveryStatus.Delivered,
        zone: config.zones[0],
        sortField: SortField.Amount,
        sortDirection: SortDirection.Desc,
        page: 1,
        pageSize: config.pagination.defaultPageSize,
      },
    },
    {
      label: 'Multi-token text search ("ramen harbor")',
      criteria: {
        query: 'ramen harbor',
        status: 'all',
        zone: 'all',
        sortField: SortField.PlacedAt,
        sortDirection: SortDirection.Desc,
        page: 1,
        pageSize: config.pagination.defaultPageSize,
      },
    },
    {
      label: 'Deep pagination (page 250 · 50 rows)',
      criteria: {
        query: '',
        status: 'all',
        zone: 'all',
        sortField: SortField.OrderId,
        sortDirection: SortDirection.Asc,
        page: 250,
        pageSize: 50,
      },
    },
  ];

  const measurements: BenchmarkMeasurement[] = [
    {
      label: `Seed & generate ${recordCount.toLocaleString()} records`,
      ...computeStats(seedSamples),
      sampleCount: measured,
      matchedCount: sampleDataset.length,
    },
  ];

  for (const scenario of queryScenarios) {
    for (let i = 0; i < warmup; i++) {
      queryDeliveries(sampleDataset, scenario.criteria, config);
    }
    const samples: number[] = [];
    let matchedCount = 0;
    for (let i = 0; i < measured; i++) {
      const res = queryDeliveries(sampleDataset, scenario.criteria, config);
      samples.push(res.totalQueryTimeMs);
      matchedCount = res.totalMatched;
    }
    measurements.push({
      label: scenario.label,
      ...computeStats(samples),
      sampleCount: measured,
      matchedCount,
    });
  }

  // Benchmark: Rider-zone telemetry aggregation over all 25,000 records
  for (let i = 0; i < warmup; i++) {
    computeRiderZoneTelemetry(sampleDataset, config);
  }
  const telemetrySamples: number[] = [];
  let telemetryMatched = 0;
  for (let i = 0; i < measured; i++) {
    const tRes = computeRiderZoneTelemetry(sampleDataset, config);
    telemetrySamples.push(tRes.telemetryTimeMs);
    telemetryMatched = tRes.totalOrders;
  }
  measurements.push({
    label: 'Rider & zone telemetry aggregation (all rows)',
    ...computeStats(telemetrySamples),
    sampleCount: measured,
    matchedCount: telemetryMatched,
  });

  // Benchmark: O(1) virtual window slicing (1,000 scroll ticks over 25,000 rows)
  const winSamples: number[] = [];
  let winVisible = 0;
  for (let i = 0; i < measured; i++) {
    const start = performance.now();
    for (let step = 0; step < 1000; step++) {
      const scrollTopPx = (step * 1370) % (recordCount * config.virtualization.rowHeightPx);
      const win = computeVirtualWindow(
        {
          totalRows: recordCount,
          scrollTopPx,
          viewportHeightPx: config.virtualization.viewportHeightPx,
          rowHeightPx: config.virtualization.rowHeightPx,
          overscanRows: config.virtualization.overscanRows,
        },
        config,
      );
      winVisible = win.visibleCount;
    }
    winSamples.push(performance.now() - start);
  }
  measurements.push({
    label: 'Virtual window math (1,000 scroll frames)',
    ...computeStats(winSamples),
    sampleCount: measured,
    matchedCount: winVisible,
  });

  return {recordCount, seed, measurements, sampleDataset};
}
