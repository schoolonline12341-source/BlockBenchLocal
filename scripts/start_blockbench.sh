#!/usr/bin/env bash
# Headless Linux startup script (BlockBench_MCP_Guide Section 11.1)
# Starts Xvfb + pinned Blockbench 5.2.2 with SwiftShader WebGL and CDP port 9222.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export DISPLAY="${DISPLAY:-:99}"
CDP_PORT="${CDP_PORT:-9222}"
DATA_DIR="${BB_DATA_DIR:-$ROOT_DIR/blockbench-portable-data}"
PLUGIN_VARIANT="${BB_PLUGIN_VARIANT:-base}" # "base" (75 tools) or "guide" (59 tools HTTP :39741)

mkdir -p "$DATA_DIR/plugins" /tmp/bb-logs

if [ "$PLUGIN_VARIANT" = "guide" ]; then
  cp "$ROOT_DIR/bundles/blockbench_mcp_guide.js" "$DATA_DIR/plugins/blockbench_mcp.js"
else
  cp "$ROOT_DIR/bundles/blockbench_mcp.js" "$DATA_DIR/plugins/blockbench_mcp.js"
fi
printf '{"blockbench_mcp":{"fs":true,"net":true,"os":true,"process":true,"child_process":true}}\n' > "$DATA_DIR/plugin_permissions.json"

if ! pgrep -f "Xvfb ${DISPLAY}" >/dev/null 2>&1; then
  Xvfb "$DISPLAY" -screen 0 1280x800x24 -ac +extension GLX +render -noreset >/tmp/bb-logs/xvfb.log 2>&1 &
  sleep 1
fi

BB_BIN="${BB_BIN:-}"
if [ -z "$BB_BIN" ]; then
  if [ -x "$ROOT_DIR/blockbench-desktop-bin/Blockbench_5.2.2.AppImage" ]; then
    BB_BIN="$ROOT_DIR/blockbench-desktop-bin/Blockbench_5.2.2.AppImage --appimage-extract-and-run"
  elif command -v blockbench >/dev/null 2>&1; then
    BB_BIN="blockbench"
  else
    echo "Blockbench binary not found. Run ./scripts/install_pinned_blockbench.sh or use ./start_studio.sh!" >&2
    exit 1
  fi
fi

export ELECTRON_DISABLE_UPDATER=1
# shellcheck disable=SC2086
nohup $BB_BIN \
  --no-sandbox \
  --disable-gpu \
  --use-gl=angle \
  --use-angle=swiftshader \
  --enable-webgl \
  --ignore-gpu-blocklist \
  --user-data-dir="$DATA_DIR" \
  --remote-debugging-port="$CDP_PORT" \
  >/tmp/bb-logs/blockbench.log 2>&1 &

echo "Started headless Blockbench 5.2.2 on DISPLAY=$DISPLAY (CDP port $CDP_PORT, variant=$PLUGIN_VARIANT)"
