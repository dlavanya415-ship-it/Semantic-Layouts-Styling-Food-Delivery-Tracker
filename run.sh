#!/usr/bin/env bash
set -euo pipefail

# One-command production launch script for Dispatchline Food Delivery Tracker.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

PORT="${PORT:-3000}"
HOST="${HOST:-0.0.0.0}"

echo "=== Dispatchline Production Launch ==="

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 20) is required." >&2
  exit 1
fi

if [ ! -d "node_modules" ]; then
  echo "Installing dependencies..."
  npm ci
fi

if [ ! -f "config/tracker-config.json" ]; then
  echo "Error: Missing required config/tracker-config.json." >&2
  exit 1
fi

echo "1/4 Type-checking..."
npm run lint

echo "2/4 Running automated test suite..."
npm test

echo "3/4 Running security check..."
npm run security:check

echo "4/4 Building production bundle..."
npm run build

echo "Launching production server on http://${HOST}:${PORT}..."
exec env PORT="$PORT" HOST="$HOST" npm run start
