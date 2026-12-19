/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {FALLBACK_CONFIG, parseExternalConfig} from './src/tracker/config.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DIST_DIR = path.resolve(__dirname, 'dist');
const CONFIG_DIR = path.resolve(__dirname, 'config');
const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const HOST = process.env.HOST ?? '0.0.0.0';

function loadServerCacheConfig() {
  try {
    const configFile = path.join(CONFIG_DIR, 'tracker-config.json');
    if (!fs.existsSync(configFile)) {
      return FALLBACK_CONFIG.offline;
    }
    const raw: unknown = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return parseExternalConfig(raw).config.offline;
  } catch {
    return FALLBACK_CONFIG.offline;
  }
}

const offlineHeaders = loadServerCacheConfig();

const app = express();
app.disable('x-powered-by');

// Strict HTTP security headers (CSP includes worker-src 'self', no unsafe-eval)
app.use((_req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "worker-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
});

app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({status: 'ok', service: 'dispatchline-tracker'});
});

// Service Worker must revalidate immediately on deploy
app.get('/sw.js', (_req, res) => {
  const swPath = path.resolve(DIST_DIR, 'sw.js');
  if (!swPath.startsWith(DIST_DIR + path.sep) || !fs.existsSync(swPath)) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', offlineHeaders.swCacheControl);
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(swPath);
});

// Serve externalized JSON config with strict path confinement and SWR cache header
app.get('/config/:file', (req, res) => {
  const requested = String(req.params.file ?? '');
  if (!requested.endsWith('.json')) {
    res.status(404).json({error: 'Configuration file not found.'});
    return;
  }
  const resolved = path.resolve(CONFIG_DIR, requested);
  if (!resolved.startsWith(CONFIG_DIR + path.sep)) {
    res.status(400).json({error: 'Invalid configuration path.'});
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.status(404).json({error: 'Configuration file not found.'});
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', offlineHeaders.configCacheControl);
  fs.createReadStream(resolved).pipe(res);
});

if (fs.existsSync(DIST_DIR)) {
  app.use(
    express.static(DIST_DIR, {
      index: false,
      dotfiles: 'ignore',
      etag: true,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', offlineHeaders.assetCacheControl);
        } else if (filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', offlineHeaders.swCacheControl);
        } else if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', offlineHeaders.htmlCacheControl);
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    }),
  );

  app.get('*', (req, res) => {
    const cleanPath = req.path.replace(/^\/+/, '');
    const candidate = path.resolve(DIST_DIR, cleanPath);
    if (
      cleanPath.length > 0 &&
      candidate.startsWith(DIST_DIR + path.sep) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      res.sendFile(candidate);
      return;
    }
    res.setHeader('Cache-Control', offlineHeaders.htmlCacheControl);
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
} else {
  app.get('*', (_req, res) => {
    res.status(503).send('Production bundle not built yet. Run "npm run build" or "./run.sh".');
  });
}

const server = app.listen(PORT, HOST, () => {
  console.log(`Dispatchline production server listening on http://${HOST}:${PORT}`);
});

function shutdown(): void {
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
