# Dispatchline — Zero-Library Food Delivery Tracker

Dispatchline is a semantic HTML5 food delivery tracker landing page and operations dashboard built with zero runtime UI/data libraries. It generates, filters, aggregates, sorts, exports, virtualizes, and paginates **25,000 deterministic delivery records** off the main thread in a **Web Worker** with automatic main-thread fallback, live **rider & zone telemetry**, and **offline shell/config resilience** using pure TypeScript and standard Web APIs.

## Quick Start (One-Command Production Launch)

```bash
./run.sh
```

`run.sh` verifies `config/tracker-config.json`, runs TypeScript checks (`npm run lint`), runs the automated test suite (`npm test`), runs the security and zero-library sink audit (`npm run security:check`), builds the production bundle (`npm run build`), and starts `server.ts` on `http://0.0.0.0:3000` (configurable via `PORT` and `HOST`).

## Measured Performance (`performance.now()`)

Recorded via `npm run benchmark` on **Node v22.24.0 (`linux/x64`)** using `/config/tracker-config.json`, seed `170250`, **25,000 records**, 1 warmup run, and 5 timed runs:

| Scenario | Matched | Min (ms) | Median (ms) | Max (ms) | Mean (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Seed & generate 25,000 records | 25,000 | 42.44 | 49.39 | 90.61 | 58.56 |
| Full scan + default sort (`PlacedAt` desc) | 25,000 | 16.51 | 18.82 | 25.23 | 19.32 |
| Status filter: `Delayed` | 2,270 | 2.35 | 2.45 | 2.87 | 2.50 |
| Zone + Status filter (`Downtown Core · Delivered`) | 1,657 | 2.45 | 3.43 | 3.64 | 3.10 |
| Multi-token text search (`"ramen harbor"`) | 459 | 5.88 | 6.00 | 6.31 | 6.10 |
| Deep pagination (page 250 · 50 rows) | 25,000 | 3.57 | 3.68 | 7.95 | 4.56 |
| Rider & zone telemetry aggregation (all rows) | 25,000 | 4.29 | 7.12 | 24.88 | 11.82 |
| Virtual window math (1,000 scroll frames) | 25 mounted | 0.67 | 0.79 | 1.62 | 0.92 |

Single-pass stage breakdown (`Delivered` filter across 25,000 records):
- **Filter:** `0.63 ms`
- **Aggregate KPIs:** `0.26 ms`
- **Sort:** `6.94 ms`
- **Total query pass:** `7.85 ms`

Worker protocol harness (Node in-process `WorkerLike` over 25,000 records):
- **Initial dataset sync (`init`):** `0.52 ms`
- **Query + telemetry round-trip median (`Delayed`):** `3.15 ms` (`2,270` matched)
- **Request + response schema validation median:** `0.0065 ms`

Live in-browser timings (seed, worker round-trip / compute time, virtual window calculation, rider-zone telemetry aggregation, and table DOM render measured with `performance.now()`) are displayed directly inside the dashboard and updated on every query or scroll frame. Use **Run Browser Benchmark** in the Benchmarks section to repeat the full 5-run suite in your own browser.

## Offline Caching & HTTP Cache-Control Policies

All cache header strings and the Service Worker cache name live in `config/tracker-config.json` and are enforced by both `server.ts` and `public/sw.js`:

| Resource | `Cache-Control` Header | Service Worker Strategy |
| --- | --- | --- |
| `/sw.js` | `no-cache, no-store, must-revalidate` (`Service-Worker-Allowed: /`) | Excluded from caching |
| HTML navigations | `no-cache` | Network-first with cached shell fallback |
| `/config/tracker-config.json` | `public, max-age=60, stale-while-revalidate=300` | Stale-while-revalidate |
| Hashed `/assets/` bundles | `public, max-age=31536000, immutable` | Cache-first |
| `/api/*` | `no-store` | Excluded from caching |

## Project Structure

- `config/tracker-config.json` — Externalized runtime JSON configuration (dataset defaults, zones, statuses, SLA threshold, pagination sizes, virtualization defaults, telemetry thresholds, worker timeout/circuit-breaker/payload limits, offline cache policies, validation bounds, CSV formula guard, benchmark run counts).
- `src/tracker/types.ts` — Core TypeScript interfaces and enums (`TableViewMode`, `VirtualWindowSlice`, `RiderZoneTelemetry`, `ExecutionEngine`, `WorkerQueryBundle`).
- `src/tracker/validation.ts` — Pure upfront validators for seeds, record counts, queries, filter criteria, pagination, view mode, jump-to-row bounds, new-order inputs, config shape (incl. `worker` & `offline`), and CSV cell sanitization.
- `src/tracker/config.ts` — Runtime JSON config loader with upfront schema validation and non-crashing `FALLBACK_CONFIG`.
- `src/tracker/generator.ts` — Deterministic Mulberry32 PRNG generator with precomputed lowercase `searchIndex`.
- `src/tracker/query.ts` — Single-pass filter, KPI aggregation, sort, pagination slice, and formula-safe CSV export builder.
- `src/tracker/windowing.ts` — O(1) virtualized table window calculator producing bounded DOM slices and top/bottom spacer pixel heights with upfront input checks.
- `src/tracker/telemetry.ts` — Single-pass O(n) rider and zone telemetry aggregator computing active load, delayed share, on-time SLA %, average ETA, revenue, distance, and risk flags.
- `src/tracker/workerProtocol.ts` — Typed `postMessage` request/response protocol with pure runtime schema and payload-size validators.
- `src/tracker/query.worker.ts` — Dedicated module Web Worker keeping the active 25,000-record dataset resident off-thread for `init`, `prepend`, and `query` operations.
- `src/tracker/workerClient.ts` — Resilient Worker client with request timeout, consecutive-failure circuit breaker, clean termination, and transparent main-thread fallback.
- `public/sw.js` — Zero-dependency Service Worker restricting caching to same-origin `GET` requests with shell precaching and offline fallback.
- `src/tracker/dom.ts` — Safe DOM/SVG construction helpers using `document.createElement` and `textContent` only.
- `src/tracker/benchmark.ts` — Shared `performance.now()` benchmark runner used by both the browser dashboard and CLI script.
- `src/tracker/app.ts` — Semantic HTML5 landing page, async worker-backed query loop with stale-response guarding, offline/online banner feedback, virtualized & paginated dashboard toggle, interactive Rider & Zone Telemetry panel, live SVG bars, `<dialog>` order inspector, and `<details>` new-order form.
- `src/index.css` — Fluid `clamp()` typography, CSS Grid and Flexbox layouts, sticky virtualized table headers, tabular numerals, WCAG AA palette, single-elevation surfaces, and `prefers-reduced-motion` support.
- `server.ts` — Production Express server with CSP headers (incl. `worker-src 'self'`), `nosniff`, config-driven `Cache-Control` policies, path-confined `/config/` and `dist/` serving, and `/api/health`.
- `tests/tracker.test.ts` — Zero-library Node test suite (`node:test`) covering 26 tests across empty inputs, 25,000-record datasets, windowed DOM math, rider-zone telemetry conservation, Web Worker protocol validation & fallback circuit breaker/timeouts, wrong-type/invalid values, CSV sanitization, and unsafe-sink scans.
- `scripts/security-check.ts` — Automated audit checking DOM/code sinks (incl. `public/sw.js`), zero-library imports, CSP (`worker-src 'self'`), server cache headers, SW origin guards, config schema, and secret hygiene.
- `scripts/benchmark.ts` — CLI benchmark script producing the `performance.now()` table and worker protocol timings above.
- `.github/workflows/ci.yml` — GitHub Actions CI workflow running lint, tests, security checks, benchmarks, and production build on every push (`on: push`).
- `run.sh` — One-command production verification and launch script.

## Commands

```bash
npm run dev              # Start development server on port 3000
npm run lint             # TypeScript strict check (tsc --noEmit)
npm test                 # Run automated test suite (node:test via tsx)
npm run security:check   # Audit DOM sinks, imports, CSP, cache headers, SW guards, config, secrets
npm run benchmark        # Measure 25,000-record engine & worker protocol timings
npm run build            # Build production bundle into dist/ with config/ and sw.js
npm run start            # Serve production bundle via server.ts
./run.sh                 # Full verify, build, and launch in one command
```

## Documentation

- [Trade-Offs Report](docs/TRADE_OFFS.md)
- [Design Notes](docs/DESIGN_NOTES.md)
- [Security Check Report](docs/SECURITY.md)
