/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DeliveryStatus,
  FilterCriteria,
  NewOrderInput,
  SortDirection,
  SortField,
  TableViewMode,
  TrackerConfig,
  ValidatedNewOrder,
  ValidationIssue,
  ValidationResult,
} from './types.ts';

const VALID_STATUSES = new Set<string>(Object.values(DeliveryStatus));
const VALID_SORT_FIELDS = new Set<string>(Object.values(SortField));
const VALID_SORT_DIRECTIONS = new Set<string>(Object.values(SortDirection));
const VALID_VIEW_MODES = new Set<string>(Object.values(TableViewMode));
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cleanText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(CONTROL_CHARS_RE, ' ').trim();
}

export function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function validateSeed(raw: unknown, fallbackSeed: number): ValidationResult<number> {
  const issues: ValidationIssue[] = [];
  if (raw === '' || raw === null || raw === undefined) {
    return {ok: true, value: fallbackSeed, issues};
  }
  const num = parseFiniteNumber(raw);
  if (num === null) {
    issues.push({
      field: 'seed',
      message: `Seed must be a finite integer. Using default seed ${fallbackSeed}.`,
    });
    return {ok: false, value: fallbackSeed, issues};
  }
  const normalized = Math.floor(Math.abs(num)) >>> 0;
  if (!Number.isInteger(num) || num < 0) {
    issues.push({
      field: 'seed',
      message: `Seed was normalized to unsigned integer ${normalized}.`,
    });
    return {ok: false, value: normalized, issues};
  }
  return {ok: true, value: normalized, issues};
}

export function validateRecordCount(raw: unknown, config: TrackerConfig): ValidationResult<number> {
  const issues: ValidationIssue[] = [];
  const {minRecordCount, maxRecordCount, defaultRecordCount} = config.dataset;

  if (raw === '' || raw === null || raw === undefined) {
    return {ok: true, value: defaultRecordCount, issues};
  }
  const num = parseFiniteNumber(raw);
  if (num === null) {
    issues.push({
      field: 'recordCount',
      message: `Record count must be a number between ${minRecordCount.toLocaleString()} and ${maxRecordCount.toLocaleString()}. Using ${defaultRecordCount.toLocaleString()}.`,
    });
    return {ok: false, value: defaultRecordCount, issues};
  }
  if (num < minRecordCount) {
    issues.push({
      field: 'recordCount',
      message: `Record count cannot be below ${minRecordCount}. Clamped to ${minRecordCount}.`,
    });
    return {ok: false, value: minRecordCount, issues};
  }
  if (num > maxRecordCount) {
    issues.push({
      field: 'recordCount',
      message: `Record count cannot exceed ${maxRecordCount.toLocaleString()}. Clamped to ${maxRecordCount.toLocaleString()}.`,
    });
    return {ok: false, value: maxRecordCount, issues};
  }
  const rounded = Math.floor(num);
  if (rounded !== num) {
    issues.push({
      field: 'recordCount',
      message: `Record count must be a whole number. Rounded down to ${rounded.toLocaleString()}.`,
    });
    return {ok: false, value: rounded, issues};
  }
  return {ok: true, value: rounded, issues};
}

export function validateSearchQuery(raw: unknown, config: TrackerConfig): ValidationResult<string> {
  const issues: ValidationIssue[] = [];
  if (raw === null || raw === undefined) {
    return {ok: true, value: '', issues};
  }
  if (typeof raw !== 'string') {
    issues.push({
      field: 'query',
      message: 'Search query must be plain text. Ignored non-string input.',
    });
    return {ok: false, value: '', issues};
  }
  const cleaned = cleanText(raw);
  if (cleaned.length > config.validation.maxSearchLength) {
    const truncated = cleaned.slice(0, config.validation.maxSearchLength);
    issues.push({
      field: 'query',
      message: `Search query exceeded ${config.validation.maxSearchLength} characters and was trimmed.`,
    });
    return {ok: false, value: truncated, issues};
  }
  return {ok: true, value: cleaned, issues};
}

