/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DeliveryRecord,
  DeliveryStatus,
  RiderTelemetry,
  RiderZoneTelemetry,
  TrackerConfig,
  ValidationIssue,
  ZoneTelemetry,
} from './types.ts';

interface ZoneBucket {
  zone: string;
  totalOrders: number;
  activeLoad: number;
  deliveredCount: number;
  delayedCount: number;
  cancelledCount: number;
  completedForSla: number;
  onTimeCompleted: number;
  etaSum: number;
  distanceSum: number;
  revenueSum: number;
  courierCounts: Map<string, number>;
}

interface RiderBucket {
  courierName: string;
  totalOrders: number;
  activeLoad: number;
  deliveredCount: number;
  delayedCount: number;
  completedForSla: number;
  onTimeCompleted: number;
  etaSum: number;
  distanceSum: number;
  zoneCounts: Map<string, number>;
}

function getTopKey(counts: Map<string, number>): string {
  let bestKey = '—';
  let bestVal = -1;
  for (const [k, v] of counts.entries()) {
    if (v > bestVal || (v === bestVal && k.localeCompare(bestKey) < 0)) {
      bestKey = k;
      bestVal = v;
    }
  }
  return bestKey;
}

/**
 * Single-pass O(n) rider and zone telemetry aggregator over matched delivery records.
 * Safely skips malformed entries and handles empty or non-array datasets without crashing.
 */
