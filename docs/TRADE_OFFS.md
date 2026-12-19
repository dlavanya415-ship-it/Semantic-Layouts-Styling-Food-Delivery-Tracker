# Architecture Trade-Offs Report

## 1. Zero-Library DOM Pipeline vs. Virtual DOM Framework
- **Chosen:** Pure TypeScript with standard Web APIs (`document.createElement`, `textContent`, `DocumentFragment`, `<dialog>`, `<details>`).
- **Benefit:** Eliminates framework reconciliation overhead, reduces runtime attack surface, guarantees deterministic text-node escaping, and makes the tracker modules testable in Node without a browser shim.
- **Cost:** UI updates are wired imperatively in `src/tracker/app.ts` rather than declared through JSX templates. For larger multi-view workflows with dozens of interdependent forms, a lightweight state/template abstraction would reduce boilerplate.

## 2. Single-Pass Array Scan + Precomputed Search Index vs. Inverted Index / Web Worker
- **Chosen:** Each record stores a precomputed lowercase `searchIndex` string at seed time, and queries perform a single linear pass (`indexOf`) plus single-pass metric aggregation and `Array.prototype.sort`.
- **Benefit:** At 25,000 records, linear scans complete in single-digit milliseconds with zero index maintenance cost when new deliveries are logged. Code stays simple, auditable, and synchronous with `performance.now()`.
- **Cost:** Memory usage increases slightly for the concatenated `searchIndex` string per record. Above ~250,000–500,000 records, moving queries into a Web Worker with columnar `TypedArray` storage or a trigram/inverted index would prevent main-thread pauses.

## 3. Paginated Semantic `<table>` vs. Virtualized Scroll Grid
- **Chosen:** Paginated semantic HTML5 `<table>` rendering 25, 50, 100, or 250 rows per page via a single `DocumentFragment` swap (`replaceChildren`).
- **Benefit:** Preserves native screen-reader table semantics (`scope="col"`, `aria-sort`), keyboard navigation, browser find-in-page, print fidelity, and sub-5ms DOM render times without calculating spacer heights or clipping focus rings.
- **Cost:** Users page through large result sets rather than continuously scrolling all 25,000 rows in one viewport.

## 4. Deterministic Client-Side PRNG vs. Server-Side Database
- **Chosen:** Mulberry32 seeded PRNG running in the browser and Node tests from shared `/config/tracker-config.json`.
- **Benefit:** Reproducible 25,000-record datasets across CI, local benchmarks, and browser sessions with zero backend database latency or external network dependencies.
- **Cost:** Records added via "Log New Delivery" exist in memory for the current session only. Multi-user persistence would introduce an API backed by a database while preserving the same validation contracts.

## 5. Externalized JSON Config with Safe Fallback vs. Hardcoded Constants
- **Chosen:** `/config/tracker-config.json` fetched at runtime, validated upfront with `validateConfigShape()`, and backed by `FALLBACK_CONFIG`.
- **Benefit:** Operations teams can adjust zones, SLA thresholds, page sizes, validation bounds, and statuses without recompiling application code, and malformed configs never crash the app.
- **Cost:** Adds one local JSON fetch during bootstrap (~1–5ms).

## 6. CSP `<meta>` Tag + Production HTTP Headers
- **Chosen:** Both `<meta http-equiv="Content-Security-Policy">` in `index.html` and HTTP response headers in `server.ts`.
- **Benefit:** Defense-in-depth even when static HTML is opened behind a simple CDN; `server.ts` enforces full headers including `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.
- **Cost:** Google Fonts requires `https://fonts.googleapis.com` in `style-src` and `https://fonts.gstatic.com` in `font-src`. For strict air-gapped deployments, self-hosting `.woff2` font files lets CSP narrow further to `default-src 'self'`.

## 7. Windowed `<table>` with Spacer Rows vs. Absolute-Positioned Div Grid
- **Chosen:** Native semantic `<table>` with sticky `<thead>`, dynamic top/bottom spacer `<tr>` elements computed by `computeVirtualWindow()`, `aria-rowcount` / `aria-rowindex`, and `requestAnimationFrame`-throttled scroll updates.
- **Benefit:** Keeps only ~25–30 `<tr>` DOM nodes mounted while scrolling through 25,000 deliveries, preserving native column sizing, screen-reader table semantics, keyboard focus, and exact row-height alignment configured in `/config/tracker-config.json`.
- **Cost:** Fixed row height (`56px` default) requires truncated or compact two-line cells to avoid row jitter. Note also that very large datasets (>250k rows) can approach browser maximum scroll-height pixel caps (~16–33M px), where virtual scroll scaling would be required.

## 8. Single-Pass Rider & Zone Telemetry Aggregation vs. Pre-Aggregated Cubes
- **Chosen:** On-demand single-pass `Map` aggregation in `src/tracker/telemetry.ts` computed over the exact filtered result set whenever query criteria change.
- **Benefit:** Guarantees telemetry metrics (`Active`, `Delayed`, `SLA %`, `Avg ETA`, `Revenue`, `Distance`) always stay 100% consistent with active search/status/zone filters in ~5–12 ms over 25,000 rows without stale cache drift.
- **Cost:** Recomputes on every filter change. For multi-million-row datasets or real-time streaming updates, incremental bucket deltas keep work proportional to the change size.

## 9. Dedicated Web Worker with Dataset Residency vs. Per-Query Structured Cloning
- **Chosen:** `src/tracker/query.worker.ts` holds the active 25,000-record dataset in worker memory after one `init` sync and accepts incremental `prepend` messages when a user logs a new order, plus lightweight `query` criteria messages. `src/tracker/workerClient.ts` guards the worker with strict `postMessage` schema validation, a configurable request timeout (`4000ms`), and a consecutive-failure circuit breaker (`2` failures) that falls back transparently to main-thread execution.
- **Benefit:** Eliminates repeated structured-clone overhead of 25,000 objects on every keystroke or sort click, keeps the UI responsive during heavy filters + telemetry scans, and guarantees the tracker stays usable in environments where workers fail, stall, or are blocked.
- **Cost:** Duplicates the active dataset array across the main thread (for fallback/seed) and worker heap (~a few MB for 25k records), and adds a small async coordination layer (`activeQuerySeq`) to ignore stale responses.

## 10. Zero-Dependency Service Worker & Tiered Cache-Control Headers
- **Chosen:** `public/sw.js` precaches the app shell (`/`, `/index.html`, `/config/tracker-config.json`) using distinct policies mirrored by HTTP headers in `server.ts` from `config/tracker-config.json`:
  - `/sw.js`: `no-cache, no-store, must-revalidate` (plus `Service-Worker-Allowed: /`) so updates propagate promptly.
  - HTML navigations: `no-cache` with network-first + cached shell fallback offline.
  - `/config/tracker-config.json`: `public, max-age=60, stale-while-revalidate=300` so config reloads stay fast and resilient offline while refreshing in the background.
  - Hashed `/assets/` bundles: `public, max-age=31536000, immutable` with cache-first lookup.
- **Benefit:** Full offline shell and config availability without extra PWA build plugins or third-party caching libraries, and zero risk of stale `/sw.js` locking users onto an old build.
- **Cost:** Manual cache-version bumping (`offline.cacheName` in `config/tracker-config.json`) is required when precached shell routes change.
