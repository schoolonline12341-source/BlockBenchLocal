#!/usr/bin/env bash
set -euo pipefail

ORIG_PWD="$(pwd)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Resolve bbtool binary regardless of current working directory (Recheck-3 N4)
if [ $# -ge 1 ] && [ -n "$1" ]; then
  if [[ "$1" = /* ]]; then
    BIN="$1"
  elif [ -x "${ORIG_PWD}/$1" ]; then
    BIN="${ORIG_PWD}/$1"
  else
    BIN="$1"
  fi
elif [ -x "${REPO_ROOT}/bbtool/target/release/bbtool" ]; then
  BIN="${REPO_ROOT}/bbtool/target/release/bbtool"
elif [ -x "${REPO_ROOT}/bbtool/target/debug/bbtool" ]; then
  BIN="${REPO_ROOT}/bbtool/target/debug/bbtool"
else
  echo "ERROR: bbtool binary not found. Build it first with: (cd bbtool && cargo build --release --offline)" >&2
  exit 2
fi

# Unique per-run scratch directory cleaned up on exit (Recheck-4 F1)
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/bbtool-ci.XXXXXX")"
cleanup() {
  if [ -n "${WORK_DIR:-}" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

# 1. Validate, compile (geo), and cross-check ALL 9 .bbmodel files
for m in "${REPO_ROOT}"/output/mobs/*.bbmodel "${REPO_ROOT}"/examples/*.bbmodel; do
  stem="$(basename "$m" .bbmodel)"
  sub="${WORK_DIR}/${stem}"
  echo "=== E2E: $m -> $sub ==="
  "$BIN" validate "$m" --json >/dev/null
  "$BIN" geo "$m" -o "$sub"
  "$BIN" check "${sub}/${stem}.geo.json"
  python3 "${REPO_ROOT}/mobkit/validate_bedrock.py" "${sub}/${stem}.geo.json"
  if [ -f "${sub}/${stem}.animation.json" ]; then
    "$BIN" check "${sub}/${stem}.animation.json"
    python3 "${REPO_ROOT}/mobkit/validate_bedrock.py" "${sub}/${stem}.animation.json"
  fi
done

# 2. Package both a mobkit model AND bare-identifier forest_fox.bbmodel into .mcaddon
for pair in "${REPO_ROOT}/output/mobs/frost_golem.bbmodel:ci_golem:CI Frost Golem" "${REPO_ROOT}/examples/forest_fox.bbmodel:forest_fox:Forest Fox"; do
  IFS=":" read -r src id name <<< "$pair"
  out_addon="${WORK_DIR}/${id}.mcaddon"
  "$BIN" pack "$src" --id "$id" --name "$name" --seed ci-v1 -o "$out_addon"
  "$BIN" check "$out_addon"
  python3 "${REPO_ROOT}/mobkit/check_addon.py" "$out_addon"
done

for a in "${REPO_ROOT}"/output/addons/*.mcaddon; do
  "$BIN" check "$a"
done

# 3. Usecheck F2: [0,0,0] cube in exported .geo.json MUST fail bbtool check
python3 - "$WORK_DIR" <<'PY'
import json
import os
import sys

work_dir = sys.argv[1]
src_geo = os.path.join(work_dir, "frost_golem", "frost_golem.geo.json")
dst_geo = os.path.join(work_dir, "bad_zero_cube.geo.json")
with open(src_geo, "r", encoding="utf-8") as fh:
    doc = json.load(fh)
for bone in doc["minecraft:geometry"][0]["bones"]:
    if bone.get("cubes"):
        bone["cubes"][0]["size"] = [0, 0, 0]
        break
with open(dst_geo, "w", encoding="utf-8") as fh:
    json.dump(doc, fh)
PY

if "$BIN" check "${WORK_DIR}/bad_zero_cube.geo.json"; then
  echo "ERROR: bbtool check passed [0,0,0] cube!"
  exit 1
fi
echo "[PASS] F2: bbtool check rejected [0,0,0] cube"

# 4. Usecheck F4: repack reports overwrote_existing=true; --no-clobber refuses overwrite
repack_json="$("$BIN" pack "${REPO_ROOT}/examples/forest_fox.bbmodel" --id forest_fox --seed ci-v1 -o "${WORK_DIR}/forest_fox.mcaddon" --json)"
echo "$repack_json" | grep -q '"overwrote_existing": true'
if "$BIN" pack "${REPO_ROOT}/examples/forest_fox.bbmodel" --id forest_fox --seed ci-v1 -o "${WORK_DIR}/forest_fox.mcaddon" --no-clobber; then
  echo "ERROR: bbtool pack --no-clobber allowed overwrite!"
  exit 1
fi
echo "[PASS] F4: bbtool pack reported overwrote_existing and honoured --no-clobber"

# 5. Usecheck F5: flat 1-color 128x64 PNG emits non-fatal warning in bbtool check --json
python3 - "$WORK_DIR" <<'PY'
import os
import struct
import sys
import zlib

work_dir = sys.argv[1]

def chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

row = bytes([0] + [138, 138, 138, 255] * 128)
png = (
    b"\x89PNG\r\n\x1a\n"
    + chunk(b"IHDR", struct.pack(">IIBBBBB", 128, 64, 8, 6, 0, 0, 0))
    + chunk(b"IDAT", zlib.compress(row * 64))
    + chunk(b"IEND", b"")
)
with open(os.path.join(work_dir, "flat_128x64.png"), "wb") as fh:
    fh.write(png)
PY

flat_json="$("$BIN" check "${WORK_DIR}/flat_128x64.png" --json)"
echo "$flat_json" | grep -q '"ok": true'
echo "$flat_json" | grep -q '1 distinct color'
echo "[PASS] F5: bbtool check emitted non-fatal flat-texture warning"

# 6. Recheck-3 Step #3: Full headless `paint_faces` -> .bbmodel -> bbtool pack -> bbtool check (0 warnings!)
PAINT_STEPS="${WORK_DIR}/paint_faces_steps.json"
PAINT_STATE="${WORK_DIR}/paint_session.json"
PAINT_BBMODEL="${WORK_DIR}/painted_golem.bbmodel"
PAINT_ADDON="${WORK_DIR}/painted_golem.mcaddon"

cat > "$PAINT_STEPS" <<EOF
[
  {
    "tool": "create_project",
    "args": { "name": "painted_golem", "format": "bedrock", "texture_width": 64, "texture_height": 64 }
  },
  {
    "tool": "add_groups",
    "args": {
      "groups": [
        { "name": "root", "origin": [0, 0, 0] },
        { "name": "body", "parent": "root", "origin": [0, 0, 0] },
        { "name": "head", "parent": "body", "origin": [0, 10, 0] }
      ]
    }
  },
  {
    "tool": "add_cubes",
    "args": {
      "cubes": [
        { "name": "torso", "parent": "body", "from": [-5, 0, -3], "to": [5, 10, 3] },
        { "name": "skull", "parent": "head", "from": [-4, 10, -4], "to": [4, 17, 4] }
      ]
    }
  },
  {
    "tool": "generate_texture_template",
    "args": { "name": "painted_golem_skin", "rearrange_uv": true }
  },
  {
    "tool": "paint_faces",
    "args": {
      "targets": [
        { "element": "torso", "faces": "all", "color": "#4a5568" },
        { "element": "torso", "faces": ["north"], "color": "#ecc94b" },
        { "element": "skull", "faces": "all", "color": "#718096" },
        { "element": "skull", "faces": ["north"], "color": "#63b3ed" }
      ]
    }
  },
  {
    "tool": "paint_texture",
    "args": {
      "ops": [
        {
          "type": "gradient",
          "target": { "element": "torso", "faces": ["east", "west", "south"] },
          "stops": [
            { "at": 0.0, "color": "#718096" },
            { "at": 1.0, "color": "#2d3748" }
          ]
        },
        {
          "type": "noise",
          "target": { "element": "skull", "face": "up" },
          "color": "#a0aec0",
          "color2": "#4a5568",
          "density": 0.3,
          "seed": 42
        }
      ]
    }
  },
  {
    "tool": "create_animation",
    "args": { "name": "idle", "length": 1.5, "loop": "loop" }
  },
  {
    "tool": "set_keyframes",
    "args": {
      "animation": "idle",
      "bones": [
        {
          "bone": "head",
          "channel": "rotation",
          "keyframes": [
            { "time": 0.0, "values": [0, -5, 0] },
            { "time": 1.5, "values": [0, 5, 0] }
          ]
        }
      ]
    }
  },
  {
    "tool": "project_file",
    "args": { "action": "save", "path": "${PAINT_BBMODEL}" }
  }
]
EOF

BB_BRIDGE_PORT=19399 node "${REPO_ROOT}/scripts/call-tool.mjs" --headless --state "$PAINT_STATE" --batch "$PAINT_STEPS" >/dev/null
"$BIN" validate "$PAINT_BBMODEL" --json >/dev/null
"$BIN" pack "$PAINT_BBMODEL" --id painted_golem --name "Painted Golem" --seed e2e-paint -o "$PAINT_ADDON"
painted_check="$("$BIN" check "$PAINT_ADDON" --json)"
python3 - "$painted_check" <<'PY'
import json
import sys

rep = json.loads(sys.argv[1])
assert rep["ok"] is True, f"expected ok=true, got {rep}"
assert rep["warnings"] == [], f"expected zero flat-texture warnings after paint_faces, got {rep['warnings']}"
PY
py_check_out="$(python3 "${REPO_ROOT}/mobkit/check_addon.py" "$PAINT_ADDON")"
if echo "$py_check_out" | grep -q '\[WARN\]'; then
  echo "ERROR: check_addon.py emitted unexpected warning after paint_faces: $py_check_out"
  exit 1
fi
echo "[PASS] Recheck-3 Step #3: paint_faces -> .bbmodel -> bbtool pack -> bbtool check passed with 0 warnings"
