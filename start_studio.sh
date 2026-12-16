#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js v18+ is required. Install it from https://nodejs.org/ first." >&2
  exit 1
fi

PORT="${PORT:-8080}"
URL="http://127.0.0.1:${PORT}/"

echo "================================================================"
echo "  BlockBenchLocal — Frozen Blockbench 5.2.2 Studio + MCP Hub"
echo "  Studio URL   : ${URL}"
echo "  Setup & Docs : http://127.0.0.1:${PORT}/dashboard"
echo "  HTTP MCP URL : http://127.0.0.1:${PORT}/mcp"
echo "================================================================"

if [ "${NO_BROWSER:-0}" != "1" ]; then
  (sleep 1.2 && (
    if command -v open >/dev/null 2>&1; then open "$URL" >/dev/null 2>&1 || true
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true
    fi
  )) &
fi

exec node "$ROOT_DIR/bundles/mcp-http-server.js"
