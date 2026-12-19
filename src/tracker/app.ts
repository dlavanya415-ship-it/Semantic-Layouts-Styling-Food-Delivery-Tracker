/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {runSuiteBenchmark} from './benchmark.ts';
import {FALLBACK_CONFIG, loadTrackerConfig} from './config.ts';
import {
  clearChildren,
  el,
  formatClockTime,
  formatCurrency,
  formatMs,
  formatRelativeTime,
  safeImageUrl,
  svgEl,
} from './dom.ts';
import {buildSearchIndex, formatOrderId, generateDeliveries} from './generator.ts';
import {buildSafeCsvExport} from './query.ts';
import {
  BenchmarkMeasurement,
  ConfigLoadResult,
  DeliveryRecord,
  DeliveryStatus,
  ExecutionEngine,
  FilterCriteria,
  QueryResult,
  RiderZoneTelemetry,
  SortDirection,
  SortField,
  StatusDefinition,
  TableViewMode,
  TrackerConfig,
  ValidationIssue,
} from './types.ts';
import {
  validateNewOrderInput,
  validatePageNumber,
  validateRecordCount,
  validateRowIndexJump,
  validateSearchQuery,
  validateSeed,
  validateViewMode,
} from './validation.ts';
import {computeVirtualWindow} from './windowing.ts';
import {createTrackerWorkerClient} from './workerClient.ts';

const HERO_IMAGE_PATH = '/src/assets/images/hero_delivery_dispatch_1797699815520.jpg';
const PACKING_IMAGE_PATH = '/src/assets/images/dispatch_packing_station_1797699815778.jpg';

interface AppState {
  config: TrackerConfig;
  configSource: ConfigLoadResult['source'];
  configLoadMs: number;
  configWarning: string | null;
  referenceNowMs: number;
  seed: number;
  recordCount: number;
  dataset: DeliveryRecord[];
  nextNumericId: number;
  criteria: FilterCriteria;
  lastResult: QueryResult | null;
  seedMs: number;
  renderMs: number;
  alertMessages: string[];
  successMessage: string | null;
  benchmarkResults: BenchmarkMeasurement[];
  searchDebounceId: number | null;
  viewMode: TableViewMode;
  virtualScrollTopPx: number;
  virtualRafId: number | null;
  lastWindowMs: number;
  lastMountedRows: number;
  lastTelemetry: RiderZoneTelemetry | null;
  telemetryTab: 'zones' | 'riders';
  activeEngine: ExecutionEngine;
  workerFallbackReason: string | null;
  lastRoundTripMs: number;
  lastComputeMs: number;
  activeQuerySeq: number;
  offlineMode: boolean;
  swStatus: string;
}

function getStatusMap(config: TrackerConfig): Map<DeliveryStatus, StatusDefinition> {
  const map = new Map<DeliveryStatus, StatusDefinition>();
  for (const def of config.statuses) {
    map.set(def.key, def);
  }
  return map;
}

function createImageWithFallback(src: string, alt: string, captionTitle: string, aspectClass: string): HTMLElement {
  const frame = el('div', {className: `media-frame ${aspectClass}`});
  const safeSrc = safeImageUrl(src);

  const fallback = el('div', {
    className: 'media-fallback',
    attrs: {'aria-hidden': 'true'},
    children: [
      svgEl('svg', {viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', class: 'media-fallback-icon'}, [
        svgEl('path', {d: 'M3 7h11v10H3z'}),
        svgEl('path', {d: 'M14 10h4l3 3v4h-7z'}),
        svgEl('circle', {cx: '7.5', cy: '17.5', r: '1.5'}),
        svgEl('circle', {cx: '17.5', cy: '17.5', r: '1.5'}),
      ]),
      el('span', {className: 'media-fallback-title', text: captionTitle}),
    ],
  });

  if (safeSrc) {
    const img = el('img', {
      className: 'media-image',
      attrs: {
        src: safeSrc,
        alt,
        loading: 'eager',
        decoding: 'async',
        referrerpolicy: 'no-referrer',
      },
    });
    img.addEventListener('error', () => {
      img.hidden = true;
      fallback.hidden = false;
    });
    fallback.hidden = true;
    frame.appendChild(img);
  }
  frame.appendChild(fallback);
  return frame;
}

