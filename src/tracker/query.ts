/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AggregateMetrics,
  DeliveryRecord,
  DeliveryStatus,
  QueryResult,
  SortDirection,
  SortField,
  TrackerConfig,
  ValidationIssue,
} from './types.ts';
import {sanitizeCsvCell, validateFilterCriteria, validatePageNumber} from './validation.ts';

function compareRecords(
  a: DeliveryRecord,
  b: DeliveryRecord,
  field: SortField,
  dirMultiplier: number,
): number {
  switch (field) {
    case SortField.PlacedAt:
      return (a.placedAtMs - b.placedAtMs) * dirMultiplier;
    case SortField.EtaMinutes:
      return (a.etaMinutes - b.etaMinutes) * dirMultiplier;
    case SortField.Amount:
      return (a.amount - b.amount) * dirMultiplier;
    case SortField.DistanceKm:
      return (a.distanceKm - b.distanceKm) * dirMultiplier;
    case SortField.OrderId:
      return (a.numericId - b.numericId) * dirMultiplier;
  }
}

export function queryDeliveries(
  dataset: unknown,
  rawCriteria: unknown,
  config: TrackerConfig,
): QueryResult {
  const totalStart = performance.now();
  const warnings: ValidationIssue[] = [];

  const safeDataset: readonly DeliveryRecord[] = Array.isArray(dataset) ? dataset : [];
  if (!Array.isArray(dataset)) {
    warnings.push({
      field: 'dataset',
      message: 'Dataset input was not an array. Rendered an empty result safely.',
    });
  }

  const criteriaResult = validateFilterCriteria(rawCriteria, config);
  warnings.push(...criteriaResult.issues);
  const criteria = criteriaResult.value;

  // Step 1: Single-pass filtering
  const filterStart = performance.now();
  const tokens = criteria.query
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  const filterStatus = criteria.status;
  const filterZone = criteria.zone;
  const hasQuery = tokens.length > 0;
  const hasStatus = filterStatus !== 'all';
  const hasZone = filterZone !== 'all';

  const matched: DeliveryRecord[] = [];
  for (let i = 0; i < safeDataset.length; i++) {
    const rec = safeDataset[i];
    if (!rec || typeof rec !== 'object') {
      continue;
    }
    if (hasStatus && rec.status !== filterStatus) {
      continue;
    }
    if (hasZone && rec.zone !== filterZone) {
      continue;
    }
    if (hasQuery) {
      let allFound = true;
      const idx = rec.searchIndex;
      for (let t = 0; t < tokens.length; t++) {
        if (idx.indexOf(tokens[t]) === -1) {
          allFound = false;
          break;
        }
      }
      if (!allFound) {
        continue;
      }
    }
    matched.push(rec);
  }
  const filterTimeMs = performance.now() - filterStart;

  // Step 2: Single-pass metric aggregation across all matched rows
  const aggStart = performance.now();
  let deliveredCount = 0;
  let inTransitCount = 0;
  let preparingCount = 0;
  let delayedCount = 0;
  let cancelledCount = 0;
  let etaSum = 0;
  let amountSum = 0;
  let completedForSla = 0;
  let onTimeCompleted = 0;
  const slaThreshold = config.dataset.slaOnTimeMinutes;

  for (let i = 0; i < matched.length; i++) {
    const rec = matched[i];
    etaSum += rec.etaMinutes;
    amountSum += rec.amount;
    switch (rec.status) {
      case DeliveryStatus.Delivered:
        deliveredCount++;
        completedForSla++;
        if ((rec.actualMinutes ?? rec.etaMinutes) <= slaThreshold) {
          onTimeCompleted++;
        }
        break;
      case DeliveryStatus.InTransit:
        inTransitCount++;
        break;
      case DeliveryStatus.Preparing:
        preparingCount++;
        break;
      case DeliveryStatus.Delayed:
        delayedCount++;
        completedForSla++;
        break;
      case DeliveryStatus.Cancelled:
        cancelledCount++;
        break;
    }
  }

  const matchedCount = matched.length;
  const metrics: AggregateMetrics = {
    matchedCount,
    avgEtaMinutes: matchedCount > 0 ? etaSum / matchedCount : 0,
    avgOrderAmount: matchedCount > 0 ? amountSum / matchedCount : 0,
    onTimeRatePercent: completedForSla > 0 ? (onTimeCompleted / completedForSla) * 100 : 0,
    totalRevenue: amountSum,
    statusCounts: {
      delivered: deliveredCount,
      in_transit: inTransitCount,
      preparing: preparingCount,
      delayed: delayedCount,
      cancelled: cancelledCount,
    },
  };
  const aggregateTimeMs = performance.now() - aggStart;

  // Step 3: Sort
  const sortStart = performance.now();
  const dirMultiplier = criteria.sortDirection === SortDirection.Asc ? 1 : -1;
  const sortField = criteria.sortField;
  matched.sort((a, b) => compareRecords(a, b, sortField, dirMultiplier));
  const sortTimeMs = performance.now() - sortStart;

  // Step 4: Pagination slice
  const pageSize = criteria.pageSize;
  const totalPages = Math.max(1, Math.ceil(matchedCount / pageSize));
  const pageCheck = validatePageNumber(criteria.page, totalPages);
  if (!pageCheck.ok) {
    warnings.push(...pageCheck.issues);
  }
  const currentPage = pageCheck.value;
  const startIndex = matchedCount === 0 ? 0 : (currentPage - 1) * pageSize;
  const endIndex = Math.min(matchedCount, startIndex + pageSize);
  const pageRecords = matched.slice(startIndex, endIndex);

  return {
    records: matched,
    pageRecords,
    totalMatched: matchedCount,
    totalPages,
    currentPage,
    pageSize,
    startIndex,
    endIndex,
    metrics,
    filterTimeMs,
    sortTimeMs,
    aggregateTimeMs,
    totalQueryTimeMs: performance.now() - totalStart,
    warnings,
  };
}

