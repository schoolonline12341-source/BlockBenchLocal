#!/usr/bin/env bash
set -euo pipefail

BIN="${1:-./target/release/bbtool}"
mkdir -p /tmp/bbtool-ci

# 1. Validate, compile (geo), and cross-check ALL 9 .bbmodel files
for m in ../output/mobs/*.bbmodel ../examples/*.bbmodel; do
  stem="$(basename "$m" .bbmodel)"
  sub="/tmp/bbtool-ci/${stem}"
  echo "=== E2E: $m -> $sub ==="
  "$BIN" validate "$m" --json >/dev/null
  "$BIN" geo "$m" -o "$sub"
  "$BIN" check "${sub}/${stem}.geo.json"
  python3 ../mobkit/validate_bedrock.py "${sub}/${stem}.geo.json"
  if [ -f "${sub}/${stem}.animation.json" ]; then
    "$BIN" check "${sub}/${stem}.animation.json"
    python3 ../mobkit/validate_bedrock.py "${sub}/${stem}.animation.json"
  fi
done

# 2. Package both a mobkit model AND bare-identifier forest_fox.bbmodel into .mcaddon
for pair in "../output/mobs/frost_golem.bbmodel:ci_golem:CI Frost Golem" "../examples/forest_fox.bbmodel:forest_fox:Forest Fox"; do
  IFS=":" read -r src id name <<< "$pair"
  out_addon="/tmp/bbtool-ci/${id}.mcaddon"
  "$BIN" pack "$src" --id "$id" --name "$name" --seed ci-v1 -o "$out_addon"
  "$BIN" check "$out_addon"
  python3 ../mobkit/check_addon.py "$out_addon"
done

for a in ../output/addons/*.mcaddon; do
  "$BIN" check "$a"
done

# 3. Usecheck F2: [0,0,0] cube in exported .geo.json MUST fail bbtool check
python3 - <<'PY'
import json
with open("/tmp/bbtool-ci/frost_golem/frost_golem.geo.json", "r", encoding="utf-8") as fh:
    doc = json.load(fh)
for bone in doc["minecraft:geometry"][0]["bones"]:
    if bone.get("cubes"):
        bone["cubes"][0]["size"] = [0, 0, 0]
        break
with open("/tmp/bbtool-ci/bad_zero_cube.geo.json", "w", encoding="utf-8") as fh:
    json.dump(doc, fh)
PY

if "$BIN" check /tmp/bbtool-ci/bad_zero_cube.geo.json; then
  echo "ERROR: bbtool check passed [0,0,0] cube!"
  exit 1
fi
echo "[PASS] F2: bbtool check rejected [0,0,0] cube"

# 4. Usecheck F4: repack reports overwrote_existing=true; --no-clobber refuses overwrite
repack_json="$("$BIN" pack ../examples/forest_fox.bbmodel --id forest_fox --seed ci-v1 -o /tmp/bbtool-ci/forest_fox.mcaddon --json)"
echo "$repack_json" | grep -q '"overwrote_existing": true'
if "$BIN" pack ../examples/forest_fox.bbmodel --id forest_fox --seed ci-v1 -o /tmp/bbtool-ci/forest_fox.mcaddon --no-clobber; then
  echo "ERROR: bbtool pack --no-clobber allowed overwrite!"
  exit 1
fi
echo "[PASS] F4: bbtool pack reported overwrote_existing and honoured --no-clobber"

# 5. Usecheck F5: flat 1-color 128x64 PNG emits non-fatal warning in bbtool check --json
python3 - <<'PY'
import struct
import zlib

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
with open("/tmp/bbtool-ci/flat_128x64.png", "wb") as fh:
    fh.write(png)
PY

flat_json="$("$BIN" check /tmp/bbtool-ci/flat_128x64.png --json)"
echo "$flat_json" | grep -q '"ok": true'
echo "$flat_json" | grep -q '1 distinct color'
echo "[PASS] F5: bbtool check emitted non-fatal flat-texture warning"
