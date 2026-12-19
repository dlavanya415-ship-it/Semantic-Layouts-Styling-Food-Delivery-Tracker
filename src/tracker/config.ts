/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {ConfigLoadResult, DeliveryStatus, TableViewMode, TrackerConfig} from './types.ts';
import {validateConfigShape} from './validation.ts';

export const FALLBACK_CONFIG: TrackerConfig = {
  schemaVersion: '1.0.0',
  appName: 'Dispatchline',
  regionLabel: 'Metro North & Harbor Dispatch',
  dataset: {
    defaultSeed: 170250,
    defaultRecordCount: 25000,
    minRecordCount: 1,
    maxRecordCount: 100000,
    timeWindowHours: 72,
    slaOnTimeMinutes: 38,
    currencySymbol: '$',
    distanceUnit: 'km',
  },
  pagination: {
    defaultPageSize: 50,
    allowedPageSizes: [25, 50, 100, 250],
    maxVisibleRowsSafety: 500,
  },
  virtualization: {
    defaultViewMode: TableViewMode.Virtualized,
    rowHeightPx: 56,
    minRowHeightPx: 40,
    maxRowHeightPx: 96,
    viewportHeightPx: 504,
    overscanRows: 8,
    maxOverscanRows: 50,
  },
  telemetry: {
    maxVisibleZones: 8,
    maxVisibleRiders: 12,
    highLoadActiveThreshold: 12,
    lateRiskPercentThreshold: 14,
  },
  worker: {
    enabled: true,
    requestTimeoutMs: 4000,
    maxConsecutiveFailures: 2,
    maxPayloadRecords: 100000,
  },
  offline: {
    enableServiceWorker: true,
    cacheName: 'dispatchline-shell-v1',
    configCacheControl: 'public, max-age=60, stale-while-revalidate=300',
    assetCacheControl: 'public, max-age=31536000, immutable',
    htmlCacheControl: 'no-cache',
    swCacheControl: 'no-cache, no-store, must-revalidate',
  },
  validation: {
    maxSearchLength: 120,
    maxCustomerNameLength: 80,
    maxRestaurantNameLength: 80,
    maxCourierNameLength: 64,
    maxItemsSummaryLength: 140,
    minOrderAmount: 1,
    maxOrderAmount: 2500,
    minEtaMinutes: 5,
    maxEtaMinutes: 240,
    minDistanceKm: 0.1,
    maxDistanceKm: 50,
    maxExportRows: 25000,
  },
  statuses: [
    {key: DeliveryStatus.Delivered, label: 'Delivered', weight: 54, color: '#15803d'},
    {key: DeliveryStatus.InTransit, label: 'In Transit', weight: 19, color: '#1d4ed8'},
    {key: DeliveryStatus.Preparing, label: 'Preparing', weight: 13, color: '#b45309'},
    {key: DeliveryStatus.Delayed, label: 'Delayed', weight: 9, color: '#b91c1c'},
    {key: DeliveryStatus.Cancelled, label: 'Cancelled', weight: 5, color: '#4b5563'},
  ],
  zones: [
    'Downtown Core',
    'Harbor District',
    'Midtown East',
    'Riverside West',
    'Northgate',
    'University Park',
    'Old Market',
    'Airport Corridor',
  ],
  restaurants: [
    'Kuroda Ramen House',
    'Bistro Marais',
    'Saffron & Salt Kitchen',
    'Copper Kettle Grill',
    'Verdant Bowl Co.',
    'Loom & Hearth Bakery',
    'Osteria Corso',
    'Harborline Poke',
  ],
  menuItems: [
    'Tonkotsu Ramen & Soft Egg',
    'Charred Chicken Grain Bowl',
    'Margherita Sourdough Pie',
    'Spicy Tuna Crispy Rice',
    'Crispy Cauliflower Tacos (3)',
    'Roast Lamb Flatbread',
    'Miso Glazed Salmon Box',
    'Braised Short Rib Rigatoni',
  ],
  couriers: [
    'Elena Novak',
    'Marcus Reid',
    'Priya Nair',
    'Daniel Okafor',
    'Hannah Lind',
    'Tomás Vega',
    'Kenji Sato',
    'Rachel Kim',
  ],
  customerFirstNames: ['Liam', 'Maya', 'Oliver', 'Zoe', 'Ethan', 'Nadia', 'Henry', 'Aisha'],
  customerLastNames: ['Bennett', 'Sharma', 'Morales', 'Chen', 'Walsh', 'Alvarez', 'Foster', 'Kapoor'],
  security: {
    allowUnsafeHtmlSinks: false,
    sanitizeCsvFormulas: true,
    cspMode: 'strict-self',
  },
  benchmarks: {
    warmupRuns: 1,
    measuredRuns: 5,
  },
};

export function parseExternalConfig(raw: unknown): ConfigLoadResult {
  const started = performance.now();
  const validation = validateConfigShape(raw);
  if (!validation.ok || !validation.value) {
    const firstIssue = validation.issues[0]?.message ?? 'Invalid configuration structure.';
    return {
      config: FALLBACK_CONFIG,
      source: 'fallback',
      loadTimeMs: performance.now() - started,
      warning: `External config rejected: ${firstIssue} Running with safe built-in defaults.`,
    };
  }
  return {
    config: validation.value,
    source: 'external-json',
    loadTimeMs: performance.now() - started,
    warning: null,
  };
}

export async function loadTrackerConfig(configUrl = '/config/tracker-config.json'): Promise<ConfigLoadResult> {
  const started = performance.now();
  try {
    const response = await fetch(configUrl, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      cache: 'no-store',
    });
    if (!response.ok) {
      return {
        config: FALLBACK_CONFIG,
        source: 'fallback',
        loadTimeMs: performance.now() - started,
        warning: `Could not load ${configUrl} (HTTP ${response.status}). Running with safe built-in defaults.`,
      };
    }
    const rawJson: unknown = await response.json();
    const parsed = parseExternalConfig(rawJson);
    return {
      ...parsed,
      loadTimeMs: performance.now() - started,
    };
  } catch {
    return {
      config: FALLBACK_CONFIG,
      source: 'fallback',
      loadTimeMs: performance.now() - started,
      warning: `Could not read ${configUrl}. Running with safe built-in defaults.`,
    };
  }
}
