/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import {validateConfigShape} from '../src/tracker/validation.ts';

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

const ROOT = path.resolve(process.cwd());
const results: CheckResult[] = [];

function record(name: string, passed: boolean, detail: string): void {
  results.push({name, passed, detail});
}

function collectFiles(dir: string, exts: readonly string[]): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

// 1. Unsafe DOM / code execution sink scan
const trackerFiles = collectFiles(path.join(ROOT, 'src/tracker'), ['.ts', '.js']);
const mainFile = path.join(ROOT, 'src/main.tsx');
const swFile = path.join(ROOT, 'public/sw.js');
const scannedFiles = [
  ...trackerFiles,
  ...(fs.existsSync(mainFile) ? [mainFile] : []),
  ...(fs.existsSync(swFile) ? [swFile] : []),
];

const forbiddenSinkPatterns: Array<{label: string; regex: RegExp}> = [
  {label: 'innerHTML', regex: /\.innerHTML\b/},
  {label: 'outerHTML', regex: /\.outerHTML\b/},
  {label: 'insertAdjacentHTML', regex: /\.insertAdjacentHTML\s*\(/},
  {label: 'document.write', regex: /document\.write(?:ln)?\s*\(/},
  {label: 'eval()', regex: /\beval\s*\(/},
  {label: 'new Function', regex: /\bnew\s+Function\s*\(/},
  {label: 'dangerouslySetInnerHTML', regex: /dangerouslySetInnerHTML/},
  {label: 'javascript: URL', regex: /javascript\s*:/i},
];

const sinkViolations: string[] = [];
for (const file of scannedFiles) {
  const source = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);
  for (const rule of forbiddenSinkPatterns) {
    if (rule.regex.test(source)) {
      sinkViolations.push(`${rel} contains ${rule.label}`);
    }
  }
}
record(
  'Unsafe DOM/code sink scan',
  sinkViolations.length === 0,
  sinkViolations.length === 0
    ? `Scanned ${scannedFiles.length} runtime files (incl. public/sw.js); 0 unsafe sinks found.`
    : sinkViolations.join('; '),
);

// 2. Zero-library import verification inside src/tracker/
const externalImports: string[] = [];
const importRegex = /from\s+['"]([^'"]+)['"]/g;
for (const file of trackerFiles) {
  const source = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file);
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(source)) !== null) {
    const spec = match[1];
    if (!spec.startsWith('./') && !spec.startsWith('../')) {
      externalImports.push(`${rel} imports "${spec}"`);
    }
  }
}
record(
  'Zero-library runtime check',
  externalImports.length === 0,
  externalImports.length === 0
    ? `All ${trackerFiles.length} engine modules use pure TypeScript & Web APIs only.`
    : externalImports.join('; '),
);

// 3. CSP & meta tag check in index.html
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const hasCspMeta = /http-equiv=["']Content-Security-Policy["']/i.test(indexHtml);
const hasUnsafeEval = /unsafe-eval/i.test(indexHtml);
const hasObjectNone = /object-src\s+'none'/i.test(indexHtml);
const hasWorkerSelfMeta = /worker-src\s+'self'/i.test(indexHtml);
record(
  'HTML Content Security Policy',
  hasCspMeta && !hasUnsafeEval && hasObjectNone && hasWorkerSelfMeta,
  hasCspMeta && !hasUnsafeEval && hasObjectNone && hasWorkerSelfMeta
    ? "Meta CSP present with object-src 'none', worker-src 'self', and no unsafe-eval."
    : "Missing strict CSP meta policy, worker-src 'self', or contains unsafe-eval.",
);

// 4. Production HTTP headers, cache policies & path confinement check in server.ts
const serverTs = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
const serverHasCsp =
  serverTs.includes('Content-Security-Policy') &&
  !serverTs.includes("'unsafe-eval'") &&
  serverTs.includes("worker-src 'self'");
const serverHasNosniff = serverTs.includes("X-Content-Type-Options', 'nosniff'");
const serverHasPathGuard =
  serverTs.includes('startsWith(CONFIG_DIR + path.sep)') &&
  serverTs.includes('startsWith(DIST_DIR + path.sep)');
const serverHasCacheHeaders =
  serverTs.includes('swCacheControl') &&
  serverTs.includes('configCacheControl') &&
  serverTs.includes('assetCacheControl') &&
  serverTs.includes('htmlCacheControl') &&
  serverTs.includes('Service-Worker-Allowed');
record(
  'Server security & cache headers',
  serverHasCsp && serverHasNosniff && serverHasPathGuard && serverHasCacheHeaders,
  serverHasCsp && serverHasNosniff && serverHasPathGuard && serverHasCacheHeaders
    ? "CSP (incl. worker-src 'self'), nosniff, Cache-Control policies, and path.sep confinement verified in server.ts."
    : 'server.ts is missing one or more required security headers, cache policies, or path guards.',
);

// 5. Service worker origin guard check
const swSource = fs.existsSync(swFile) ? fs.readFileSync(swFile, 'utf8') : '';
const swHasOriginGuard =
  swSource.includes('url.origin !== self.location.origin') &&
  swSource.includes("request.method !== 'GET'") &&
  swSource.includes("url.pathname === '/sw.js'");
record(
  'Service worker scope & origin guard',
  Boolean(swSource) && swHasOriginGuard,
  Boolean(swSource) && swHasOriginGuard
    ? 'public/sw.js restricts caching to same-origin GET requests and excludes /sw.js.'
    : 'public/sw.js is missing or lacks required same-origin/GET guards.',
);

// 6. Externalized JSON config schema validation
const configPath = path.join(ROOT, 'config/tracker-config.json');
let configOk = false;
let configDetail = '';
try {
  const parsed: unknown = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const check = validateConfigShape(parsed);
  configOk = check.ok;
  configDetail = check.ok
    ? 'config/tracker-config.json (incl. worker & offline policies) passed upfront schema validation.'
    : check.issues.map((i) => i.message).join('; ');
} catch (err) {
  configDetail = err instanceof Error ? err.message : 'Unable to parse tracker-config.json';
}
record('Externalized config validation', configOk, configDetail);

// 7. Hardcoded secret scan
const secretPatterns = [
  /AIza[0-9A-Za-z\-_]{35}/,
  /sk-[0-9A-Za-z]{20,}/,
  /ghp_[0-9A-Za-z]{36}/,
];
const secretHits: string[] = [];
for (const file of [...scannedFiles, path.join(ROOT, 'server.ts')]) {
  if (!fs.existsSync(file)) continue;
  const source = fs.readFileSync(file, 'utf8');
  for (const pat of secretPatterns) {
    if (pat.test(source)) {
      secretHits.push(path.relative(ROOT, file));
    }
  }
}
record(
  'Hardcoded secret scan',
  secretHits.length === 0,
  secretHits.length === 0
    ? 'No hardcoded API key or token patterns found.'
    : `Potential secret detected in: ${secretHits.join(', ')}`,
);

let failed = 0;
console.log('=== Dispatchline Security Check ===');
for (const item of results) {
  const tag = item.passed ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${item.name}: ${item.detail}`);
  if (!item.passed) failed++;
}

if (failed > 0) {
  console.error(`\nSecurity check failed (${failed} issue(s)).`);
  process.exit(1);
}
console.log(`\nAll ${results.length} security checks passed.`);
