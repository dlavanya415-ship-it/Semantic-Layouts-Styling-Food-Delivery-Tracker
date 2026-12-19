# Security Check Report

Automated verification is implemented in `scripts/security-check.ts` and runs both in `run.sh` and on every push via `.github/workflows/ci.yml`.

## Verified Safeguards

| Area | Control Implemented | Enforcement Point |
| --- | --- | --- |
| Unsafe DOM & code sinks | Zero usage of `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, or `javascript:` URLs across runtime modules and `public/sw.js`. All dynamic text flows through `document.createElement` + `textContent` / `createTextNode`. | `src/tracker/dom.ts`, `src/tracker/app.ts`, `public/sw.js`, `scripts/security-check.ts`, `tests/tracker.test.ts` |
| Content Security Policy | `default-src 'self'`, `script-src 'self'`, `worker-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, no `unsafe-eval`. | `index.html`, `server.ts`, `scripts/security-check.ts` |
| Worker Message Validation | All `postMessage` requests and responses are validated by pure schema checks (`validateWorkerRequest`, `validateWorkerResponse`), with payload size bounded by `worker.maxPayloadRecords`. | `src/tracker/workerProtocol.ts`, `src/tracker/query.worker.ts`, `src/tracker/workerClient.ts`, `tests/tracker.test.ts` |
| Service Worker Origin & Cache Guards | `public/sw.js` caches only same-origin `GET` requests, skips `/api/` and `/sw.js`, and server emits `Cache-Control` policies plus `Service-Worker-Allowed: /`. | `public/sw.js`, `server.ts`, `scripts/security-check.ts` |
| HTTP Hardening | `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`, `x-powered-by` disabled. | `server.ts` |
| Path Confinement | Config and static asset resolution checks `resolved.startsWith(BASE_DIR + path.sep)` before reading or sending files. | `server.ts`, `vite.config.ts` |
| Input Validation | Upfront pure validators for seed, record count, search query length, control-char stripping, status/zone allowlists, sort field/direction allowlists, page size/number clamping, row-jump bounds, view modes, and new-order form bounds. | `src/tracker/validation.ts` |
| Config Validation | Runtime JSON loaded from `/config/tracker-config.json` (including `virtualization`, `telemetry`, `worker`, and `offline` blocks) is validated with `validateConfigShape()`; malformed or unreachable config degrades cleanly to `FALLBACK_CONFIG`. | `src/tracker/config.ts`, `src/tracker/validation.ts` |
| CSV Formula Neutralization | Cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` are prefixed with `'` and double-quotes are escaped before Blob export. | `src/tracker/validation.ts`, `src/tracker/query.ts` |
| Secret Hygiene | Automated scan checks for hardcoded API key/token patterns across runtime, service worker, and server files. | `scripts/security-check.ts` |
| Zero-Library Boundary | Automated import scan guarantees every module inside `src/tracker/` uses only relative imports and standard browser/language APIs. | `scripts/security-check.ts` |

## Running the Check Locally

```bash
npm run security:check
```
