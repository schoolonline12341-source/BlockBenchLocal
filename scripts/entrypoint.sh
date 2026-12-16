#!/usr/bin/env bash
# Container entrypoint: supports both Headless Xvfb Desktop mode (when Blockbench binary + Xvfb exist)
# and Self-Hosted Frozen Blockbench 5.2.2 Web Studio + Streamable HTTP MCP mode (:8080).
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "${BB_MODE:-studio}" = "headless" ] && command -v Xvfb >/dev/null 2>&1; then
  "$ROOT_DIR/scripts/start_blockbench.sh"
  "$ROOT_DIR/scripts/bootstrap.sh"
fi

exec node "$ROOT_DIR/bundles/mcp-http-server.js"
