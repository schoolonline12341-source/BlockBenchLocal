#!/usr/bin/env bash
# Downloads and verifies official pinned Blockbench v5.2.2 (both SHA-256 and exact byte size)
# using releases/blockbench-5.2.2.lock.json, and pre-installs bundles/blockbench_mcp.js.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCK_FILE="${BB_LOCK_FILE:-$ROOT_DIR/releases/blockbench-5.2.2.lock.json}"
DEST_DIR="${BB_BIN_DIR:-$ROOT_DIR/blockbench-desktop-bin}"
DATA_DIR="${BB_DATA_DIR:-$ROOT_DIR/blockbench-portable-data}"

mkdir -p "$DEST_DIR" "$DATA_DIR/plugins"

OS="$(uname -s)"
ARCH="$(uname -m)"

read_lock() {
  node -e '
    const fs = require("fs");
    const lock = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const item = lock.desktop_artifacts[process.argv[2]];
    if (!item) process.exit(1);
    console.log([item.filename, item.url, item.sha256, item.size_bytes].join("|"));
  ' "$LOCK_FILE" "$1"
}

case "${OS}-${ARCH}" in
  Linux-x86_64) KEY="linux_appimage_x64" ;;
  Darwin-arm64) KEY="darwin_arm64" ;;
  Darwin-x86_64) KEY="darwin_x64" ;;
  *)
    echo "Unsupported binary platform ${OS}-${ARCH}. Use './start_studio.sh' to run Frozen Blockbench 5.2.2 in any browser!" >&2
    exit 1
    ;;
esac

IFS='|' read -r FILENAME URL EXPECTED_SHA EXPECTED_BYTES < <(read_lock "$KEY")
TARGET="$DEST_DIR/$FILENAME"

if [ ! -f "$TARGET" ]; then
  echo "[1/3] Downloading pinned $FILENAME (Blockbench 5.2.2)..."
  curl -fL "$URL" -o "$TARGET"
fi

echo "[2/3] Verifying byte size ($EXPECTED_BYTES bytes) and SHA-256 ($EXPECTED_SHA)..."
ACTUAL_BYTES="$(wc -c < "$TARGET" | tr -d ' ')"
if [ "$ACTUAL_BYTES" != "$EXPECTED_BYTES" ]; then
  rm -f "$TARGET"
  echo "ERROR: Size mismatch! Expected $EXPECTED_BYTES bytes, got $ACTUAL_BYTES" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "$TARGET" | awk '{print $1}')"
else
  ACTUAL_SHA="$(shasum -a 256 "$TARGET" | awk '{print $1}')"
fi

if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  rm -f "$TARGET"
  echo "ERROR: SHA-256 mismatch! Expected $EXPECTED_SHA, got $ACTUAL_SHA" >&2
  exit 1
fi
chmod +x "$TARGET" 2>/dev/null || true

echo "[3/3] Pre-installing MCP plugin into $DATA_DIR/plugins..."
cp "$ROOT_DIR/bundles/blockbench_mcp.js" "$DATA_DIR/plugins/blockbench_mcp.js"
printf '{"blockbench_mcp":{"fs":true,"net":true,"os":true,"process":true,"child_process":true}}\n' > "$DATA_DIR/plugin_permissions.json"

echo "Verified & installed: $TARGET"
