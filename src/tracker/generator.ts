/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {DeliveryRecord, DeliveryStatus, SeedResult, TrackerConfig} from './types.ts';
import {validateRecordCount, validateSeed} from './validation.ts';

/**
 * Deterministic Mulberry32 PRNG for reproducible 25,000-record datasets.
 */
function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildWeightedStatusTable(config: TrackerConfig): {
  thresholds: number[];
  keys: DeliveryStatus[];
  totalWeight: number;
} {
  const thresholds: number[] = [];
  const keys: DeliveryStatus[] = [];
  let running = 0;
  for (const def of config.statuses) {
    running += def.weight;
    thresholds.push(running);
    keys.push(def.key);
  }
  return {thresholds, keys, totalWeight: running};
}

function pickStatus(
  rand: number,
  thresholds: readonly number[],
  keys: readonly DeliveryStatus[],
  totalWeight: number,
): DeliveryStatus {
  const scaled = rand * totalWeight;
  for (let i = 0; i < thresholds.length; i++) {
    if (scaled < thresholds[i]) {
      return keys[i];
    }
  }
  return keys[keys.length - 1];
}

export function buildSearchIndex(
  id: string,
  customerName: string,
  restaurantName: string,
  itemsSummary: string,
  courierName: string,
  zone: string,
  status: DeliveryStatus,
): string {
  return `${id} ${customerName} ${restaurantName} ${itemsSummary} ${courierName} ${zone} ${status}`.toLowerCase();
}

export function formatOrderId(sequenceNumber: number): string {
  const num = Math.max(1, Math.floor(sequenceNumber));
  return `DL-${String(100000 + num)}`;
}

export function generateDeliveries(
  config: TrackerConfig,
  rawSeed?: unknown,
  rawCount?: unknown,
  referenceNowMs = Date.UTC(2026, 11, 19, 17, 0, 0),
): SeedResult {
  const seedCheck = validateSeed(rawSeed, config.dataset.defaultSeed);
  const countCheck = validateRecordCount(rawCount, config);
  const warnings = [...seedCheck.issues, ...countCheck.issues];

  const seed = seedCheck.value;
  const count = countCheck.value;
  const started = performance.now();

  const rand = createPrng(seed);
  const {thresholds, keys, totalWeight} = buildWeightedStatusTable(config);

  const zones = config.zones;
  const restaurants = config.restaurants;
  const menuItems = config.menuItems;
  const couriers = config.couriers;
  const firstNames = config.customerFirstNames;
  const lastNames = config.customerLastNames;

  const zoneLen = zones.length;
  const restLen = restaurants.length;
  const itemLen = menuItems.length;
  const courierLen = couriers.length;
  const firstLen = firstNames.length;
  const lastLen = lastNames.length;
  const windowMs = config.dataset.timeWindowHours * 3600 * 1000;

  const records = new Array<DeliveryRecord>(count);

  for (let i = 0; i < count; i++) {
    const numericId = i + 1;
    const id = formatOrderId(numericId);
    const first = firstNames[(rand() * firstLen) | 0];
    const last = lastNames[(rand() * lastLen) | 0];
    const customerName = `${first} ${last}`;
    const restaurantName = restaurants[(rand() * restLen) | 0];
    const itemsSummary = menuItems[(rand() * itemLen) | 0];
    const courierName = couriers[(rand() * courierLen) | 0];
    const zone = zones[(rand() * zoneLen) | 0];
    const status = pickStatus(rand(), thresholds, keys, totalWeight);

    const ageOffsetMs = Math.floor(rand() * windowMs);
    const placedAtMs = referenceNowMs - ageOffsetMs;
    const distanceKm = Math.round((0.8 + rand() * 14.2) * 10) / 10;
    const baseEta = 14 + Math.round(distanceKm * 2.1 + rand() * 16);
    const etaMinutes = Math.min(config.validation.maxEtaMinutes, Math.max(config.validation.minEtaMinutes, baseEta));

    let actualMinutes: number | null = null;
    if (status === DeliveryStatus.Delivered) {
      const variance = Math.round((rand() - 0.35) * 14);
      actualMinutes = Math.max(8, etaMinutes + variance);
    } else if (status === DeliveryStatus.Delayed) {
      actualMinutes = etaMinutes + 12 + Math.floor(rand() * 26);
    }

    const amount = Math.round((12.5 + rand() * 76.5) * 100) / 100;

    records[i] = {
      id,
      numericId,
      customerName,
      restaurantName,
      itemsSummary,
      courierName,
      zone,
      status,
      placedAtMs,
      etaMinutes,
      actualMinutes,
      distanceKm,
      amount,
      searchIndex: buildSearchIndex(
        id,
        customerName,
        restaurantName,
        itemsSummary,
        courierName,
        zone,
        status,
      ),
    };
  }

  return {
    records,
    seed,
    count,
    seedTimeMs: performance.now() - started,
    warnings,
  };
}
