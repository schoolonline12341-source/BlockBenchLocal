#!/usr/bin/env bash
# Waits for Blockbench CDP on :9222, runs cdp/bootstrap.js, and verifies MCP readiness.
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CDP_PORT="${CDP_PORT:-9222}"

for _ in $(seq 1 40); do
  if curl -sf "http://127.0.0.1:${CDP_PORT}/json/list" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

node "$ROOT_DIR/cdp/bootstrap.js"
