#!/usr/bin/env bash
# Multi-instance Headless Blockbench 5.2.2 Launcher (BlockBench_MCP_Guide Section 22)
# Usage: ./instances/start_instance.sh <slot: 0..9>
set -euo pipefail

SLOT="${1:-0}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DISP_NUM=$((99 + SLOT))
CDP_PORT=$((9222 + SLOT))
BRIDGE_PORT=$((8188 + SLOT))
HTTP_PORT=$((8080 + SLOT))
DATA_DIR="$ROOT_DIR/blockbench-portable-data/instance-${SLOT}"

export DISPLAY=":${DISP_NUM}"
export CDP_PORT
export BB_BRIDGE_PORT="$BRIDGE_PORT"
export PORT="$HTTP_PORT"
export BB_DATA_DIR="$DATA_DIR"

echo "Starting BlockBenchLocal Slot #${SLOT} (DISPLAY=${DISPLAY}, CDP=:${CDP_PORT}, Bridge=:${BRIDGE_PORT}, HTTP=:${HTTP_PORT})"
"$ROOT_DIR/scripts/start_blockbench.sh"
node "$ROOT_DIR/instances/bootstrap_instance.js" "$SLOT"