export function validateStatusFilter(raw: unknown): ValidationResult<DeliveryStatus | 'all'> {
  if (raw === null || raw === undefined || raw === '' || raw === 'all') {
    return {ok: true, value: 'all', issues: []};
  }
  if (typeof raw === 'string' && VALID_STATUSES.has(raw)) {
    return {ok: true, value: raw as DeliveryStatus, issues: []};
  }
  return {
    ok: false,
    value: 'all',
    issues: [{field: 'status', message: 'Unknown status filter value. Showing all statuses.'}],
  };
}

export function validateZoneFilter(raw: unknown, config: TrackerConfig): ValidationResult<string> {
  if (raw === null || raw === undefined || raw === '' || raw === 'all') {
    return {ok: true, value: 'all', issues: []};
  }
  if (typeof raw === 'string' && config.zones.includes(raw)) {
    return {ok: true, value: raw, issues: []};
  }
  return {
    ok: false,
    value: 'all',
    issues: [{field: 'zone', message: 'Unknown zone filter value. Showing all zones.'}],
  };
}

export function validateSortField(raw: unknown): ValidationResult<SortField> {
  if (raw === null || raw === undefined || raw === '') {
    return {ok: true, value: SortField.PlacedAt, issues: []};
  }
  if (typeof raw === 'string' && VALID_SORT_FIELDS.has(raw)) {
    return {ok: true, value: raw as SortField, issues: []};
  }
  return {
    ok: false,
    value: SortField.PlacedAt,
    issues: [{field: 'sortField', message: 'Invalid sort field. Defaulted to order timestamp.'}],
  };
}

export function validateSortDirection(raw: unknown): ValidationResult<SortDirection> {
  if (raw === null || raw === undefined || raw === '') {
    return {ok: true, value: SortDirection.Desc, issues: []};
  }
  if (typeof raw === 'string' && VALID_SORT_DIRECTIONS.has(raw)) {
    return {ok: true, value: raw as SortDirection, issues: []};
  }
  return {
    ok: false,
    value: SortDirection.Desc,
    issues: [{field: 'sortDirection', message: 'Invalid sort direction. Defaulted to descending.'}],
  };
}

export function validatePageSize(raw: unknown, config: TrackerConfig): ValidationResult<number> {
  const fallback = config.pagination.defaultPageSize;
  const num = parseFiniteNumber(raw);
  if (num === null) {
    return {
      ok: raw === null || raw === undefined || raw === '',
      value: fallback,
      issues:
        raw === null || raw === undefined || raw === ''
          ? []
          : [{field: 'pageSize', message: `Invalid page size. Using ${fallback} rows per page.`}],
    };
  }
  const intSize = Math.floor(num);
  if (!config.pagination.allowedPageSizes.includes(intSize)) {
    return {
      ok: false,
      value: fallback,
      issues: [
        {
          field: 'pageSize',
          message: `Page size ${intSize} is not allowed. Using ${fallback} rows per page.`,
        },
      ],
    };
  }
  return {ok: true, value: Math.min(intSize, config.pagination.maxVisibleRowsSafety), issues: []};
}

export function validatePageNumber(raw: unknown, totalPages: number): ValidationResult<number> {
  const safeTotalPages = Math.max(1, Number.isFinite(totalPages) ? Math.floor(totalPages) : 1);
  if (raw === null || raw === undefined || raw === '') {
    return {ok: true, value: 1, issues: []};
  }
  const num = parseFiniteNumber(raw);
  if (num === null) {
    return {
      ok: false,
      value: 1,
      issues: [{field: 'page', message: 'Page number must be a positive integer. Returned to page 1.'}],
    };
  }
  const integerPage = Math.floor(num);
  if (integerPage < 1) {
    return {
      ok: false,
      value: 1,
      issues: [{field: 'page', message: 'Page number must be at least 1.'}],
    };
  }
  if (integerPage > safeTotalPages) {
    return {
      ok: false,
      value: safeTotalPages,
      issues: [{field: 'page', message: `Page number clamped to last page (${safeTotalPages}).`}],
    };
  }
  return {ok: true, value: integerPage, issues: []};
}