export async function bootstrapTracker(root: HTMLElement): Promise<void> {
  clearChildren(root);

  const initialLoader = el('div', {
    className: 'boot-shell',
    attrs: {role: 'status', 'aria-live': 'polite'},
    children: [
      el('p', {className: 'boot-title', text: 'Dispatchline'}),
      el('p', {className: 'boot-copy', text: 'Loading configuration and generating 25,000 delivery records...'}),
    ],
  });
  root.appendChild(initialLoader);

  const configResult = await loadTrackerConfig('/config/tracker-config.json');
  const config = configResult.config ?? FALLBACK_CONFIG;
  const referenceNowMs = Date.now();
  const generated = generateDeliveries(
    config,
    config.dataset.defaultSeed,
    config.dataset.defaultRecordCount,
    referenceNowMs,
  );

  const state: AppState = {
    config,
    configSource: configResult.source,
    configLoadMs: configResult.loadTimeMs,
    configWarning: configResult.warning,
    referenceNowMs,
    seed: generated.seed,
    recordCount: generated.count,
    dataset: generated.records,
    nextNumericId: generated.count + 1,
    criteria: {
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
      pageSize: config.pagination.defaultPageSize,
    },
    lastResult: null,
    seedMs: generated.seedTimeMs,
    renderMs: 0,
    alertMessages: configResult.warning ? [configResult.warning] : [],
    successMessage: null,
    benchmarkResults: [],
    searchDebounceId: null,
    viewMode: validateViewMode(config.virtualization.defaultViewMode).value,
    virtualScrollTopPx: 0,
    virtualRafId: null,
    lastWindowMs: 0,
    lastMountedRows: 0,
    lastTelemetry: null,
    telemetryTab: 'zones',
    activeEngine: config.worker.enabled ? 'worker' : 'main-thread-fallback',
    workerFallbackReason: config.worker.enabled ? null : 'Disabled in config/tracker-config.json',
    lastRoundTripMs: 0,
    lastComputeMs: 0,
    activeQuerySeq: 0,
    offlineMode: typeof navigator !== 'undefined' ? !navigator.onLine : false,
    swStatus: config.offline.enableServiceWorker ? 'Registering' : 'Disabled',
  };

  const workerClient = createTrackerWorkerClient(state.config);
  const initialWorkerStatus = await workerClient.syncDataset(state.dataset, state.config);
  state.activeEngine = initialWorkerStatus.engine;
  state.workerFallbackReason = initialWorkerStatus.fallbackReason;

  let statusMap = getStatusMap(state.config);

  // References for incremental DOM updates
  let heroSeedMetric!: HTMLElement;
  let heroFilterMetric!: HTMLElement;
  let heroRenderMetric!: HTMLElement;
  let heroMatchedMetric!: HTMLElement;

  let alertBanner!: HTMLElement;
  let successBanner!: HTMLElement;
  let searchInput!: HTMLInputElement;
  let zoneSelect!: HTMLSelectElement;
  let sortSelect!: HTMLSelectElement;
  let dirButton!: HTMLButtonElement;
  let pageSizeSelect!: HTMLSelectElement;
  let seedInput!: HTMLInputElement;
  let countInput!: HTMLInputElement;
  let statusButtonGroup!: HTMLElement;

  let kpiTotalMatched!: HTMLElement;
  let kpiAvgEta!: HTMLElement;
  let kpiAvgTicket!: HTMLElement;
  let kpiOnTime!: HTMLElement;
  let statusBarSvg!: SVGSVGElement;
  let statusLegend!: HTMLElement;

  let tableEl!: HTMLTableElement;
  let tableHeadRow!: HTMLTableRowElement;
  let tableBody!: HTMLTableSectionElement;
  let emptyStateBox!: HTMLElement;
  let tableScrollWrap!: HTMLElement;

  let viewModeGroup!: HTMLElement;
  let paginationFooterActions!: HTMLElement;
  let virtualFooterActions!: HTMLElement;
  let rowJumpInput!: HTMLInputElement;
  let rowTotalLabel!: HTMLElement;

  let telemetrySummaryStrip!: HTMLElement;
  let telemetryTabGroup!: HTMLElement;
  let telemetryTableHead!: HTMLTableRowElement;
  let telemetryTableBody!: HTMLTableSectionElement;
  let telemetryTimingLabel!: HTMLElement;

  let rangeSummary!: HTMLElement;
  let timingSummary!: HTMLElement;
  let pageJumpInput!: HTMLInputElement;
  let pageTotalLabel!: HTMLElement;
  let btnFirst!: HTMLButtonElement;
  let btnPrev!: HTMLButtonElement;
  let btnNext!: HTMLButtonElement;
  let btnLast!: HTMLButtonElement;

  let benchmarkTableBody!: HTMLTableSectionElement;
  let benchmarkMeta!: HTMLElement;
  let configSnapshotList!: HTMLDListElement;
  let detailDialog!: HTMLDialogElement;
  let detailContent!: HTMLElement;
  let addOrderDetails!: HTMLDetailsElement;
  let addOrderForm!: HTMLFormElement;
  let addOrderErrors!: HTMLElement;
  let addZoneSelect!: HTMLSelectElement;
  let addStatusSelect!: HTMLSelectElement;

  function setAlerts(issues: readonly ValidationIssue[] | readonly string[]): void {
    state.alertMessages = issues.map((item) => (typeof item === 'string' ? item : item.message));
    renderBanners();
  }

  function setSuccess(message: string | null): void {
    state.successMessage = message;
    renderBanners();
  }

  function renderBanners(): void {
    clearChildren(alertBanner);
    if (state.alertMessages.length === 0) {
      alertBanner.hidden = true;
    } else {
      alertBanner.hidden = false;
      const list = el('ul', {
        className: 'banner-list',
        children: state.alertMessages.map((msg) => el('li', {text: msg})),
      });
      const dismissBtn = el('button', {
        className: 'text-action-btn',
        text: 'Dismiss',
        attrs: {type: 'button'},
      });
      dismissBtn.addEventListener('click', () => {
        state.alertMessages = [];
        renderBanners();
      });
      alertBanner.append(list, dismissBtn);
    }

    clearChildren(successBanner);
    if (!state.successMessage) {
      successBanner.hidden = true;
    } else {
      successBanner.hidden = false;
      const dismiss = el('button', {
        className: 'text-action-btn',
        text: 'Dismiss',
        attrs: {type: 'button'},
      });
      dismiss.addEventListener('click', () => {
        state.successMessage = null;
        renderBanners();
      });
      successBanner.append(el('span', {text: state.successMessage}), dismiss);
    }
  }

  function updateStatusButtons(): void {
    const buttons = statusButtonGroup.querySelectorAll<HTMLButtonElement>('button[data-status]');
    buttons.forEach((btn) => {
      const val = btn.dataset.status ?? 'all';
      const active = state.criteria.status === val;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('seg-btn-active', active);
    });
  }

  function renderStatusDistribution(result: QueryResult): void {
    clearChildren(statusBarSvg);
    clearChildren(statusLegend);

    const total = result.totalMatched;
    const width = 600;
    const height = 10;
    if (total === 0) {
      statusBarSvg.appendChild(
        svgEl('rect', {x: 0, y: 0, width, height, rx: 3, fill: '#e5e7eb'}),
      );
      statusLegend.appendChild(el('span', {className: 'muted-meta', text: 'No matching deliveries to display.'}));
      return;
    }

    let cursorX = 0;
    const counts = result.metrics.statusCounts;
    for (const def of state.config.statuses) {
      const count = counts[def.key] ?? 0;
      const segW = (count / total) * width;
      if (segW > 0) {
        statusBarSvg.appendChild(
          svgEl('rect', {
            x: cursorX.toFixed(2),
            y: 0,
            width: Math.max(segW, 1.5).toFixed(2),
            height,
            fill: def.color,
          }, [
            svgEl('title', {}, []),
          ]),
        );
        const lastRect = statusBarSvg.lastElementChild;
        if (lastRect?.firstElementChild) {
          lastRect.firstElementChild.textContent = `${def.label}: ${count.toLocaleString()} (${((count / total) * 100).toFixed(1)}%)`;
        }
        cursorX += segW;
      }

      const pct = ((count / total) * 100).toFixed(1);
      const legendItem = el('button', {
        className: 'dist-legend-item',
        attrs: {
          type: 'button',
          'data-legend-status': def.key,
          title: `Filter by ${def.label}`,
        },
        children: [
          el('span', {
            className: `dist-label status-${def.key}`,
            text: def.label,
          }),
          el('span', {className: 'dist-sep', text: '·', attrs: {'aria-hidden': 'true'}}),
          el('span', {className: 'mono-num dist-val', text: `${count.toLocaleString()} (${pct}%)`}),
        ],
      });
      legendItem.addEventListener('click', () => {
        state.criteria = {
          ...state.criteria,
          status: state.criteria.status === def.key ? 'all' : def.key,
          page: 1,
        };
        runQueryAndRender();
      });
      statusLegend.appendChild(legendItem);
    }
  }

  function openRecordDetail(record: DeliveryRecord): void {
    clearChildren(detailContent);
    const statusDef = statusMap.get(record.status);
    const statusLabel = statusDef?.label ?? record.status;

    const header = el('div', {
      className: 'dialog-header',
      children: [
        el('div', {
          children: [
            el('p', {className: 'muted-meta mono-num', text: record.id}),
            el('h3', {className: 'dialog-title', id: 'detail-dialog-title', text: record.restaurantName}),
          ],
        }),
        (() => {
          const closeBtn = el('button', {
            className: 'btn-secondary btn-compact',
            text: 'Close',
            attrs: {type: 'button', 'aria-label': 'Close delivery details'},
          });
          closeBtn.addEventListener('click', () => detailDialog.close());
          return closeBtn;
        })(),
      ],
    });

    const statusLine = el('p', {
      className: 'detail-status-line',
      children: [
        el('span', {
          className: `status-text status-${record.status}`,
          text: statusLabel,
        }),
        el('span', {className: 'meta-sep', text: '·', attrs: {'aria-hidden': 'true'}}),
        el('span', {text: record.zone}),
        el('span', {className: 'meta-sep', text: '·', attrs: {'aria-hidden': 'true'}}),
        el('span', {className: 'mono-num', text: formatClockTime(record.placedAtMs)}),
      ],
    });

    const grid = el('dl', {
      className: 'detail-grid',
      children: [
        buildDetailPair('Customer', record.customerName),
        buildDetailPair('Courier', record.courierName),
        buildDetailPair('Items', record.itemsSummary),
        buildDetailPair('Zone', record.zone),
        buildDetailPair('Quoted ETA', `${record.etaMinutes} min`, true),
        buildDetailPair(
          'Actual Duration',
          record.actualMinutes !== null ? `${record.actualMinutes} min` : 'Pending completion',
          record.actualMinutes !== null,
        ),
        buildDetailPair('Distance', `${record.distanceKm.toFixed(1)} ${state.config.dataset.distanceUnit}`, true),
        buildDetailPair('Order Total', formatCurrency(record.amount, state.config.dataset.currencySymbol), true),
      ],
    });

    const slaTarget = state.config.dataset.slaOnTimeMinutes;
    const slaSummary =
      record.status === DeliveryStatus.Cancelled
        ? 'Order cancelled before dispatch completion.'
        : record.actualMinutes !== null
          ? record.actualMinutes <= slaTarget
            ? `Completed within ${slaTarget}-minute SLA target.`
            : `Exceeded ${slaTarget}-minute SLA target by ${record.actualMinutes - slaTarget} minutes.`
          : record.etaMinutes <= slaTarget
            ? `Projected within ${slaTarget}-minute SLA target.`
            : `Projected ${record.etaMinutes - slaTarget} minutes above ${slaTarget}-minute SLA target.`;

    const timeline = el('div', {
      className: 'detail-sla-note',
      children: [
        el('p', {className: 'detail-sla-heading', text: 'SLA Assessment'}),
        el('p', {className: 'detail-sla-body', text: slaSummary}),
      ],
    });

    detailContent.append(header, statusLine, grid, timeline);
    if (typeof detailDialog.showModal === 'function') {
      detailDialog.showModal();
    } else {
      detailDialog.setAttribute('open', '');
    }
  }

  function buildDetailPair(label: string, value: string, mono = false): HTMLElement {
    return el('div', {
      className: 'detail-pair',
      children: [
        el('dt', {className: 'detail-term', text: label}),
        el('dd', {className: mono ? 'detail-val mono-num' : 'detail-val', text: value}),
      ],
    });
  }

  function renderTableHeader(): void {
    clearChildren(tableHeadRow);
    const cols: Array<{label: string; sortKey?: SortField; align?: 'right'}> = [
      {label: 'Order ID', sortKey: SortField.OrderId},
      {label: 'Restaurant & Items'},
      {label: 'Customer & Zone'},
      {label: 'Courier'},
      {label: 'Status'},
      {label: 'Placed', sortKey: SortField.PlacedAt},
      {label: 'ETA', sortKey: SortField.EtaMinutes, align: 'right'},
      {label: 'Distance', sortKey: SortField.DistanceKm, align: 'right'},
      {label: 'Total', sortKey: SortField.Amount, align: 'right'},
      {label: 'Details', align: 'right'},
    ];

    for (const col of cols) {
      const th = el('th', {
        className: col.align === 'right' ? 'th-cell text-right' : 'th-cell',
        attrs: {scope: 'col'},
      });

      if (col.sortKey) {
        const isActive = state.criteria.sortField === col.sortKey;
        const ariaSort = isActive
          ? state.criteria.sortDirection === SortDirection.Asc
            ? 'ascending'
            : 'descending'
          : 'none';
        th.setAttribute('aria-sort', ariaSort);
        const arrow = isActive ? (state.criteria.sortDirection === SortDirection.Asc ? ' ↑' : ' ↓') : '';
        const sortBtn = el('button', {
          className: col.align === 'right' ? 'th-sort-btn th-sort-right' : 'th-sort-btn',
          text: `${col.label}${arrow}`,
          attrs: {type: 'button'},
        });
        sortBtn.addEventListener('click', () => {
          const nextDir =
            isActive && state.criteria.sortDirection === SortDirection.Desc
              ? SortDirection.Asc
              : SortDirection.Desc;
          state.criteria = {
            ...state.criteria,
            sortField: col.sortKey!,
            sortDirection: nextDir,
            page: 1,
          };
          sortSelect.value = col.sortKey!;
          dirButton.textContent = nextDir === SortDirection.Asc ? 'Ascending' : 'Descending';
          runQueryAndRender();
        });
        th.appendChild(sortBtn);
      } else {
        th.textContent = col.label;
      }

      tableHeadRow.appendChild(th);
    }
  }

  function buildSpacerRow(heightPx: number): HTMLTableRowElement {
    const td = el('td', {
      className: 'virtual-spacer-cell',
      attrs: {colspan: 10, 'aria-hidden': 'true'},
    });
    td.style.height = `${Math.max(0, Math.round(heightPx))}px`;
    return el('tr', {
      className: 'virtual-spacer-row',
      attrs: {'aria-hidden': 'true'},
      children: [td],
    });
  }

  function buildDataRow(rec: DeliveryRecord, rowIndexOneBased: number, fixedHeightPx?: number): HTMLTableRowElement {
    const def = statusMap.get(rec.status);
    const statusLabel = def?.label ?? rec.status;
    const etaLabel =
      rec.actualMinutes !== null ? `${rec.actualMinutes}m (${rec.etaMinutes}m est)` : `${rec.etaMinutes} min`;

    const inspectBtn = el('button', {
      className: 'row-inspect-btn',
      text: 'Inspect',
      attrs: {
        type: 'button',
        'aria-label': `Inspect order ${rec.id} for ${rec.customerName}`,
      },
    });
    inspectBtn.addEventListener('click', () => openRecordDetail(rec));

    const tr = el('tr', {
      className: fixedHeightPx ? 'data-row data-row-virtual' : 'data-row',
      attrs: {'aria-rowindex': rowIndexOneBased},
      children: [
        el('td', {className: 'td-cell mono-num td-id', text: rec.id}),
        el('td', {
          className: 'td-cell td-primary',
          children: [
            el('div', {className: 'cell-main', text: rec.restaurantName}),
            el('div', {className: 'cell-sub', text: rec.itemsSummary}),
          ],
        }),
        el('td', {
          className: 'td-cell',
          children: [
            el('div', {className: 'cell-main', text: rec.customerName}),
            el('div', {className: 'cell-sub', text: rec.zone}),
          ],
        }),
        el('td', {className: 'td-cell', text: rec.courierName}),
        el('td', {
          className: 'td-cell',
          children: [
            el('span', {
              className: `status-text status-${rec.status}`,
              text: statusLabel,
            }),
          ],
        }),
        el('td', {
          className: 'td-cell mono-num cell-nowrap',
          text: formatRelativeTime(rec.placedAtMs, state.referenceNowMs),
          attrs: {title: formatClockTime(rec.placedAtMs)},
        }),
        el('td', {className: 'td-cell mono-num text-right cell-nowrap', text: etaLabel}),
        el('td', {
          className: 'td-cell mono-num text-right cell-nowrap',
          text: `${rec.distanceKm.toFixed(1)} ${state.config.dataset.distanceUnit}`,
        }),
        el('td', {
          className: 'td-cell mono-num text-right cell-nowrap td-amount',
          text: formatCurrency(rec.amount, state.config.dataset.currencySymbol),
        }),
        el('td', {
          className: 'td-cell text-right',
          children: [inspectBtn],
        }),
      ],
    });
    if (fixedHeightPx !== undefined) {
      tr.style.height = `${fixedHeightPx}px`;
    }
    return tr;
  }

  function renderTableRows(result: QueryResult, updateHeader = true): number {
    const renderStart = performance.now();
    if (updateHeader) {
      renderTableHeader();
    }

    const fragment = document.createDocumentFragment();
    const isVirtualized = state.viewMode === TableViewMode.Virtualized;

    tableScrollWrap.classList.toggle('table-scroll-virtual', isVirtualized);
    if (isVirtualized) {
      tableScrollWrap.style.maxHeight = `${state.config.virtualization.viewportHeightPx}px`;
      tableScrollWrap.setAttribute('role', 'region');
      tableScrollWrap.setAttribute('aria-label', 'Virtualized delivery records table');
      tableScrollWrap.setAttribute('tabindex', '0');
    } else {
      tableScrollWrap.style.maxHeight = '';
      tableScrollWrap.removeAttribute('role');
      tableScrollWrap.removeAttribute('tabindex');
      tableScrollWrap.setAttribute('aria-label', 'Paginated delivery records table');
    }

    tableEl.setAttribute('aria-rowcount', String(result.totalMatched + 1));

    if (isVirtualized) {
      const winStart = performance.now();
      const viewportH =
        tableScrollWrap.clientHeight > 0
          ? tableScrollWrap.clientHeight
          : state.config.virtualization.viewportHeightPx;
      const win = computeVirtualWindow(
        {
          totalRows: result.totalMatched,
          scrollTopPx: state.virtualScrollTopPx,
          viewportHeightPx: viewportH,
          rowHeightPx: state.config.virtualization.rowHeightPx,
          overscanRows: state.config.virtualization.overscanRows,
        },
        state.config,
      );
      state.lastWindowMs = performance.now() - winStart;
      state.lastMountedRows = win.visibleCount;

      if (win.topSpacerPx > 0) {
        fragment.appendChild(buildSpacerRow(win.topSpacerPx));
      }
      for (let i = win.startIndex; i < win.endIndex; i++) {
        fragment.appendChild(buildDataRow(result.records[i], i + 2, win.rowHeightPx));
      }
      if (win.bottomSpacerPx > 0) {
        fragment.appendChild(buildSpacerRow(win.bottomSpacerPx));
      }

      tableBody.replaceChildren(fragment);

      const hasRows = result.totalMatched > 0;
      tableScrollWrap.hidden = !hasRows;
      emptyStateBox.hidden = hasRows;

      const renderMs = performance.now() - renderStart;
      if (result.totalMatched === 0) {
        rangeSummary.textContent = '0 matching records';
      } else {
        rangeSummary.textContent = `Window rows ${(win.startIndex + 1).toLocaleString()}–${win.endIndex.toLocaleString()} of ${result.totalMatched.toLocaleString()} (${win.visibleCount} mounted DOM rows)`;
      }
      const engineLabel = state.activeEngine === 'worker' ? 'Web Worker' : 'Main-thread fallback';
      timingSummary.textContent = `${engineLabel} · Round-trip ${formatMs(state.lastRoundTripMs)} (compute ${formatMs(state.lastComputeMs)}) · Window ${formatMs(state.lastWindowMs)} · Rendered ${formatMs(renderMs)}`;
      rowTotalLabel.textContent = `of ${result.totalMatched.toLocaleString()}`;
      return renderMs;
    }

    // Paginated mode
    state.lastWindowMs = 0;
    state.lastMountedRows = result.pageRecords.length;
    for (let i = 0; i < result.pageRecords.length; i++) {
      fragment.appendChild(buildDataRow(result.pageRecords[i], result.startIndex + i + 2));
    }

    tableBody.replaceChildren(fragment);

    const hasRows = result.pageRecords.length > 0;
    tableScrollWrap.hidden = !hasRows;
    emptyStateBox.hidden = hasRows;

    const renderMs = performance.now() - renderStart;
    if (result.totalMatched === 0) {
      rangeSummary.textContent = '0 matching records';
    } else {
      rangeSummary.textContent = `Showing ${(result.startIndex + 1).toLocaleString()}–${result.endIndex.toLocaleString()} of ${result.totalMatched.toLocaleString()} records`;
    }
    const engineLabel = state.activeEngine === 'worker' ? 'Web Worker' : 'Main-thread fallback';
    timingSummary.textContent = `${engineLabel} · Round-trip ${formatMs(state.lastRoundTripMs)} (compute ${formatMs(state.lastComputeMs)}) · Rendered ${formatMs(renderMs)}`;
    pageJumpInput.value = String(result.currentPage);
    pageTotalLabel.textContent = `of ${result.totalPages.toLocaleString()}`;
    btnFirst.disabled = result.currentPage <= 1;
    btnPrev.disabled = result.currentPage <= 1;
    btnNext.disabled = result.currentPage >= result.totalPages;
    btnLast.disabled = result.currentPage >= result.totalPages;
    return renderMs;
  }

  function updateViewModeButtons(): void {
    const buttons = viewModeGroup.querySelectorAll<HTMLButtonElement>('button[data-view-mode]');
    buttons.forEach((btn) => {
      const active = btn.dataset.viewMode === state.viewMode;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('seg-btn-active', active);
    });
    const isVirt = state.viewMode === TableViewMode.Virtualized;
    paginationFooterActions.hidden = isVirt;
    virtualFooterActions.hidden = !isVirt;
    pageSizeSelect.hidden = isVirt;
  }

  function renderTelemetryBarSvg(total: number, delayed: number, maxTotal: number): SVGSVGElement {
    const safeMax = Math.max(1, maxTotal);
    const totalW = Math.min(100, (total / safeMax) * 100);
    const delayedW = total > 0 ? Math.min(totalW, (delayed / safeMax) * 100) : 0;
    const svg = svgEl('svg', {
      viewBox: '0 0 100 8',
      preserveAspectRatio: 'none',
      class: 'telemetry-bar-svg',
      'aria-hidden': 'true',
    }, [
      svgEl('rect', {x: 0, y: 0, width: 100, height: 8, rx: 2, fill: '#e5e7eb'}),
      svgEl('rect', {x: 0, y: 0, width: totalW.toFixed(2), height: 8, rx: 2, fill: '#1d4ed8'}),
      svgEl('rect', {x: 0, y: 0, width: delayedW.toFixed(2), height: 8, rx: 2, fill: '#b91c1c'}),
    ]);
    return svg;
  }

  function renderTelemetryPanel(telemetry: RiderZoneTelemetry): void {
    clearChildren(telemetrySummaryStrip);
    clearChildren(telemetryTableHead);
    clearChildren(telemetryTableBody);

    const tabBtns = telemetryTabGroup.querySelectorAll<HTMLButtonElement>('button[data-telemetry-tab]');
    tabBtns.forEach((btn) => {
      const active = btn.dataset.telemetryTab === state.telemetryTab;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('seg-btn-active', active);
    });

    telemetryTimingLabel.textContent = `Aggregated ${telemetry.totalOrders.toLocaleString()} orders in ${formatMs(telemetry.telemetryTimeMs)}`;

    telemetrySummaryStrip.append(
      el('div', {
        className: 'telemetry-summary-item',
        children: [
          el('span', {className: 'telemetry-summary-label', text: 'Busiest zone'}),
          el('span', {className: 'telemetry-summary-val', text: telemetry.busiestZone ?? '—'}),
        ],
      }),
      el('div', {
        className: 'telemetry-summary-item',
        children: [
          el('span', {className: 'telemetry-summary-label', text: 'Highest delay share'}),
          el('span', {className: 'telemetry-summary-val', text: telemetry.highestRiskZone ?? '—'}),
        ],
      }),
      el('div', {
        className: 'telemetry-summary-item',
        children: [
          el('span', {className: 'telemetry-summary-label', text: 'Most active rider'}),
          el('span', {className: 'telemetry-summary-val', text: telemetry.busiestRider ?? '—'}),
        ],
      }),
    );

    if (state.telemetryTab === 'zones') {
      const headers = ['Zone', 'Volume & Delay Share', 'Orders', 'Active', 'Delayed', 'SLA %', 'Avg ETA', 'Revenue'];
      headers.forEach((label, idx) => {
        telemetryTableHead.appendChild(
          el('th', {
            className: idx >= 2 ? 'th-cell text-right' : 'th-cell',
            text: label,
            attrs: {scope: 'col'},
          }),
        );
      });

      const visibleZones = telemetry.zones.slice(0, state.config.telemetry.maxVisibleZones);
      if (visibleZones.length === 0) {
        telemetryTableBody.appendChild(
          el('tr', {
            children: [
              el('td', {
                className: 'td-cell muted-meta',
                attrs: {colspan: 8},
                text: 'No zone telemetry available for the active filters.',
              }),
            ],
          }),
        );
        return;
      }

      const maxOrders = visibleZones[0].totalOrders;
      const frag = document.createDocumentFragment();
      for (const z of visibleZones) {
        const filterBtn = el('button', {
          className: 'telemetry-link-btn',
          text: z.zone,
          attrs: {
            type: 'button',
            'aria-label': `Filter table to ${z.zone}`,
          },
        });
        filterBtn.addEventListener('click', () => {
          const nextZone = state.criteria.zone === z.zone ? 'all' : z.zone;
          state.criteria = {...state.criteria, zone: nextZone, page: 1};
          zoneSelect.value = nextZone;
          state.virtualScrollTopPx = 0;
          tableScrollWrap.scrollTop = 0;
          runQueryAndRender();
        });

        frag.appendChild(
          el('tr', {
            className: state.criteria.zone === z.zone ? 'data-row telemetry-row-active' : 'data-row',
            children: [
              el('td', {
                className: 'td-cell',
                children: [
                  filterBtn,
                  el('div', {className: 'cell-sub', text: `Top rider: ${z.topCourier}`}),
                ],
              }),
              el('td', {
                className: 'td-cell telemetry-bar-cell',
                children: [
                  renderTelemetryBarSvg(z.totalOrders, z.delayedCount, maxOrders),
                  el('div', {
                    className: 'cell-sub mono-num',
                    text: `${z.delayedRatePercent.toFixed(1)}% delayed${z.lateRisk ? ' · Risk' : ''}`,
                  }),
                ],
              }),
              el('td', {className: 'td-cell mono-num text-right', text: z.totalOrders.toLocaleString()}),
              el('td', {className: 'td-cell mono-num text-right', text: z.activeLoad.toLocaleString()}),
              el('td', {
                className: z.lateRisk ? 'td-cell mono-num text-right status-delayed' : 'td-cell mono-num text-right',
                text: z.delayedCount.toLocaleString(),
              }),
              el('td', {className: 'td-cell mono-num text-right', text: `${z.onTimeRatePercent.toFixed(1)}%`}),
              el('td', {className: 'td-cell mono-num text-right', text: `${z.avgEtaMinutes.toFixed(1)}m`}),
              el('td', {
                className: 'td-cell mono-num text-right td-amount',
                text: formatCurrency(z.totalRevenue, state.config.dataset.currencySymbol),
              }),
            ],
          }),
        );
      }
      telemetryTableBody.replaceChildren(frag);
      return;
    }

    // Rider telemetry view
    const riderHeaders = ['Rider', 'Workload & Delay Share', 'Orders', 'Active', 'Delayed', 'SLA %', 'Avg ETA', 'Distance'];
    riderHeaders.forEach((label, idx) => {
      telemetryTableHead.appendChild(
        el('th', {
          className: idx >= 2 ? 'th-cell text-right' : 'th-cell',
          text: label,
          attrs: {scope: 'col'},
        }),
      );
    });

    const visibleRiders = telemetry.riders.slice(0, state.config.telemetry.maxVisibleRiders);
    if (visibleRiders.length === 0) {
      telemetryTableBody.appendChild(
        el('tr', {
          children: [
            el('td', {
              className: 'td-cell muted-meta',
              attrs: {colspan: 8},
              text: 'No rider telemetry available for the active filters.',
            }),
          ],
        }),
      );
      return;
    }

    let maxRiderOrders = 1;
    for (const r of visibleRiders) {
      if (r.totalOrders > maxRiderOrders) maxRiderOrders = r.totalOrders;
    }

    const frag = document.createDocumentFragment();
    for (const r of visibleRiders) {
      const filterRiderBtn = el('button', {
        className: 'telemetry-link-btn',
        text: r.courierName,
        attrs: {
          type: 'button',
          'aria-label': `Filter table by rider ${r.courierName}`,
        },
      });
      filterRiderBtn.addEventListener('click', () => {
        const nextQuery = state.criteria.query.toLowerCase() === r.courierName.toLowerCase() ? '' : r.courierName;
        state.criteria = {...state.criteria, query: nextQuery, page: 1};
        searchInput.value = nextQuery;
        state.virtualScrollTopPx = 0;
        tableScrollWrap.scrollTop = 0;
        runQueryAndRender();
      });

      frag.appendChild(
        el('tr', {
          className:
            state.criteria.query.toLowerCase() === r.courierName.toLowerCase()
              ? 'data-row telemetry-row-active'
              : 'data-row',
          children: [
            el('td', {
              className: 'td-cell',
              children: [
                filterRiderBtn,
                el('div', {
                  className: 'cell-sub',
                  text: `${r.primaryZone} · ${r.zoneCount} zones${r.highLoad ? ' · High load' : ''}`,
                }),
              ],
            }),
            el('td', {
              className: 'td-cell telemetry-bar-cell',
              children: [
                renderTelemetryBarSvg(r.totalOrders, r.delayedCount, maxRiderOrders),
                el('div', {
                  className: 'cell-sub mono-num',
                  text: `${r.delayedRatePercent.toFixed(1)}% delayed`,
                }),
              ],
            }),
            el('td', {className: 'td-cell mono-num text-right', text: r.totalOrders.toLocaleString()}),
            el('td', {className: 'td-cell mono-num text-right', text: r.activeLoad.toLocaleString()}),
            el('td', {
              className: r.lateRisk ? 'td-cell mono-num text-right status-delayed' : 'td-cell mono-num text-right',
              text: r.delayedCount.toLocaleString(),
            }),
            el('td', {className: 'td-cell mono-num text-right', text: `${r.onTimeRatePercent.toFixed(1)}%`}),
            el('td', {className: 'td-cell mono-num text-right', text: `${r.avgEtaMinutes.toFixed(1)}m`}),
            el('td', {
              className: 'td-cell mono-num text-right td-amount',
              text: `${r.totalDistanceKm.toFixed(0)} ${state.config.dataset.distanceUnit}`,
            }),
          ],
        }),
      );
    }
    telemetryTableBody.replaceChildren(frag);
  }

  function runQueryAndRender(extraWarnings: readonly ValidationIssue[] = [], resetScroll = true): void {
    const seq = ++state.activeQuerySeq;
    const criteriaSnapshot = {...state.criteria};

    void workerClient.query(criteriaSnapshot).then((bundle) => {
      // Discard stale out-of-order responses cleanly
      if (seq !== state.activeQuerySeq) {
        return;
      }
      const {queryResult: result, telemetry} = bundle;
      state.lastResult = result;
      state.lastTelemetry = telemetry;
      state.activeEngine = bundle.engine;
      state.workerFallbackReason = bundle.fallbackReason;
      state.lastRoundTripMs = bundle.roundTripMs;
      state.lastComputeMs = bundle.computeTimeMs;
      state.criteria = {
        ...state.criteria,
        page: result.currentPage,
      };
      if (resetScroll) {
        state.virtualScrollTopPx = 0;
        tableScrollWrap.scrollTop = 0;
      }

      updateStatusButtons();
      updateViewModeButtons();
      const renderMs = renderTableRows(result, true);
      state.renderMs = renderMs;
      renderStatusDistribution(result);
      renderTelemetryPanel(telemetry);
      renderConfigSnapshot();

      // Update hero real-time telemetry strip
      heroSeedMetric.textContent = formatMs(state.seedMs);
      heroFilterMetric.textContent = formatMs(bundle.roundTripMs);
      heroRenderMetric.textContent = formatMs(renderMs);
      heroMatchedMetric.textContent = result.totalMatched.toLocaleString('en-US');

      // Update dashboard KPI summary
      kpiTotalMatched.textContent = result.totalMatched.toLocaleString('en-US');
      kpiAvgEta.textContent = `${result.metrics.avgEtaMinutes.toFixed(1)} min`;
      kpiAvgTicket.textContent = formatCurrency(result.metrics.avgOrderAmount, state.config.dataset.currencySymbol);
      kpiOnTime.textContent = `${result.metrics.onTimeRatePercent.toFixed(1)}%`;

      const notices: string[] = [
        ...extraWarnings.map((w) => w.message),
        ...result.warnings.map((w) => w.message),
        ...telemetry.warnings.map((w) => w.message),
      ];
      if (state.offlineMode) {
        notices.unshift('Offline mode active. Serving cached configuration and running queries locally.');
      }
      if (bundle.fallbackReason && bundle.engine === 'main-thread-fallback') {
        notices.push(bundle.fallbackReason);
      }
      if (notices.length > 0) {
        setAlerts(notices);
      } else if (state.configWarning) {
        setAlerts([state.configWarning]);
      } else {
        setAlerts([]);
      }
    });
  }

  function renderBenchmarkRows(): void {
    clearChildren(benchmarkTableBody);
    if (state.benchmarkResults.length === 0) {
      benchmarkMeta.textContent = 'Click "Run Browser Benchmark" to measure seed, filter, sort, and pagination timings in this browser using performance.now().';
      const emptyRow = el('tr', {
        children: [
          el('td', {
            className: 'td-cell muted-meta',
            attrs: {colspan: 5},
            text: 'No interactive benchmark run recorded in this session yet.',
          }),
        ],
      });
      benchmarkTableBody.appendChild(emptyRow);
      return;
    }

    benchmarkMeta.textContent = `Measured across ${state.recordCount.toLocaleString()} records (seed ${state.seed}) · ${state.config.benchmarks.measuredRuns} timed runs after ${state.config.benchmarks.warmupRuns} warmup run.`;

    for (const row of state.benchmarkResults) {
      benchmarkTableBody.appendChild(
        el('tr', {
          className: 'data-row',
          children: [
            el('td', {className: 'td-cell', text: row.label}),
            el('td', {className: 'td-cell mono-num text-right', text: row.matchedCount.toLocaleString()}),
            el('td', {className: 'td-cell mono-num text-right', text: formatMs(row.minMs)}),
            el('td', {className: 'td-cell mono-num text-right td-amount', text: formatMs(row.medianMs)}),
            el('td', {className: 'td-cell mono-num text-right', text: formatMs(row.maxMs)}),
          ],
        }),
      );
    }
  }

  function renderConfigSnapshot(): void {
    clearChildren(configSnapshotList);
    const pairs: Array<[string, string]> = [
      ['Source', state.configSource === 'external-json' ? '/config/tracker-config.json' : 'Built-in safe fallback'],
      ['Schema version', state.config.schemaVersion],
      ['Config load time', formatMs(state.configLoadMs)],
      ['Default dataset', `${state.config.dataset.defaultRecordCount.toLocaleString()} records (seed ${state.config.dataset.defaultSeed})`],
      ['Default table mode', `${state.config.virtualization.defaultViewMode} (${state.config.virtualization.rowHeightPx}px rows · ${state.config.virtualization.overscanRows} overscan)`],
      ['SLA on-time target', `${state.config.dataset.slaOnTimeMinutes} minutes`],
      ['Query execution engine', state.activeEngine === 'worker' ? 'Web Worker (off-thread)' : 'Main-thread fallback'],
      ['Offline cache worker', state.swStatus],
      ['Config cache policy', state.config.offline.configCacheControl],
      ['CSV formula guard', state.config.security.sanitizeCsvFormulas ? 'Enabled' : 'Disabled'],
    ];

    for (const [term, val] of pairs) {
      configSnapshotList.appendChild(
        el('div', {
          className: 'config-pair',
          children: [
            el('dt', {className: 'config-term', text: term}),
            el('dd', {className: 'config-val mono-num', text: val}),
          ],
        }),
      );
    }
  }

  function resetAllFilters(): void {
    state.criteria = {
      ...state.criteria,
      query: '',
      status: 'all',
      zone: 'all',
      sortField: SortField.PlacedAt,
      sortDirection: SortDirection.Desc,
      page: 1,
    };
    searchInput.value = '';
    zoneSelect.value = 'all';
    sortSelect.value = SortField.PlacedAt;
    dirButton.textContent = 'Descending';
    setSuccess(null);
    runQueryAndRender();
  }

  function handleExportCsv(): void {
    if (!state.lastResult || state.lastResult.records.length === 0) {
      setAlerts(['There are no matching records to export. Adjust filters and try again.']);
      return;
    }
    const {csv, exportedCount, truncated} = buildSafeCsvExport(state.lastResult.records, state.config);
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const anchor = el('a', {
      attrs: {
        href: url,
        download: `dispatchline-orders-seed-${state.seed}.csv`,
      },
    });
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const suffix = truncated ? ` (capped at ${exportedCount.toLocaleString()} rows per config)` : '';
    setSuccess(`Exported ${exportedCount.toLocaleString()} filtered deliveries to CSV with formula sanitization enabled${suffix}.`);
  }

  async function handleReseed(): Promise<void> {
    const seedCheck = validateSeed(seedInput.value, state.config.dataset.defaultSeed);
    const countCheck = validateRecordCount(countInput.value, state.config);
    const warnings = [...seedCheck.issues, ...countCheck.issues];

    seedInput.value = String(seedCheck.value);
    countInput.value = String(countCheck.value);

    const next = generateDeliveries(state.config, seedCheck.value, countCheck.value, state.referenceNowMs);
    state.seed = next.seed;
    state.recordCount = next.count;
    state.dataset = next.records;
    state.nextNumericId = next.count + 1;
    state.seedMs = next.seedTimeMs;
    state.criteria = {...state.criteria, page: 1};

    const syncStatus = await workerClient.syncDataset(state.dataset, state.config);
    state.activeEngine = syncStatus.engine;
    state.workerFallbackReason = syncStatus.fallbackReason;

    setSuccess(`Generated ${next.count.toLocaleString()} records from seed ${next.seed} in ${formatMs(next.seedTimeMs)}.`);
    runQueryAndRender([...warnings, ...next.warnings]);
  }

  async function handleReloadConfig(): Promise<void> {
    const reloaded = await loadTrackerConfig('/config/tracker-config.json');
    state.config = reloaded.config;
    state.configSource = reloaded.source;
    state.configLoadMs = reloaded.loadTimeMs;
    state.configWarning = reloaded.warning;
    statusMap = getStatusMap(state.config);
    const syncStatus = await workerClient.syncDataset(state.dataset, state.config);
    state.activeEngine = syncStatus.engine;
    state.workerFallbackReason = syncStatus.fallbackReason;
    renderConfigSnapshot();
    populateSelectOptions();
    if (reloaded.warning) {
      setAlerts([reloaded.warning]);
      setSuccess(null);
    } else {
      setSuccess(`Reloaded /config/tracker-config.json (v${reloaded.config.schemaVersion}) in ${formatMs(reloaded.loadTimeMs)}.`);
      runQueryAndRender();
    }
  }

  function populateSelectOptions(): void {
    // Zone filter dropdown
    const prevZone = state.criteria.zone;
    clearChildren(zoneSelect);
    zoneSelect.appendChild(el('option', {text: 'All Zones', attrs: {value: 'all'}}));
    for (const zone of state.config.zones) {
      zoneSelect.appendChild(el('option', {text: zone, attrs: {value: zone}}));
    }
    zoneSelect.value = state.config.zones.includes(prevZone) ? prevZone : 'all';

    // Page size dropdown
    clearChildren(pageSizeSelect);
    for (const size of state.config.pagination.allowedPageSizes) {
      pageSizeSelect.appendChild(el('option', {text: `${size} / page`, attrs: {value: String(size)}}));
    }
    pageSizeSelect.value = String(state.criteria.pageSize);

    // Add-order form selects
    clearChildren(addZoneSelect);
    for (const zone of state.config.zones) {
      addZoneSelect.appendChild(el('option', {text: zone, attrs: {value: zone}}));
    }

    clearChildren(addStatusSelect);
    for (const def of state.config.statuses) {
      addStatusSelect.appendChild(el('option', {text: def.label, attrs: {value: def.key}}));
    }
  }

  // ── Build Semantic HTML5 Layout ──────────────────────────────────────────

  // Top Header (3-zone contract: wordmark — 4 single-line links — 1 primary action)
  const header = el('header', {
    className: 'site-header',
    children: [
      el('div', {
        className: 'container header-inner',
        children: [
          el('a', {
            className: 'brand-wordmark',
            text: state.config.appName,
            attrs: {href: '#overview'},
          }),
          el('nav', {
            className: 'primary-nav',
            attrs: {'aria-label': 'Primary navigation'},
            children: [
              el('a', {className: 'nav-link', text: 'Overview', attrs: {href: '#overview'}}),
              el('a', {className: 'nav-link', text: 'Dashboard', attrs: {href: '#dashboard'}}),
              el('a', {className: 'nav-link', text: 'Architecture', attrs: {href: '#architecture'}}),
              el('a', {className: 'nav-link', text: 'Benchmarks', attrs: {href: '#benchmarks'}}),
            ],
          }),
          el('div', {
            className: 'header-action',
            children: [
              el('a', {
                className: 'btn-primary btn-compact',
                text: 'Inspect Orders',
                attrs: {href: '#dashboard'},
              }),
            ],
          }),
        ],
      }),
    ],
  });

  // Hero Section
  heroSeedMetric = el('span', {className: 'hero-metric-val mono-num', text: formatMs(state.seedMs)});
  heroFilterMetric = el('span', {className: 'hero-metric-val mono-num', text: '0.00 ms'});
  heroRenderMetric = el('span', {className: 'hero-metric-val mono-num', text: '0.00 ms'});
  heroMatchedMetric = el('span', {
    className: 'hero-metric-val mono-num',
    text: state.recordCount.toLocaleString('en-US'),
  });

  const heroRunBenchLink = el('button', {
    className: 'hero-secondary-link',
    text: 'Run live benchmark',
    attrs: {type: 'button'},
  });
  heroRunBenchLink.addEventListener('click', () => {
    const out = runSuiteBenchmark(state.config, state.recordCount, state.seed);
    state.benchmarkResults = out.measurements;
    renderBenchmarkRows();
    document.getElementById('benchmarks')?.scrollIntoView({behavior: 'smooth'});
  });

  const heroSection = el('section', {
    id: 'overview',
    className: 'hero-section',
    attrs: {'aria-labelledby': 'hero-heading'},
    children: [
      el('div', {
        className: 'container',
        children: [
          el('div', {
            className: 'hero-split',
            children: [
              el('div', {
                className: 'hero-copy-col',
                children: [
                  el('p', {className: 'hero-kicker', text: state.config.regionLabel}),
                  el('h1', {
                    id: 'hero-heading',
                    className: 'hero-headline',
                    text: 'Track 25,000 deliveries with zero runtime libraries',
                  }),
                  el('p', {
                    className: 'hero-description',
                    text: 'A deterministic food delivery tracker built on semantic HTML5, responsive CSS Grid and Flexbox, externalized JSON configuration, and safe DOM rendering.',
                  }),
                  el('div', {
                    className: 'hero-cta-row',
                    children: [
                      el('a', {
                        className: 'btn-primary',
                        text: 'Open Order Dashboard',
                        attrs: {href: '#dashboard'},
                      }),
                      heroRunBenchLink,
                    ],
                  }),
                ],
              }),
              el('div', {
                className: 'hero-media-col',
                children: [
                  createImageWithFallback(
                    HERO_IMAGE_PATH,
                    'Food delivery courier picking up kraft-paper meal bags at a sunlit dispatch counter',
                    'Dispatch Station Overview',
                    'aspect-hero',
                  ),
                ],
              }),
            ],
          }),
          el('div', {
            className: 'hero-metrics-strip',
            attrs: {'aria-label': 'Live browser performance measurements'},
            children: [
              el('div', {
                className: 'hero-metric-cell',
                children: [
                  el('span', {className: 'hero-metric-label', text: 'Dataset generation (25k)'}),
                  heroSeedMetric,
                ],
              }),
              el('div', {
                className: 'hero-metric-cell',
                children: [
                  el('span', {className: 'hero-metric-label', text: 'Last filter and sort pass'}),
                  heroFilterMetric,
                ],
              }),
              el('div', {
                className: 'hero-metric-cell',
                children: [
                  el('span', {className: 'hero-metric-label', text: 'Last table DOM render'}),
                  heroRenderMetric,
                ],
              }),
              el('div', {
                className: 'hero-metric-cell',
                children: [
                  el('span', {className: 'hero-metric-label', text: 'Matching delivery records'}),
                  heroMatchedMetric,
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });

  // Dashboard Section
  alertBanner = el('div', {
    className: 'banner banner-error',
    attrs: {role: 'alert', 'aria-live': 'assertive'},
  });
  alertBanner.hidden = true;

  successBanner = el('div', {
    className: 'banner banner-success',
    attrs: {role: 'status', 'aria-live': 'polite'},
  });
  successBanner.hidden = true;

  searchInput = el('input', {
    id: 'tracker-search',
    className: 'control-input control-search',
    attrs: {
      type: 'search',
      placeholder: 'Search order ID, restaurant, customer, courier, or zone',
      autocomplete: 'off',
      maxlength: String(state.config.validation.maxSearchLength + 20),
    },
  });
  searchInput.addEventListener('input', () => {
    if (state.searchDebounceId !== null) {
      window.clearTimeout(state.searchDebounceId);
    }
    state.searchDebounceId = window.setTimeout(() => {
      const checked = validateSearchQuery(searchInput.value, state.config);
      state.criteria = {...state.criteria, query: checked.value, page: 1};
      if (!checked.ok) {
        searchInput.value = checked.value;
      }
      runQueryAndRender(checked.issues);
      state.searchDebounceId = null;
    }, 80);
  });

  zoneSelect = el('select', {
    id: 'tracker-zone',
    className: 'control-input',
    attrs: {'aria-label': 'Filter by delivery zone'},
  });
  zoneSelect.addEventListener('change', () => {
    state.criteria = {...state.criteria, zone: zoneSelect.value, page: 1};
    runQueryAndRender();
  });

  sortSelect = el('select', {
    id: 'tracker-sort',
    className: 'control-input',
    attrs: {'aria-label': 'Sort deliveries by'},
    children: [
      el('option', {text: 'Sort: Placed time', attrs: {value: SortField.PlacedAt}}),
      el('option', {text: 'Sort: ETA minutes', attrs: {value: SortField.EtaMinutes}}),
      el('option', {text: 'Sort: Order total', attrs: {value: SortField.Amount}}),
      el('option', {text: 'Sort: Distance', attrs: {value: SortField.DistanceKm}}),
      el('option', {text: 'Sort: Order ID', attrs: {value: SortField.OrderId}}),
    ],
  });
  sortSelect.addEventListener('change', () => {
    state.criteria = {...state.criteria, sortField: sortSelect.value as SortField, page: 1};
    runQueryAndRender();
  });

  dirButton = el('button', {
    className: 'btn-secondary btn-compact',
    text: 'Descending',
    attrs: {type: 'button', 'aria-label': 'Toggle sort direction'},
  });
  dirButton.addEventListener('click', () => {
    const nextDir =
      state.criteria.sortDirection === SortDirection.Desc ? SortDirection.Asc : SortDirection.Desc;
    state.criteria = {...state.criteria, sortDirection: nextDir, page: 1};
    dirButton.textContent = nextDir === SortDirection.Asc ? 'Ascending' : 'Descending';
    runQueryAndRender();
  });

  pageSizeSelect = el('select', {
    id: 'tracker-page-size',
    className: 'control-input',
    attrs: {'aria-label': 'Rows per page'},
  });
  pageSizeSelect.addEventListener('change', () => {
    state.criteria = {...state.criteria, pageSize: Number(pageSizeSelect.value), page: 1};
    runQueryAndRender();
  });

  statusButtonGroup = el('div', {
    className: 'segmented-group',
    attrs: {role: 'group', 'aria-label': 'Filter by delivery status'},
    children: [
      el('button', {
        className: 'seg-btn seg-btn-active',
        text: 'All',
        attrs: {type: 'button', 'data-status': 'all', 'aria-pressed': 'true'},
      }),
      ...state.config.statuses.map((def) =>
        el('button', {
          className: 'seg-btn',
          text: def.label,
          attrs: {type: 'button', 'data-status': def.key, 'aria-pressed': 'false'},
        }),
      ),
    ],
  });
  statusButtonGroup.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-status]');
    if (!target) return;
    const status = (target.dataset.status ?? 'all') as DeliveryStatus | 'all';
    state.criteria = {...state.criteria, status, page: 1};
    runQueryAndRender();
  });

  seedInput = el('input', {
    id: 'tracker-seed',
    className: 'control-input control-num mono-num',
    attrs: {type: 'text', inputmode: 'numeric', value: String(state.seed), 'aria-label': 'Dataset seed'},
  });
  countInput = el('input', {
    id: 'tracker-count',
    className: 'control-input control-num mono-num',
    attrs: {type: 'text', inputmode: 'numeric', value: String(state.recordCount), 'aria-label': 'Record count'},
  });

  const reseedBtn = el('button', {
    className: 'btn-secondary btn-compact',
    text: 'Regenerate',
    attrs: {type: 'button'},
  });
  reseedBtn.addEventListener('click', handleReseed);

  const exportBtn = el('button', {
    className: 'btn-secondary btn-compact',
    text: 'Export CSV',
    attrs: {type: 'button'},
  });
  exportBtn.addEventListener('click', handleExportCsv);

  const resetBtn = el('button', {
    className: 'btn-ghost btn-compact',
    text: 'Reset',
    attrs: {type: 'button'},
  });
  resetBtn.addEventListener('click', resetAllFilters);

  // Add New Order collapsible panel
  addOrderErrors = el('div', {className: 'form-errors', attrs: {role: 'alert'}});
  addOrderErrors.hidden = true;
  addZoneSelect = el('select', {id: 'new-order-zone', className: 'control-input', attrs: {name: 'zone'}});
  addStatusSelect = el('select', {id: 'new-order-status', className: 'control-input', attrs: {name: 'status'}});

  addOrderForm = el('form', {
    className: 'add-order-form',
    attrs: {novalidate: true},
    children: [
      el('div', {
        className: 'add-order-grid',
        children: [
          buildFormField('Customer name', 'new-order-customer', 'customerName', 'text', 'e.g. Jordan Lee'),
          buildFormField('Restaurant', 'new-order-restaurant', 'restaurantName', 'text', 'e.g. Bistro Marais'),
          buildFormField('Items summary', 'new-order-items', 'itemsSummary', 'text', 'e.g. Roast Lamb Flatbread'),
          buildFormField('Courier', 'new-order-courier', 'courierName', 'text', 'e.g. Elena Novak'),
          el('div', {
            className: 'field-group',
            children: [
              el('label', {className: 'field-label', text: 'Zone', attrs: {for: 'new-order-zone'}}),
              addZoneSelect,
            ],
          }),
          el('div', {
            className: 'field-group',
            children: [
              el('label', {className: 'field-label', text: 'Status', attrs: {for: 'new-order-status'}}),
              addStatusSelect,
            ],
          }),
          buildFormField('ETA (minutes)', 'new-order-eta', 'etaMinutes', 'number', '28', '1'),
          buildFormField('Distance (km)', 'new-order-distance', 'distanceKm', 'number', '3.4', '0.1'),
          buildFormField('Order total ($)', 'new-order-amount', 'amount', 'number', '32.50', '0.01'),
        ],
      }),
      addOrderErrors,
      el('div', {
        className: 'add-order-actions',
        children: [
          el('button', {className: 'btn-primary btn-compact', text: 'Add Delivery', attrs: {type: 'submit'}}),
          (() => {
            const cancelBtn = el('button', {
              className: 'btn-ghost btn-compact',
              text: 'Cancel',
              attrs: {type: 'button'},
            });
            cancelBtn.addEventListener('click', () => {
              addOrderDetails.open = false;
              clearChildren(addOrderErrors);
              addOrderErrors.hidden = true;
            });
            return cancelBtn;
          })(),
        ],
      }),
    ],
  });

  addOrderForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const formData = new FormData(addOrderForm);
    const checked = validateNewOrderInput(
      {
        customerName: formData.get('customerName'),
        restaurantName: formData.get('restaurantName'),
        itemsSummary: formData.get('itemsSummary'),
        courierName: formData.get('courierName'),
        zone: formData.get('zone'),
        status: formData.get('status'),
        etaMinutes: formData.get('etaMinutes'),
        distanceKm: formData.get('distanceKm'),
        amount: formData.get('amount'),
      },
      state.config,
    );

    if (!checked.ok) {
      clearChildren(addOrderErrors);
      addOrderErrors.hidden = false;
      addOrderErrors.appendChild(
        el('ul', {
          className: 'banner-list',
          children: checked.issues.map((issue) => el('li', {text: issue.message})),
        }),
      );
      return;
    }

    const v = checked.value;
    const numericId = state.nextNumericId++;
    const id = formatOrderId(numericId);
    const now = Date.now();
    state.referenceNowMs = Math.max(state.referenceNowMs, now);
    const record: DeliveryRecord = {
      id,
      numericId,
      customerName: v.customerName,
      restaurantName: v.restaurantName,
      itemsSummary: v.itemsSummary,
      courierName: v.courierName,
      zone: v.zone,
      status: v.status,
      placedAtMs: now,
      etaMinutes: v.etaMinutes,
      actualMinutes: v.status === DeliveryStatus.Delivered ? v.etaMinutes : null,
      distanceKm: v.distanceKm,
      amount: v.amount,
      searchIndex: buildSearchIndex(
        id,
        v.customerName,
        v.restaurantName,
        v.itemsSummary,
        v.courierName,
        v.zone,
        v.status,
      ),
    };
    state.dataset.unshift(record);
    state.recordCount = state.dataset.length;
    countInput.value = String(state.recordCount);
    void workerClient.prependRecord(record);
    addOrderForm.reset();
    clearChildren(addOrderErrors);
    addOrderErrors.hidden = true;
    addOrderDetails.open = false;
    state.criteria = {...state.criteria, page: 1};
    setSuccess(`Added order ${id} safely. Synced to ${state.activeEngine === 'worker' ? 'Web Worker' : 'local fallback'}.`);
    runQueryAndRender();
  });

  addOrderDetails = el('details', {
    className: 'add-order-panel',
    children: [
      el('summary', {className: 'add-order-summary', text: 'Log New Delivery'}),
      addOrderForm,
    ],
  });

  // KPI + Distribution strip
  kpiTotalMatched = el('span', {className: 'kpi-val mono-num', text: '0'});
  kpiAvgEta = el('span', {className: 'kpi-val mono-num', text: '0.0 min'});
  kpiAvgTicket = el('span', {className: 'kpi-val mono-num', text: '$0.00'});
  kpiOnTime = el('span', {className: 'kpi-val mono-num', text: '0.0%'});
  statusBarSvg = svgEl('svg', {
    viewBox: '0 0 600 10',
    preserveAspectRatio: 'none',
    class: 'dist-svg',
    role: 'img',
    'aria-label': 'Delivery status distribution bar',
  });
  statusLegend = el('div', {className: 'dist-legend'});

  // Table
  tableHeadRow = el('tr');
  tableBody = el('tbody');
  tableEl = el('table', {
    className: 'delivery-table',
    attrs: {'aria-label': 'Filtered food delivery records'},
    children: [
      el('thead', {children: [tableHeadRow]}),
      tableBody,
    ],
  });
  tableScrollWrap = el('div', {className: 'table-scroll', children: [tableEl]});
  tableScrollWrap.addEventListener(
    'scroll',
    () => {
      if (state.viewMode !== TableViewMode.Virtualized || !state.lastResult) {
        return;
      }
      state.virtualScrollTopPx = tableScrollWrap.scrollTop;
      if (state.virtualRafId !== null) {
        return;
      }
      state.virtualRafId = window.requestAnimationFrame(() => {
        state.virtualRafId = null;
        if (state.lastResult && state.viewMode === TableViewMode.Virtualized) {
          const ms = renderTableRows(state.lastResult, false);
          state.renderMs = ms;
          heroRenderMetric.textContent = formatMs(ms);
        }
      });
    },
    {passive: true},
  );

  const emptyResetBtn = el('button', {
    className: 'btn-primary btn-compact',
    text: 'Reset Filters',
    attrs: {type: 'button'},
  });
  emptyResetBtn.addEventListener('click', resetAllFilters);
  emptyStateBox = el('div', {
    className: 'empty-state',
    children: [
      el('h3', {className: 'empty-title', text: 'No deliveries match the active filters'}),
      el('p', {
        className: 'empty-copy',
        text: 'Try clearing the search query, switching zones, or resetting status filters to view all records.',
      }),
      emptyResetBtn,
    ],
  });
  emptyStateBox.hidden = true;

  // Pagination controls
  rangeSummary = el('p', {className: 'pagination-summary mono-num', text: ''});
  timingSummary = el('p', {className: 'pagination-timings mono-num', text: ''});
  pageJumpInput = el('input', {
    id: 'page-jump-input',
    className: 'control-input page-jump-input mono-num',
    attrs: {type: 'text', inputmode: 'numeric', 'aria-label': 'Jump to page number'},
  });
  pageJumpInput.addEventListener('change', () => {
    const totalPages = state.lastResult?.totalPages ?? 1;
    const checked = validatePageNumber(pageJumpInput.value, totalPages);
    state.criteria = {...state.criteria, page: checked.value};
    runQueryAndRender(checked.issues);
  });
  pageTotalLabel = el('span', {className: 'muted-meta mono-num', text: 'of 1'});

  btnFirst = el('button', {className: 'btn-secondary btn-compact', text: 'First', attrs: {type: 'button'}});
  btnPrev = el('button', {className: 'btn-secondary btn-compact', text: 'Previous', attrs: {type: 'button'}});
  btnNext = el('button', {className: 'btn-secondary btn-compact', text: 'Next', attrs: {type: 'button'}});
  btnLast = el('button', {className: 'btn-secondary btn-compact', text: 'Last', attrs: {type: 'button'}});

  btnFirst.addEventListener('click', () => {
    state.criteria = {...state.criteria, page: 1};
    runQueryAndRender();
  });
  btnPrev.addEventListener('click', () => {
    state.criteria = {...state.criteria, page: Math.max(1, state.criteria.page - 1)};
    runQueryAndRender();
  });
  btnNext.addEventListener('click', () => {
    const max = state.lastResult?.totalPages ?? 1;
    state.criteria = {...state.criteria, page: Math.min(max, state.criteria.page + 1)};
    runQueryAndRender();
  });
  btnLast.addEventListener('click', () => {
    const max = state.lastResult?.totalPages ?? 1;
    state.criteria = {...state.criteria, page: max};
    runQueryAndRender();
  });

  viewModeGroup = el('div', {
    className: 'segmented-group',
    attrs: {role: 'group', 'aria-label': 'Table rendering mode'},
    children: [
      el('button', {
        className: 'seg-btn',
        text: 'Virtualized (25k)',
        attrs: {type: 'button', 'data-view-mode': TableViewMode.Virtualized, 'aria-pressed': 'true'},
      }),
      el('button', {
        className: 'seg-btn',
        text: 'Paginated',
        attrs: {type: 'button', 'data-view-mode': TableViewMode.Paginated, 'aria-pressed': 'false'},
      }),
    ],
  });
  viewModeGroup.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-view-mode]');
    if (!target) return;
    const modeCheck = validateViewMode(target.dataset.viewMode, state.config.virtualization.defaultViewMode);
    if (modeCheck.value === state.viewMode) return;
    state.viewMode = modeCheck.value;
    state.virtualScrollTopPx = 0;
    tableScrollWrap.scrollTop = 0;
    updateViewModeButtons();
    if (state.lastResult) {
      const renderMs = renderTableRows(state.lastResult, true);
      state.renderMs = renderMs;
      heroRenderMetric.textContent = formatMs(renderMs);
    }
  });

  rowJumpInput = el('input', {
    id: 'row-jump-input',
    className: 'control-input row-jump-input mono-num',
    attrs: {type: 'text', inputmode: 'numeric', placeholder: '1', 'aria-label': 'Jump to delivery row number'},
  });
  rowTotalLabel = el('span', {className: 'muted-meta mono-num', text: 'of 0'});
  const rowJumpBtn = el('button', {
    className: 'btn-secondary btn-compact',
    text: 'Go',
    attrs: {type: 'button'},
  });
  const performRowJump = () => {
    const total = state.lastResult?.totalMatched ?? 0;
    const checked = validateRowIndexJump(rowJumpInput.value, total);
    const targetScroll = checked.value * state.config.virtualization.rowHeightPx;
    state.virtualScrollTopPx = targetScroll;
    tableScrollWrap.scrollTop = targetScroll;
    rowJumpInput.value = total > 0 ? String(checked.value + 1) : '0';
    if (state.lastResult) {
      const renderMs = renderTableRows(state.lastResult, false);
      state.renderMs = renderMs;
      heroRenderMetric.textContent = formatMs(renderMs);
    }
    setAlerts(checked.issues);
  };
  rowJumpBtn.addEventListener('click', performRowJump);
  rowJumpInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      performRowJump();
    }
  });
  const topBtn = el('button', {className: 'btn-secondary btn-compact', text: 'Top', attrs: {type: 'button'}});
  topBtn.addEventListener('click', () => {
    state.virtualScrollTopPx = 0;
    tableScrollWrap.scrollTop = 0;
    if (state.lastResult) {
      renderTableRows(state.lastResult, false);
    }
  });
  const bottomBtn = el('button', {className: 'btn-secondary btn-compact', text: 'Bottom', attrs: {type: 'button'}});
  bottomBtn.addEventListener('click', () => {
    const total = state.lastResult?.totalMatched ?? 0;
    const maxScroll = Math.max(0, total * state.config.virtualization.rowHeightPx - state.config.virtualization.viewportHeightPx);
    state.virtualScrollTopPx = maxScroll;
    tableScrollWrap.scrollTop = maxScroll;
    if (state.lastResult) {
      renderTableRows(state.lastResult, false);
    }
  });

  paginationFooterActions = el('div', {
    className: 'pagination-actions',
    children: [
      btnFirst,
      btnPrev,
      el('div', {
        className: 'page-jump-group',
        children: [
          el('span', {className: 'muted-meta', text: 'Page'}),
          pageJumpInput,
          pageTotalLabel,
        ],
      }),
      btnNext,
      btnLast,
    ],
  });

  virtualFooterActions = el('div', {
    className: 'pagination-actions',
    children: [
      topBtn,
      el('div', {
        className: 'page-jump-group',
        children: [
          el('span', {className: 'muted-meta', text: 'Row'}),
          rowJumpInput,
          rowTotalLabel,
          rowJumpBtn,
        ],
      }),
      bottomBtn,
    ],
  });

  // Rider & Zone Telemetry UI
  telemetrySummaryStrip = el('div', {className: 'telemetry-summary-strip'});
  telemetryTimingLabel = el('span', {className: 'muted-meta mono-num', text: ''});
  telemetryTabGroup = el('div', {
    className: 'segmented-group',
    attrs: {role: 'group', 'aria-label': 'Rider and zone telemetry view'},
    children: [
      el('button', {
        className: 'seg-btn seg-btn-active',
        text: 'Zones',
        attrs: {type: 'button', 'data-telemetry-tab': 'zones', 'aria-pressed': 'true'},
      }),
      el('button', {
        className: 'seg-btn',
        text: 'Riders',
        attrs: {type: 'button', 'data-telemetry-tab': 'riders', 'aria-pressed': 'false'},
      }),
    ],
  });
  telemetryTabGroup.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-telemetry-tab]');
    if (!target) return;
    const nextTab = target.dataset.telemetryTab === 'riders' ? 'riders' : 'zones';
    if (nextTab === state.telemetryTab) return;
    state.telemetryTab = nextTab;
    if (state.lastTelemetry) {
      renderTelemetryPanel(state.lastTelemetry);
    }
  });
  telemetryTableHead = el('tr');
  telemetryTableBody = el('tbody');

  const dashboardSection = el('section', {
    id: 'dashboard',
    className: 'dashboard-section',
    attrs: {'aria-labelledby': 'dashboard-heading'},
    children: [
      el('div', {
        className: 'container',
        children: [
          el('div', {
            className: 'section-header-row',
            children: [
              el('div', {
                children: [
                  el('h2', {id: 'dashboard-heading', className: 'section-heading', text: 'Delivery Operations Dashboard'}),
                  el('p', {
                    className: 'section-subtitle',
                    text: 'Real-time filtering, windowed DOM virtualization, rider-zone telemetry, CSV export, and pagination over 25,000 records.',
                  }),
                ],
              }),
              el('div', {
                className: 'dataset-controls',
                children: [
                  el('label', {className: 'inline-label', text: 'Seed', attrs: {for: 'tracker-seed'}}),
                  seedInput,
                  el('label', {className: 'inline-label', text: 'Rows', attrs: {for: 'tracker-count'}}),
                  countInput,
                  reseedBtn,
                ],
              }),
            ],
          }),

          el('div', {
            className: 'workspace-surface',
            children: [
              alertBanner,
              successBanner,

              el('div', {
                className: 'toolbar-primary',
                children: [
                  el('div', {className: 'search-wrap', children: [searchInput]}),
                  el('div', {
                    className: 'toolbar-selects',
                    children: [zoneSelect, sortSelect, dirButton, pageSizeSelect, exportBtn, resetBtn],
                  }),
                ],
              }),

              el('div', {
                className: 'toolbar-secondary',
                children: [
                  statusButtonGroup,
                  el('div', {
                    className: 'toolbar-secondary-right',
                    children: [viewModeGroup, addOrderDetails],
                  }),
                ],
              }),

              el('div', {
                className: 'kpi-row',
                children: [
                  el('div', {
                    className: 'kpi-cell',
                    children: [el('span', {className: 'kpi-label', text: 'Matching Orders'}), kpiTotalMatched],
                  }),
                  el('div', {
                    className: 'kpi-cell',
                    children: [el('span', {className: 'kpi-label', text: 'Average ETA'}), kpiAvgEta],
                  }),
                  el('div', {
                    className: 'kpi-cell',
                    children: [el('span', {className: 'kpi-label', text: 'Average Ticket'}), kpiAvgTicket],
                  }),
                  el('div', {
                    className: 'kpi-cell',
                    children: [
                      el('span', {
                        className: 'kpi-label',
                        text: `On-Time SLA (≤ ${state.config.dataset.slaOnTimeMinutes}m)`,
                      }),
                      kpiOnTime,
                    ],
                  }),
                ],
              }),

              el('div', {
                className: 'dist-block',
                children: [statusBarSvg, statusLegend],
              }),

              tableScrollWrap,
              emptyStateBox,

              el('div', {
                className: 'pagination-footer',
                children: [
                  el('div', {className: 'pagination-meta', children: [rangeSummary, timingSummary]}),
                  paginationFooterActions,
                  virtualFooterActions,
                ],
              }),
            ],
          }),

          el('div', {
            className: 'workspace-surface telemetry-surface',
            children: [
              el('div', {
                className: 'telemetry-header',
                children: [
                  el('div', {
                    children: [
                      el('h3', {className: 'telemetry-heading', text: 'Rider & Zone Telemetry'}),
                      el('p', {
                        className: 'cell-sub',
                        text: 'Select any zone or rider row to cross-filter the 25,000-record table above.',
                      }),
                    ],
                  }),
                  el('div', {
                    className: 'telemetry-controls',
                    children: [telemetryTimingLabel, telemetryTabGroup],
                  }),
                ],
              }),
              telemetrySummaryStrip,
              el('div', {
                className: 'table-scroll',
                children: [
                  el('table', {
                    className: 'delivery-table',
                    attrs: {'aria-label': 'Rider and zone operational telemetry'},
                    children: [
                      el('thead', {children: [telemetryTableHead]}),
                      telemetryTableBody,
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });

  // Architecture Section (editorial numbered capabilities + packing image)
  configSnapshotList = el('dl', {className: 'config-grid'});
  const reloadConfigBtn = el('button', {
    className: 'btn-secondary btn-compact',
    text: 'Reload Config JSON',
    attrs: {type: 'button'},
  });
  reloadConfigBtn.addEventListener('click', () => {
    void handleReloadConfig();
  });

  const architectureSection = el('section', {
    id: 'architecture',
    className: 'content-section',
    attrs: {'aria-labelledby': 'architecture-heading'},
    children: [
      el('div', {
        className: 'container',
        children: [
          el('div', {
            className: 'arch-split',
            children: [
              el('div', {
                children: [
                  el('h2', {id: 'architecture-heading', className: 'section-heading', text: 'Zero-library systems architecture'}),
                  el('p', {
                    className: 'section-subtitle',
                    text: 'Every query, render pass, validation rule, and configuration reload runs directly on standard browser APIs.',
                  }),
                  el('ol', {
                    className: 'editorial-list',
                    children: [
                      el('li', {
                        className: 'editorial-item',
                        children: [
                          el('h3', {className: 'editorial-title', text: '01. Deterministic 25,000-record seeding'}),
                          el('p', {
                            className: 'editorial-copy',
                            text: 'Mulberry32 pseudo-random generation produces identical order sequences across browser sessions, Node benchmarks, and CI runs from a single integer seed.',
                          }),
                        ],
                      }),
                      el('li', {
                        className: 'editorial-item',
                        children: [
                          el('h3', {className: 'editorial-title', text: '02. Safe DOM rendering and upfront validation'}),
                          el('p', {
                            className: 'editorial-copy',
                            text: 'All dynamic content flows through safe element creation and text-node assignment. Raw HTML string injection and dynamic code evaluation are excluded by design and verified on every push.',
                          }),
                        ],
                      }),
                      el('li', {
                        className: 'editorial-item',
                        children: [
                          el('h3', {className: 'editorial-title', text: '03. Externalized JSON configuration'}),
                          el('p', {
                            className: 'editorial-copy',
                            text: 'Zones, statuses, SLA thresholds, page sizes, validation bounds, and security flags live in /config/tracker-config.json with schema checks and a built-in fallback.',
                          }),
                        ],
                      }),
                    ],
                  }),
                ],
              }),
              el('div', {
                className: 'arch-media-col',
                children: [
                  createImageWithFallback(
                    PACKING_IMAGE_PATH,
                    'Organized restaurant delivery staging shelves with kraft-paper meal bags and matte charcoal thermal carriers',
                    'Staging & Packing Discipline',
                    'aspect-arch',
                  ),
                  el('div', {
                    className: 'config-snapshot-panel',
                    children: [
                      el('div', {
                        className: 'config-panel-head',
                        children: [
                          el('h3', {className: 'config-panel-title', text: 'Active Configuration'}),
                          reloadConfigBtn,
                        ],
                      }),
                      configSnapshotList,
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });

  // Benchmarks Section
  benchmarkMeta = el('p', {className: 'section-subtitle'});
  benchmarkTableBody = el('tbody');
  const runBenchmarkBtn = el('button', {
    className: 'btn-primary btn-compact',
    text: 'Run Browser Benchmark',
    attrs: {type: 'button'},
  });
  runBenchmarkBtn.addEventListener('click', () => {
    const out = runSuiteBenchmark(state.config, state.recordCount, state.seed);
    state.benchmarkResults = out.measurements;
    renderBenchmarkRows();
  });

  const benchmarksSection = el('section', {
    id: 'benchmarks',
    className: 'content-section section-tinted',
    attrs: {'aria-labelledby': 'benchmarks-heading'},
    children: [
      el('div', {
        className: 'container',
        children: [
          el('div', {
            className: 'section-header-row',
            children: [
              el('div', {
                children: [
                  el('h2', {id: 'benchmarks-heading', className: 'section-heading', text: 'Live performance benchmarks'}),
                  benchmarkMeta,
                ],
              }),
              runBenchmarkBtn,
            ],
          }),
          el('div', {
            className: 'workspace-surface',
            children: [
              el('div', {
                className: 'table-scroll',
                children: [
                  el('table', {
                    className: 'delivery-table',
                    attrs: {'aria-label': 'Interactive performance benchmark results'},
                    children: [
                      el('thead', {
                        children: [
                          el('tr', {
                            children: [
                              el('th', {className: 'th-cell', text: 'Workload Scenario', attrs: {scope: 'col'}}),
                              el('th', {className: 'th-cell text-right', text: 'Matched', attrs: {scope: 'col'}}),
                              el('th', {className: 'th-cell text-right', text: 'Min', attrs: {scope: 'col'}}),
                              el('th', {className: 'th-cell text-right', text: 'Median', attrs: {scope: 'col'}}),
                              el('th', {className: 'th-cell text-right', text: 'Max', attrs: {scope: 'col'}}),
                            ],
                          }),
                        ],
                      }),
                      benchmarkTableBody,
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });

  // Footer
  const footer = el('footer', {
    className: 'site-footer',
    children: [
      el('div', {
        className: 'container footer-inner',
        children: [
          el('div', {
            className: 'footer-brand-block',
            children: [
              el('span', {className: 'footer-wordmark', text: state.config.appName}),
              el('span', {className: 'meta-sep', text: '·', attrs: {'aria-hidden': 'true'}}),
              el('span', {className: 'muted-meta', text: 'Zero-library food delivery operations tracker'}),
            ],
          }),
          el('nav', {
            className: 'footer-links',
            attrs: {'aria-label': 'Footer navigation'},
            children: [
              el('a', {className: 'nav-link', text: 'Overview', attrs: {href: '#overview'}}),
              el('a', {className: 'nav-link', text: 'Dashboard', attrs: {href: '#dashboard'}}),
              el('a', {className: 'nav-link', text: 'Architecture', attrs: {href: '#architecture'}}),
              el('a', {className: 'nav-link', text: 'Benchmarks', attrs: {href: '#benchmarks'}}),
              el('a', {className: 'nav-link', text: 'Config JSON', attrs: {href: '/config/tracker-config.json', target: '_blank', rel: 'noopener noreferrer'}}),
            ],
          }),
        ],
      }),
    ],
  });

  // Accessible Order Detail Dialog (only opens on explicit user click)
  detailContent = el('div', {className: 'dialog-inner'});
  detailDialog = el('dialog', {
    className: 'detail-dialog',
    attrs: {'aria-labelledby': 'detail-dialog-title'},
    children: [detailContent],
  });
  detailDialog.addEventListener('click', (event) => {
    if (event.target === detailDialog) {
      detailDialog.close();
    }
  });

  const main = el('main', {
    id: 'main-content',
    children: [heroSection, dashboardSection, architectureSection, benchmarksSection],
  });

  populateSelectOptions();
  renderConfigSnapshot();
  renderBenchmarkRows();

  clearChildren(root);
  root.append(header, main, footer, detailDialog);

  window.addEventListener('offline', () => {
    state.offlineMode = true;
    setAlerts(['Offline mode active. Serving cached configuration and running queries locally.']);
  });
  window.addEventListener('online', () => {
    state.offlineMode = false;
    setSuccess('Connection restored. Fresh configuration will revalidate in the background.');
    runQueryAndRender();
  });

  // Register offline service worker safely after DOM refs exist
  if (state.config.offline.enableServiceWorker && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js', {scope: '/'})
      .then(() => {
        state.swStatus = `Active (${state.config.offline.cacheName})`;
        renderConfigSnapshot();
      })
      .catch(() => {
        state.swStatus = 'Unavailable (network-only)';
        renderConfigSnapshot();
      });
  } else {
    state.swStatus = state.config.offline.enableServiceWorker ? 'Not supported' : 'Disabled';
    renderConfigSnapshot();
  }

  window.addEventListener('beforeunload', () => {
    workerClient.dispose();
  });

  // Initial off-thread query + render with real performance.now() timing
  runQueryAndRender();
}

function buildFormField(
  label: string,
  id: string,
  name: string,
  type: 'text' | 'number',
  placeholder: string,
  step?: string,
): HTMLElement {
  const attrs: Record<string, string> = {type, name, placeholder};
  if (step) {
    attrs.step = step;
  }
  return el('div', {
    className: 'field-group',
    children: [
      el('label', {className: 'field-label', text: label, attrs: {for: id}}),
      el('input', {id, className: 'control-input', attrs}),
    ],
  });
}