export function buildSafeCsvExport(
  records: readonly DeliveryRecord[],
  config: TrackerConfig,
): {csv: string; exportedCount: number; truncated: boolean} {
  const maxRows = config.validation.maxExportRows;
  const neutralize = config.security.sanitizeCsvFormulas;
  const sliceCount = Math.min(records.length, maxRows);
  const header = [
    'Order ID',
    'Customer',
    'Restaurant',
    'Items',
    'Courier',
    'Zone',
    'Status',
    'Placed At (ISO)',
    'ETA (min)',
    'Actual (min)',
    'Distance (km)',
    'Amount',
  ].join(',');

  const lines = new Array<string>(sliceCount + 1);
  lines[0] = header;
  for (let i = 0; i < sliceCount; i++) {
    const r = records[i];
    lines[i + 1] = [
      sanitizeCsvCell(r.id, neutralize),
      sanitizeCsvCell(r.customerName, neutralize),
      sanitizeCsvCell(r.restaurantName, neutralize),
      sanitizeCsvCell(r.itemsSummary, neutralize),
      sanitizeCsvCell(r.courierName, neutralize),
      sanitizeCsvCell(r.zone, neutralize),
      sanitizeCsvCell(r.status, neutralize),
      sanitizeCsvCell(new Date(r.placedAtMs).toISOString(), neutralize),
      sanitizeCsvCell(r.etaMinutes, neutralize),
      sanitizeCsvCell(r.actualMinutes ?? '', neutralize),
      sanitizeCsvCell(r.distanceKm.toFixed(1), neutralize),
      sanitizeCsvCell(r.amount.toFixed(2), neutralize),
    ].join(',');
  }
  return {
    csv: lines.join('\n'),
    exportedCount: sliceCount,
    truncated: records.length > maxRows,
  };
}