export function validateViewMode(raw: unknown, fallback = TableViewMode.Virtualized): ValidationResult<TableViewMode> {
  if (raw === null || raw === undefined || raw === '') {
    return {ok: true, value: fallback, issues: []};
  }
  if (typeof raw === 'string' && VALID_VIEW_MODES.has(raw)) {
    return {ok: true, value: raw as TableViewMode, issues: []};
  }
  return {
    ok: false,
    value: fallback,
    issues: [{field: 'viewMode', message: `Invalid table view mode. Defaulted to ${fallback}.`}],
  };
}

export function validateRowIndexJump(raw: unknown, totalRows: number): ValidationResult<number> {
  const safeTotal = Math.max(0, Number.isFinite(totalRows) ? Math.floor(totalRows) : 0);
  if (safeTotal === 0) {
    return {ok: true, value: 0, issues: []};
  }
  if (raw === null || raw === undefined || raw === '') {
    return {ok: true, value: 0, issues: []};
  }
  const num = parseFiniteNumber(raw);
  if (num === null) {
    return {
      ok: false,
      value: 0,
      issues: [{field: 'rowJump', message: 'Row number must be a valid integer.'}],
    };
  }
  const oneBased = Math.floor(num);
  if (oneBased < 1) {
    return {
      ok: false,
      value: 0,
      issues: [{field: 'rowJump', message: 'Row number must be at least 1. Jumped to row 1.'}],
    };
  }
  if (oneBased > safeTotal) {
    return {
      ok: false,
      value: safeTotal - 1,
      issues: [{field: 'rowJump', message: `Row number clamped to last row (${safeTotal.toLocaleString()}).`}],
    };
  }
  return {ok: true, value: oneBased - 1, issues: []};
}

export function validateFilterCriteria(
  raw: unknown,
  config: TrackerConfig,
): ValidationResult<FilterCriteria> {
  const issues: ValidationIssue[] = [];
  const obj = isPlainRecord(raw) ? raw : {};
  if (!isPlainRecord(raw)) {
    issues.push({field: 'criteria', message: 'Filter payload was not an object. Applied defaults.'});
  }

  const query = validateSearchQuery(obj.query, config);
  const status = validateStatusFilter(obj.status);
  const zone = validateZoneFilter(obj.zone, config);
  const sortField = validateSortField(obj.sortField);
  const sortDirection = validateSortDirection(obj.sortDirection);
  const pageSize = validatePageSize(obj.pageSize, config);
  const pageNumRaw = parseFiniteNumber(obj.page);
  const page =
    pageNumRaw === null || pageNumRaw < 1 ? 1 : Math.floor(pageNumRaw);
  if (obj.page !== undefined && obj.page !== null && obj.page !== '' && (pageNumRaw === null || pageNumRaw < 1)) {
    issues.push({field: 'page', message: 'Page number must be a positive integer. Defaulted to 1.'});
  }

  issues.push(
    ...query.issues,
    ...status.issues,
    ...zone.issues,
    ...sortField.issues,
    ...sortDirection.issues,
    ...pageSize.issues,
  );

  return {
    ok: issues.length === 0,
    value: {
      query: query.value,
      status: status.value,
      zone: zone.value,
      sortField: sortField.value,
      sortDirection: sortDirection.value,
      page,
      pageSize: pageSize.value,
    },
    issues,
  };
}

