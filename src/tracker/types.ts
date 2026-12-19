/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export enum DeliveryStatus {
  Delivered = 'delivered',
  InTransit = 'in_transit',
  Preparing = 'preparing',
  Delayed = 'delayed',
  Cancelled = 'cancelled',
}

export enum SortField {
  PlacedAt = 'placedAt',
  EtaMinutes = 'etaMinutes',
  Amount = 'amount',
  DistanceKm = 'distanceKm',
  OrderId = 'orderId',
}

export enum SortDirection {
  Asc = 'asc',
  Desc = 'desc',
}

export enum TableViewMode {
  Paginated = 'paginated',
  Virtualized = 'virtualized',
}

export interface StatusDefinition {
  readonly key: DeliveryStatus;
  readonly label: string;
  readonly weight: number;
  readonly color: string;
}

export interface TrackerConfig {
  readonly schemaVersion: string;
  readonly appName: string;
  readonly regionLabel: string;
  readonly dataset: {
    readonly defaultSeed: number;
    readonly defaultRecordCount: number;
    readonly minRecordCount: number;
    readonly maxRecordCount: number;
    readonly timeWindowHours: number;
    readonly slaOnTimeMinutes: number;
    readonly currencySymbol: string;
    readonly distanceUnit: string;
  };
  readonly pagination: {
    readonly defaultPageSize: number;
    readonly allowedPageSizes: readonly number[];
    readonly maxVisibleRowsSafety: number;
  };
  readonly virtualization: {
    readonly defaultViewMode: TableViewMode;
    readonly rowHeightPx: number;
    readonly minRowHeightPx: number;
    readonly maxRowHeightPx: number;
    readonly viewportHeightPx: number;
    readonly overscanRows: number;
    readonly maxOverscanRows: number;
  };
  readonly telemetry: {
    readonly maxVisibleZones: number;
    readonly maxVisibleRiders: number;
    readonly highLoadActiveThreshold: number;
    readonly lateRiskPercentThreshold: number;
  };
  readonly worker: {
    readonly enabled: boolean;
    readonly requestTimeoutMs: number;
    readonly maxConsecutiveFailures: number;
    readonly maxPayloadRecords: number;
  };
  readonly offline: {
    readonly enableServiceWorker: boolean;
    readonly cacheName: string;
    readonly configCacheControl: string;
    readonly assetCacheControl: string;
    readonly htmlCacheControl: string;
    readonly swCacheControl: string;
  };
  readonly validation: {
    readonly maxSearchLength: number;
    readonly maxCustomerNameLength: number;
    readonly maxRestaurantNameLength: number;
    readonly maxCourierNameLength: number;
    readonly maxItemsSummaryLength: number;
    readonly minOrderAmount: number;
    readonly maxOrderAmount: number;
    readonly minEtaMinutes: number;
    readonly maxEtaMinutes: number;
    readonly minDistanceKm: number;
    readonly maxDistanceKm: number;
    readonly maxExportRows: number;
  };
  readonly statuses: readonly StatusDefinition[];
  readonly zones: readonly string[];
  readonly restaurants: readonly string[];
  readonly menuItems: readonly string[];
  readonly couriers: readonly string[];
  readonly customerFirstNames: readonly string[];
  readonly customerLastNames: readonly string[];
  readonly security: {
    readonly allowUnsafeHtmlSinks: boolean;
    readonly sanitizeCsvFormulas: boolean;
    readonly cspMode: string;
  };
  readonly benchmarks: {
    readonly warmupRuns: number;
    readonly measuredRuns: number;
  };
}

export interface DeliveryRecord {
  readonly id: string;
  readonly numericId: number;
  readonly customerName: string;
  readonly restaurantName: string;
  readonly itemsSummary: string;
  readonly courierName: string;
  readonly zone: string;
  readonly status: DeliveryStatus;
  readonly placedAtMs: number;
  readonly etaMinutes: number;
  readonly actualMinutes: number | null;
  readonly distanceKm: number;
  readonly amount: number;
  readonly searchIndex: string;
}

export interface FilterCriteria {
  readonly query: string;
  readonly status: DeliveryStatus | 'all';
  readonly zone: string;
  readonly sortField: SortField;
  readonly sortDirection: SortDirection;
  readonly page: number;
  readonly pageSize: number;
}

export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

export interface ValidationResult<T> {
  readonly ok: boolean;
  readonly value: T;
  readonly issues: readonly ValidationIssue[];
}

export interface StatusCounts {
  readonly delivered: number;
  readonly in_transit: number;
  readonly preparing: number;
  readonly delayed: number;
  readonly cancelled: number;
}