export function computeRiderZoneTelemetry(
  records: unknown,
  config: TrackerConfig,
): RiderZoneTelemetry {
  const started = performance.now();
  const warnings: ValidationIssue[] = [];

  if (!Array.isArray(records)) {
    warnings.push({
      field: 'records',
      message: 'Telemetry dataset was not an array. Displayed empty telemetry safely.',
    });
    return {
      totalOrders: 0,
      zones: [],
      riders: [],
      busiestZone: null,
      highestRiskZone: null,
      busiestRider: null,
      telemetryTimeMs: performance.now() - started,
      warnings,
    };
  }

  const slaThreshold = config.dataset.slaOnTimeMinutes;
  const highLoadThreshold = config.telemetry.highLoadActiveThreshold;
  const lateRiskThreshold = config.telemetry.lateRiskPercentThreshold;

  const zoneMap = new Map<string, ZoneBucket>();
  const riderMap = new Map<string, RiderBucket>();
  let validOrders = 0;
  let skippedCount = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i] as Partial<DeliveryRecord> | null | undefined;
    if (
      !rec ||
      typeof rec !== 'object' ||
      typeof rec.zone !== 'string' ||
      typeof rec.courierName !== 'string' ||
      typeof rec.status !== 'string' ||
      typeof rec.etaMinutes !== 'number' ||
      !Number.isFinite(rec.etaMinutes) ||
      typeof rec.distanceKm !== 'number' ||
      !Number.isFinite(rec.distanceKm) ||
      typeof rec.amount !== 'number' ||
      !Number.isFinite(rec.amount)
    ) {
      skippedCount++;
      continue;
    }

    validOrders++;

    let zBucket = zoneMap.get(rec.zone);
    if (!zBucket) {
      zBucket = {
        zone: rec.zone,
        totalOrders: 0,
        activeLoad: 0,
        deliveredCount: 0,
        delayedCount: 0,
        cancelledCount: 0,
        completedForSla: 0,
        onTimeCompleted: 0,
        etaSum: 0,
        distanceSum: 0,
        revenueSum: 0,
        courierCounts: new Map<string, number>(),
      };
      zoneMap.set(rec.zone, zBucket);
    }

    let rBucket = riderMap.get(rec.courierName);
    if (!rBucket) {
      rBucket = {
        courierName: rec.courierName,
        totalOrders: 0,
        activeLoad: 0,
        deliveredCount: 0,
        delayedCount: 0,
        completedForSla: 0,
        onTimeCompleted: 0,
        etaSum: 0,
        distanceSum: 0,
        zoneCounts: new Map<string, number>(),
      };
      riderMap.set(rec.courierName, rBucket);
    }

    zBucket.totalOrders++;
    zBucket.etaSum += rec.etaMinutes;
    zBucket.distanceSum += rec.distanceKm;
    zBucket.revenueSum += rec.amount;
    zBucket.courierCounts.set(rec.courierName, (zBucket.courierCounts.get(rec.courierName) ?? 0) + 1);

    rBucket.totalOrders++;
    rBucket.etaSum += rec.etaMinutes;
    rBucket.distanceSum += rec.distanceKm;
    rBucket.zoneCounts.set(rec.zone, (rBucket.zoneCounts.get(rec.zone) ?? 0) + 1);

    switch (rec.status) {
      case DeliveryStatus.Delivered: {
        zBucket.deliveredCount++;
        rBucket.deliveredCount++;
        zBucket.completedForSla++;
        rBucket.completedForSla++;
        const actual = typeof rec.actualMinutes === 'number' && Number.isFinite(rec.actualMinutes)
          ? rec.actualMinutes
          : rec.etaMinutes;
        if (actual <= slaThreshold) {
          zBucket.onTimeCompleted++;
          rBucket.onTimeCompleted++;
        }
        break;
      }
      case DeliveryStatus.InTransit:
      case DeliveryStatus.Preparing:
        zBucket.activeLoad++;
        rBucket.activeLoad++;
        break;
      case DeliveryStatus.Delayed:
        zBucket.delayedCount++;
        rBucket.delayedCount++;
        zBucket.completedForSla++;
        rBucket.completedForSla++;
        break;
      case DeliveryStatus.Cancelled:
        zBucket.cancelledCount++;
        break;
      default:
        break;
    }
  }

  if (skippedCount > 0) {
    warnings.push({
      field: 'records',
      message: `Skipped ${skippedCount.toLocaleString()} malformed record(s) during telemetry aggregation.`,
    });
  }

  const zones: ZoneTelemetry[] = [];
  for (const b of zoneMap.values()) {
    const delayedRatePercent = b.totalOrders > 0 ? (b.delayedCount / b.totalOrders) * 100 : 0;
    const onTimeRatePercent = b.completedForSla > 0 ? (b.onTimeCompleted / b.completedForSla) * 100 : 0;
    zones.push({
      zone: b.zone,
      totalOrders: b.totalOrders,
      activeLoad: b.activeLoad,
      deliveredCount: b.deliveredCount,
      delayedCount: b.delayedCount,
      cancelledCount: b.cancelledCount,
      avgEtaMinutes: b.totalOrders > 0 ? b.etaSum / b.totalOrders : 0,
      avgDistanceKm: b.totalOrders > 0 ? b.distanceSum / b.totalOrders : 0,
      onTimeRatePercent,
      delayedRatePercent,
      totalRevenue: b.revenueSum,
      topCourier: getTopKey(b.courierCounts),
      highLoad: b.activeLoad >= highLoadThreshold,
      lateRisk: delayedRatePercent >= lateRiskThreshold,
    });
  }
  zones.sort((a, b) => b.totalOrders - a.totalOrders || a.zone.localeCompare(b.zone));

  const riders: RiderTelemetry[] = [];
  for (const b of riderMap.values()) {
    const delayedRatePercent = b.totalOrders > 0 ? (b.delayedCount / b.totalOrders) * 100 : 0;
    const onTimeRatePercent = b.completedForSla > 0 ? (b.onTimeCompleted / b.completedForSla) * 100 : 0;
    riders.push({
      courierName: b.courierName,
      totalOrders: b.totalOrders,
      activeLoad: b.activeLoad,
      deliveredCount: b.deliveredCount,
      delayedCount: b.delayedCount,
      onTimeRatePercent,
      delayedRatePercent,
      avgEtaMinutes: b.totalOrders > 0 ? b.etaSum / b.totalOrders : 0,
      totalDistanceKm: b.distanceSum,
      primaryZone: getTopKey(b.zoneCounts),
      zoneCount: b.zoneCounts.size,
      highLoad: b.activeLoad >= highLoadThreshold,
      lateRisk: delayedRatePercent >= lateRiskThreshold,
    });
  }
  riders.sort((a, b) => b.activeLoad - a.activeLoad || b.totalOrders - a.totalOrders || a.courierName.localeCompare(b.courierName));

  let highestRiskZone: string | null = null;
  let highestRiskRate = -1;
  for (const z of zones) {
    if (z.delayedRatePercent > highestRiskRate) {
      highestRiskRate = z.delayedRatePercent;
      highestRiskZone = z.zone;
    }
  }

  return {
    totalOrders: validOrders,
    zones,
    riders,
    busiestZone: zones[0]?.zone ?? null,
    highestRiskZone,
    busiestRider: riders[0]?.courierName ?? null,
    telemetryTimeMs: performance.now() - started,
    warnings,
  };
}