export function validateNewOrderInput(
  raw: unknown,
  config: TrackerConfig,
): ValidationResult<ValidatedNewOrder> {
  const issues: ValidationIssue[] = [];
  const input: Partial<NewOrderInput> = isPlainRecord(raw) ? raw : {};
  const bounds = config.validation;

  const customerName = cleanText(input.customerName);
  if (customerName.length === 0) {
    issues.push({field: 'customerName', message: 'Customer name is required.'});
  } else if (customerName.length > bounds.maxCustomerNameLength) {
    issues.push({
      field: 'customerName',
      message: `Customer name must be ${bounds.maxCustomerNameLength} characters or fewer.`,
    });
  }

  const restaurantName = cleanText(input.restaurantName);
  if (restaurantName.length === 0) {
    issues.push({field: 'restaurantName', message: 'Restaurant name is required.'});
  } else if (restaurantName.length > bounds.maxRestaurantNameLength) {
    issues.push({
      field: 'restaurantName',
      message: `Restaurant name must be ${bounds.maxRestaurantNameLength} characters or fewer.`,
    });
  }

  const itemsSummary = cleanText(input.itemsSummary);
  if (itemsSummary.length === 0) {
    issues.push({field: 'itemsSummary', message: 'Order items summary is required.'});
  } else if (itemsSummary.length > bounds.maxItemsSummaryLength) {
    issues.push({
      field: 'itemsSummary',
      message: `Items summary must be ${bounds.maxItemsSummaryLength} characters or fewer.`,
    });
  }

  const courierName = cleanText(input.courierName);
  if (courierName.length === 0) {
    issues.push({field: 'courierName', message: 'Courier name is required.'});
  } else if (courierName.length > bounds.maxCourierNameLength) {
    issues.push({
      field: 'courierName',
      message: `Courier name must be ${bounds.maxCourierNameLength} characters or fewer.`,
    });
  }

  const zone = typeof input.zone === 'string' && config.zones.includes(input.zone) ? input.zone : '';
  if (zone === '') {
    issues.push({field: 'zone', message: 'Select a valid delivery zone from configuration.'});
  }

  const status =
    typeof input.status === 'string' && VALID_STATUSES.has(input.status)
      ? (input.status as DeliveryStatus)
      : DeliveryStatus.Preparing;
  if (typeof input.status !== 'string' || !VALID_STATUSES.has(input.status)) {
    issues.push({field: 'status', message: 'Select a valid delivery status.'});
  }

  const eta = parseFiniteNumber(input.etaMinutes);
  if (eta === null || eta < bounds.minEtaMinutes || eta > bounds.maxEtaMinutes) {
    issues.push({
      field: 'etaMinutes',
      message: `ETA must be between ${bounds.minEtaMinutes} and ${bounds.maxEtaMinutes} minutes.`,
    });
  }

  const distance = parseFiniteNumber(input.distanceKm);
  if (distance === null || distance < bounds.minDistanceKm || distance > bounds.maxDistanceKm) {
    issues.push({
      field: 'distanceKm',
      message: `Distance must be between ${bounds.minDistanceKm} and ${bounds.maxDistanceKm} km.`,
    });
  }

  const amount = parseFiniteNumber(input.amount);
  if (amount === null || amount < bounds.minOrderAmount || amount > bounds.maxOrderAmount) {
    issues.push({
      field: 'amount',
      message: `Order total must be between ${bounds.minOrderAmount.toFixed(2)} and ${bounds.maxOrderAmount.toFixed(2)}.`,
    });
  }

  return {
    ok: issues.length === 0,
    value: {
      customerName: customerName.slice(0, bounds.maxCustomerNameLength),
      restaurantName: restaurantName.slice(0, bounds.maxRestaurantNameLength),
      itemsSummary: itemsSummary.slice(0, bounds.maxItemsSummaryLength),
      courierName: courierName.slice(0, bounds.maxCourierNameLength),
      zone: zone || config.zones[0],
      status,
      etaMinutes: Math.round(eta ?? 28),
      distanceKm: Math.round((distance ?? 3.2) * 10) / 10,
      amount: Math.round((amount ?? 24.5) * 100) / 100,
    },
    issues,
  };
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and safely quotes CSV cells.
 */
export function sanitizeCsvCell(value: unknown, neutralizeFormulas = true): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const cleaned = raw.replace(/\r?\n/g, ' ');
  const neutralized =
    neutralizeFormulas && /^[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  const escaped = neutralized.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function validateConfigShape(raw: unknown): ValidationResult<TrackerConfig | null> {
  const issues: ValidationIssue[] = [];
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      value: null,
      issues: [{field: 'config', message: 'Configuration root must be a JSON object.'}],
    };
  }

  const requiredStringArrays = [
    'zones',
    'restaurants',
    'menuItems',
    'couriers',
    'customerFirstNames',
    'customerLastNames',
  ] as const;

  for (const key of requiredStringArrays) {
    const arr = raw[key];
    if (!Array.isArray(arr) || arr.length === 0 || !arr.every((item) => typeof item === 'string' && item.trim().length > 0)) {
      issues.push({field: key, message: `Config field "${key}" must be a non-empty array of strings.`});
    }
  }

  const statuses = raw.statuses;
  if (!Array.isArray(statuses) || statuses.length === 0) {
    issues.push({field: 'statuses', message: 'Config field "statuses" must be a non-empty array.'});
  } else {
    for (const st of statuses) {
      if (
        !isPlainRecord(st) ||
        typeof st.key !== 'string' ||
        !VALID_STATUSES.has(st.key) ||
        typeof st.label !== 'string' ||
        typeof st.weight !== 'number' ||
        !Number.isFinite(st.weight) ||
        st.weight <= 0 ||
        typeof st.color !== 'string' ||
        !/^#[0-9a-fA-F]{6}$/.test(st.color)
      ) {
        issues.push({field: 'statuses', message: 'One or more status definitions are invalid.'});
        break;
      }
    }
  }

  const dataset = raw.dataset;
  if (
    !isPlainRecord(dataset) ||
    typeof dataset.defaultSeed !== 'number' ||
    !Number.isFinite(dataset.defaultSeed) ||
    typeof dataset.defaultRecordCount !== 'number' ||
    !Number.isFinite(dataset.defaultRecordCount) ||
    typeof dataset.minRecordCount !== 'number' ||
    typeof dataset.maxRecordCount !== 'number' ||
    dataset.minRecordCount < 1 ||
    dataset.maxRecordCount < dataset.minRecordCount ||
    dataset.defaultRecordCount < dataset.minRecordCount ||
    dataset.defaultRecordCount > dataset.maxRecordCount ||
    typeof dataset.slaOnTimeMinutes !== 'number' ||
    dataset.slaOnTimeMinutes < 1
  ) {
    issues.push({field: 'dataset', message: 'Config "dataset" bounds are missing or invalid.'});
  }

  const pagination = raw.pagination;
  if (
    !isPlainRecord(pagination) ||
    !Array.isArray(pagination.allowedPageSizes) ||
    pagination.allowedPageSizes.length === 0 ||
    !pagination.allowedPageSizes.every((s) => typeof s === 'number' && Number.isInteger(s) && s > 0) ||
    typeof pagination.defaultPageSize !== 'number' ||
    !pagination.allowedPageSizes.includes(pagination.defaultPageSize)
  ) {
    issues.push({field: 'pagination', message: 'Config "pagination" settings are invalid.'});
  }

  const validation = raw.validation;
  if (
    !isPlainRecord(validation) ||
    typeof validation.maxSearchLength !== 'number' ||
    validation.maxSearchLength < 1 ||
    typeof validation.minOrderAmount !== 'number' ||
    typeof validation.maxOrderAmount !== 'number' ||
    validation.maxOrderAmount < validation.minOrderAmount
  ) {
    issues.push({field: 'validation', message: 'Config "validation" bounds are invalid.'});
  }

  const virtualization = raw.virtualization;
  if (
    !isPlainRecord(virtualization) ||
    typeof virtualization.defaultViewMode !== 'string' ||
    !VALID_VIEW_MODES.has(virtualization.defaultViewMode) ||
    typeof virtualization.rowHeightPx !== 'number' ||
    !Number.isFinite(virtualization.rowHeightPx) ||
    typeof virtualization.minRowHeightPx !== 'number' ||
    typeof virtualization.maxRowHeightPx !== 'number' ||
    virtualization.minRowHeightPx < 24 ||
    virtualization.maxRowHeightPx < virtualization.minRowHeightPx ||
    virtualization.rowHeightPx < virtualization.minRowHeightPx ||
    virtualization.rowHeightPx > virtualization.maxRowHeightPx ||
    typeof virtualization.viewportHeightPx !== 'number' ||
    virtualization.viewportHeightPx < 160 ||
    typeof virtualization.overscanRows !== 'number' ||
    typeof virtualization.maxOverscanRows !== 'number' ||
    virtualization.overscanRows < 0 ||
    virtualization.overscanRows > virtualization.maxOverscanRows
  ) {
    issues.push({field: 'virtualization', message: 'Config "virtualization" settings are missing or invalid.'});
  }

  const telemetry = raw.telemetry;
  if (
    !isPlainRecord(telemetry) ||
    typeof telemetry.maxVisibleZones !== 'number' ||
    telemetry.maxVisibleZones < 1 ||
    typeof telemetry.maxVisibleRiders !== 'number' ||
    telemetry.maxVisibleRiders < 1 ||
    typeof telemetry.highLoadActiveThreshold !== 'number' ||
    telemetry.highLoadActiveThreshold < 1 ||
    typeof telemetry.lateRiskPercentThreshold !== 'number' ||
    telemetry.lateRiskPercentThreshold < 0 ||
    telemetry.lateRiskPercentThreshold > 100
  ) {
    issues.push({field: 'telemetry', message: 'Config "telemetry" settings are missing or invalid.'});
  }

  const worker = raw.worker;
  if (
    !isPlainRecord(worker) ||
    typeof worker.enabled !== 'boolean' ||
    typeof worker.requestTimeoutMs !== 'number' ||
    !Number.isFinite(worker.requestTimeoutMs) ||
    worker.requestTimeoutMs < 100 ||
    worker.requestTimeoutMs > 60000 ||
    typeof worker.maxConsecutiveFailures !== 'number' ||
    !Number.isInteger(worker.maxConsecutiveFailures) ||
    worker.maxConsecutiveFailures < 1 ||
    typeof worker.maxPayloadRecords !== 'number' ||
    !Number.isInteger(worker.maxPayloadRecords) ||
    worker.maxPayloadRecords < 1
  ) {
    issues.push({field: 'worker', message: 'Config "worker" settings are missing or invalid.'});
  }

  const offline = raw.offline;
  if (
    !isPlainRecord(offline) ||
    typeof offline.enableServiceWorker !== 'boolean' ||
    typeof offline.cacheName !== 'string' ||
    offline.cacheName.trim().length === 0 ||
    typeof offline.configCacheControl !== 'string' ||
    offline.configCacheControl.trim().length === 0 ||
    typeof offline.assetCacheControl !== 'string' ||
    offline.assetCacheControl.trim().length === 0 ||
    typeof offline.htmlCacheControl !== 'string' ||
    offline.htmlCacheControl.trim().length === 0 ||
    typeof offline.swCacheControl !== 'string' ||
    offline.swCacheControl.trim().length === 0
  ) {
    issues.push({field: 'offline', message: 'Config "offline" cache settings are missing or invalid.'});
  }

  if (issues.length > 0) {
    return {ok: false, value: null, issues};
  }

  return {ok: true, value: raw as unknown as TrackerConfig, issues: []};
}