export interface AggregateMetrics {
  readonly matchedCount: number;
  readonly avgEtaMinutes: number;
  readonly avgOrderAmount: number;
  readonly onTimeRatePercent: number;
  readonly totalRevenue: number;
  readonly statusCounts: StatusCounts;
}

export interface QueryResult {
  readonly records: readonly DeliveryRecord[];
  readonly pageRecords: readonly DeliveryRecord[];
  readonly totalMatched: number;
  readonly totalPages: number;
  readonly currentPage: number;
  readonly pageSize: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly metrics: AggregateMetrics;
  readonly filterTimeMs: number;
  readonly sortTimeMs: number;
  readonly aggregateTimeMs: number;
  readonly totalQueryTimeMs: number;
  readonly warnings: readonly ValidationIssue[];
}

export interface SeedResult {
  readonly records: DeliveryRecord[];
  readonly seed: number;
  readonly count: number;
  readonly seedTimeMs: number;
  readonly warnings: readonly ValidationIssue[];
}

export interface NewOrderInput {
  readonly customerName: unknown;
  readonly restaurantName: unknown;
  readonly itemsSummary: unknown;
  readonly courierName: unknown;
  readonly zone: unknown;
  readonly status: unknown;
  readonly etaMinutes: unknown;
  readonly distanceKm: unknown;
  readonly amount: unknown;
}

export interface ValidatedNewOrder {
  readonly customerName: string;
  readonly restaurantName: string;
  readonly itemsSummary: string;
  readonly courierName: string;
  readonly zone: string;
  readonly status: DeliveryStatus;
  readonly etaMinutes: number;
  readonly distanceKm: number;
  readonly amount: number;
}

export interface BenchmarkMeasurement {
  readonly label: string;
  readonly minMs: number;
  readonly medianMs: number;
  readonly maxMs: number;
  readonly meanMs: number;
  readonly sampleCount: number;
  readonly matchedCount: number;
}

export interface ConfigLoadResult {
  readonly config: TrackerConfig;
  readonly source: 'external-json' | 'fallback';
  readonly loadTimeMs: number;
  readonly warning: string | null;
}

export interface TimingSnapshot {
  readonly seedMs: number;
  readonly filterMs: number;
  readonly sortMs: number;
  readonly renderMs: number;
  readonly totalRecords: number;
  readonly matchedRecords: number;
  readonly updatedAtIso: string;
}

export interface VirtualWindowSlice {
  readonly totalRows: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly visibleCount: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
  readonly totalHeightPx: number;
  readonly rowHeightPx: number;
  readonly clampedScrollTopPx: number;
  readonly warnings: readonly ValidationIssue[];
}

export interface ZoneTelemetry {
  readonly zone: string;
  readonly totalOrders: number;
  readonly activeLoad: number;
  readonly deliveredCount: number;
  readonly delayedCount: number;
  readonly cancelledCount: number;
  readonly avgEtaMinutes: number;
  readonly avgDistanceKm: number;
  readonly onTimeRatePercent: number;
  readonly delayedRatePercent: number;
  readonly totalRevenue: number;
  readonly topCourier: string;
  readonly highLoad: boolean;
  readonly lateRisk: boolean;
}

export interface RiderTelemetry {
  readonly courierName: string;
  readonly totalOrders: number;
  readonly activeLoad: number;
  readonly deliveredCount: number;
  readonly delayedCount: number;
  readonly onTimeRatePercent: number;
  readonly delayedRatePercent: number;
  readonly avgEtaMinutes: number;
  readonly totalDistanceKm: number;
  readonly primaryZone: string;
  readonly zoneCount: number;
  readonly highLoad: boolean;
  readonly lateRisk: boolean;
}

export interface RiderZoneTelemetry {
  readonly totalOrders: number;
  readonly zones: readonly ZoneTelemetry[];
  readonly riders: readonly RiderTelemetry[];
  readonly busiestZone: string | null;
  readonly highestRiskZone: string | null;
  readonly busiestRider: string | null;
  readonly telemetryTimeMs: number;
  readonly warnings: readonly ValidationIssue[];
}

export type ExecutionEngine = 'worker' | 'main-thread-fallback';

export interface WorkerQueryBundle {
  readonly queryResult: QueryResult;
  readonly telemetry: RiderZoneTelemetry;
  readonly engine: ExecutionEngine;
  readonly roundTripMs: number;
  readonly computeTimeMs: number;
  readonly fallbackReason: string | null;
}
