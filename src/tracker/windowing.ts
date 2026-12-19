/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {TrackerConfig, ValidationIssue, VirtualWindowSlice} from './types.ts';
import {parseFiniteNumber} from './validation.ts';

export interface VirtualWindowInput {
  readonly totalRows: unknown;
  readonly scrollTopPx: unknown;
  readonly viewportHeightPx: unknown;
  readonly rowHeightPx?: unknown;
  readonly overscanRows?: unknown;
}

/**
 * Computes a deterministic, O(1) virtualized table slice with upfront validation.
 * Keeps mounted DOM rows bounded even when totalRows is 25,000+.
 */
export function computeVirtualWindow(
  input: VirtualWindowInput,
  config: TrackerConfig,
): VirtualWindowSlice {
  const warnings: ValidationIssue[] = [];
  const virt = config.virtualization;

  const rawTotal = parseFiniteNumber(input.totalRows);
  let totalRows = 0;
  if (rawTotal === null || rawTotal < 0) {
    if (input.totalRows !== 0 && input.totalRows !== undefined && input.totalRows !== null) {
      warnings.push({
        field: 'totalRows',
        message: 'Virtual window totalRows was invalid. Treated as 0 rows.',
      });
    }
    totalRows = 0;
  } else {
    totalRows = Math.floor(rawTotal);
  }

  const rawRowH = parseFiniteNumber(input.rowHeightPx);
  let rowHeightPx = virt.rowHeightPx;
  if (rawRowH !== null) {
    if (rawRowH < virt.minRowHeightPx || rawRowH > virt.maxRowHeightPx) {
      rowHeightPx = Math.min(virt.maxRowHeightPx, Math.max(virt.minRowHeightPx, Math.round(rawRowH)));
      warnings.push({
        field: 'rowHeightPx',
        message: `Row height clamped to configured bounds (${virt.minRowHeightPx}–${virt.maxRowHeightPx}px).`,
      });
    } else {
      rowHeightPx = Math.round(rawRowH);
    }
  } else if (input.rowHeightPx !== undefined && input.rowHeightPx !== null) {
    warnings.push({
      field: 'rowHeightPx',
      message: `Row height was invalid. Using configured default (${virt.rowHeightPx}px).`,
    });
  }

  const rawViewportH = parseFiniteNumber(input.viewportHeightPx);
  let viewportHeightPx = virt.viewportHeightPx;
  if (rawViewportH !== null && rawViewportH > 0) {
    viewportHeightPx = Math.max(rowHeightPx, rawViewportH);
  } else if (input.viewportHeightPx !== undefined && input.viewportHeightPx !== null) {
    warnings.push({
      field: 'viewportHeightPx',
      message: `Viewport height was invalid. Using configured default (${virt.viewportHeightPx}px).`,
    });
  }

  const rawOverscan = parseFiniteNumber(input.overscanRows);
  let overscanRows = virt.overscanRows;
  if (rawOverscan !== null) {
    if (rawOverscan < 0 || rawOverscan > virt.maxOverscanRows) {
      overscanRows = Math.min(virt.maxOverscanRows, Math.max(0, Math.floor(rawOverscan)));
      warnings.push({
        field: 'overscanRows',
        message: `Overscan rows clamped to 0–${virt.maxOverscanRows}.`,
      });
    } else {
      overscanRows = Math.floor(rawOverscan);
    }
  } else if (input.overscanRows !== undefined && input.overscanRows !== null) {
    warnings.push({
      field: 'overscanRows',
      message: `Overscan rows was invalid. Using configured default (${virt.overscanRows}).`,
    });
  }

  if (totalRows === 0) {
    return {
      totalRows: 0,
      startIndex: 0,
      endIndex: 0,
      visibleCount: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
      rowHeightPx,
      clampedScrollTopPx: 0,
      warnings,
    };
  }

  const totalHeightPx = totalRows * rowHeightPx;
  const maxScrollTop = Math.max(0, totalHeightPx - viewportHeightPx);

  const rawScrollTop = parseFiniteNumber(input.scrollTopPx);
  let clampedScrollTopPx = 0;
  if (rawScrollTop === null) {
    if (input.scrollTopPx !== undefined && input.scrollTopPx !== null && input.scrollTopPx !== '') {
      warnings.push({
        field: 'scrollTopPx',
        message: 'Scroll offset was invalid. Reset to top.',
      });
    }
    clampedScrollTopPx = 0;
  } else if (rawScrollTop < 0) {
    clampedScrollTopPx = 0;
    warnings.push({
      field: 'scrollTopPx',
      message: 'Scroll offset cannot be negative. Clamped to 0.',
    });
  } else if (rawScrollTop > maxScrollTop) {
    clampedScrollTopPx = maxScrollTop;
  } else {
    clampedScrollTopPx = rawScrollTop;
  }

  const firstVisible = Math.floor(clampedScrollTopPx / rowHeightPx);
  const visibleSpan = Math.ceil(viewportHeightPx / rowHeightPx);

  const startIndex = Math.max(0, firstVisible - overscanRows);
  const endIndex = Math.min(totalRows, firstVisible + visibleSpan + overscanRows);
  const visibleCount = Math.max(0, endIndex - startIndex);

  const topSpacerPx = startIndex * rowHeightPx;
  const bottomSpacerPx = Math.max(0, (totalRows - endIndex) * rowHeightPx);

  return {
    totalRows,
    startIndex,
    endIndex,
    visibleCount,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    rowHeightPx,
    clampedScrollTopPx,
    warnings,
  };
}
