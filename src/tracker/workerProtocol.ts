/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DeliveryRecord,
  FilterCriteria,
  QueryResult,
  RiderZoneTelemetry,
  TrackerConfig,
  ValidationIssue,
  ValidationResult,
} from './types.ts';
import {validateConfigShape, validateFilterCriteria} from './validation.ts';

export type WorkerRequest =
  | {
      readonly type: 'init';
      readonly requestId: number;
      readonly config: TrackerConfig;
      readonly records: readonly DeliveryRecord[];
    }
  | {
      readonly type: 'prepend';
      readonly requestId: number;
      readonly record: DeliveryRecord;
    }
  | {
      readonly type: 'query';
      readonly requestId: number;
      readonly criteria: FilterCriteria;
    };

export type WorkerResponse =
  | {
      readonly type: 'init_ack';
      readonly requestId: number;
      readonly recordCount: number;
      readonly syncTimeMs: number;
    }
  | {
      readonly type: 'query_result';
      readonly requestId: number;
      readonly queryResult: QueryResult;
      readonly telemetry: RiderZoneTelemetry;
      readonly computeTimeMs: number;
    }
  | {
      readonly type: 'error';
      readonly requestId: number;
      readonly message: string;
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export function validateWorkerRequest(
  raw: unknown,
  fallbackConfig: TrackerConfig,
): ValidationResult<WorkerRequest | null> {
  const issues: ValidationIssue[] = [];
  if (!isObject(raw)) {
    return {
      ok: false,
      value: null,
      issues: [{field: 'message', message: 'Worker request must be an object.'}],
    };
  }

  const requestId = raw.requestId;
  if (!isValidRequestId(requestId)) {
    return {
      ok: false,
      value: null,
      issues: [{field: 'requestId', message: 'Worker requestId must be a positive integer.'}],
    };
  }

  const type = raw.type;
  if (type === 'init') {
    const configCheck = validateConfigShape(raw.config);
    if (!configCheck.ok || !configCheck.value) {
      return {
        ok: false,
        value: null,
        issues: [{field: 'config', message: 'Worker init config failed validation.'}],
      };
    }
    if (!Array.isArray(raw.records)) {
      return {
        ok: false,
        value: null,
        issues: [{field: 'records', message: 'Worker init records must be an array.'}],
      };
    }
    if (raw.records.length > configCheck.value.worker.maxPayloadRecords) {
      return {
        ok: false,
        value: null,
        issues: [
          {
            field: 'records',
            message: `Worker init payload exceeded maxPayloadRecords (${configCheck.value.worker.maxPayloadRecords}).`,
          },
        ],
      };
    }
    return {
      ok: true,
      value: {
        type: 'init',
        requestId,
        config: configCheck.value,
        records: raw.records as readonly DeliveryRecord[],
      },
      issues: [],
    };
  }

  if (type === 'prepend') {
    const rec = raw.record;
    if (
      !isObject(rec) ||
      typeof rec.id !== 'string' ||
      typeof rec.customerName !== 'string' ||
      typeof rec.restaurantName !== 'string' ||
      typeof rec.zone !== 'string' ||
      typeof rec.courierName !== 'string' ||
      typeof rec.status !== 'string' ||
      typeof rec.amount !== 'number' ||
      !Number.isFinite(rec.amount) ||
      typeof rec.etaMinutes !== 'number' ||
      !Number.isFinite(rec.etaMinutes) ||
      typeof rec.distanceKm !== 'number' ||
      !Number.isFinite(rec.distanceKm) ||
      typeof rec.searchIndex !== 'string'
    ) {
      return {
        ok: false,
        value: null,
        issues: [{field: 'record', message: 'Worker prepend record payload is invalid.'}],
      };
    }
    return {
      ok: true,
      value: {
        type: 'prepend',
        requestId,
        record: rec as unknown as DeliveryRecord,
      },
      issues: [],
    };
  }

  if (type === 'query') {
    const criteriaCheck = validateFilterCriteria(raw.criteria, fallbackConfig);
    issues.push(...criteriaCheck.issues);
    return {
      ok: true,
      value: {
        type: 'query',
        requestId,
        criteria: criteriaCheck.value,
      },
      issues,
    };
  }

  return {
    ok: false,
    value: null,
    issues: [{field: 'type', message: 'Unknown worker request type.'}],
  };
}

export function validateWorkerResponse(raw: unknown): ValidationResult<WorkerResponse | null> {
  if (!isObject(raw)) {
    return {
      ok: false,
      value: null,
      issues: [{field: 'message', message: 'Worker response must be an object.'}],
    };
  }

  const requestId = raw.requestId;
  if (!isValidRequestId(requestId)) {
    return {
      ok: false,
      value: null,
      issues: [{field: 'requestId', message: 'Worker response requestId is invalid.'}],
    };
  }

  if (raw.type === 'init_ack') {
    if (
      typeof raw.recordCount !== 'number' ||
      !Number.isFinite(raw.recordCount) ||
      raw.recordCount < 0 ||
      typeof raw.syncTimeMs !== 'number' ||
      !Number.isFinite(raw.syncTimeMs)
    ) {
      return {
        ok: false,
        value: null,
        issues: [{field: 'init_ack', message: 'Malformed init_ack worker response.'}],
      };
    }
    return {ok: true, value: raw as unknown as WorkerResponse, issues: []};
  }

  if (raw.type === 'query_result') {
    const qr = raw.queryResult;
    const tel = raw.telemetry;
    if (
      !isObject(qr) ||
      !Array.isArray(qr.records) ||
      !Array.isArray(qr.pageRecords) ||
      typeof qr.totalMatched !== 'number' ||
      !Number.isFinite(qr.totalMatched) ||
      !isObject(tel) ||
      !Array.isArray(tel.zones) ||
      !Array.isArray(tel.riders) ||
      typeof raw.computeTimeMs !== 'number' ||
      !Number.isFinite(raw.computeTimeMs)
    ) {
      return {
        ok: false,
        value: null,
        issues: [{field: 'query_result', message: 'Malformed query_result worker response.'}],
      };
    }
    return {ok: true, value: raw as unknown as WorkerResponse, issues: []};
  }

  if (raw.type === 'error' && typeof raw.message === 'string') {
    return {ok: true, value: raw as unknown as WorkerResponse, issues: []};
  }

  return {
    ok: false,
    value: null,
    issues: [{field: 'type', message: 'Unknown worker response type.'}],
  };
}
