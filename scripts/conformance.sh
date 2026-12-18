#!/usr/bin/env bash
# scripts/conformance.sh — cross-pipeline Bedrock conformance (plan T8).
#
# Compiles a pinned example .bbmodel with the pure-Rust bbtool pipeline and
# feeds the exact emitted .geo.json/.animation.json to the independent
# Python mobkit Bedrock validator. The two pipelines must agree on the
# Bedrock contract or this fails.
#
# Usage: bash scripts/conformance.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export PATH="${HOME}/.local/rust/bin:${PATH}"

MODEL="${1:-examples/forest_fox.bbmodel}"
STEM="$(basename "$MODEL" .bbmodel)"

echo "== conformance: $MODEL (bbtool rust → mobkit python) =="

if [ ! -x bbtool/target/release/bbtool ]; then
  echo "-- building bbtool (release, offline) --"
  cargo build --manifest-path bbtool/Cargo.toml --release --offline
fi

TMP="$(mktemp -d -t conformance.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

./bbtool/target/release/bbtool geo "$MODEL" -o "$TMP/"

GEO="$TMP/$STEM.geo.json"
ANIM="$TMP/$STEM.animation.json"
[ -f "$GEO" ] || { echo "FAIL: bbtool did not emit $GEO"; exit 1; }
[ -f "$ANIM" ] || { echo "FAIL: bbtool did not emit $ANIM"; exit 1; }

echo "-- mobkit/validate_bedrock.py --"
if python3 mobkit/validate_bedrock.py "$GEO" "$ANIM"; then
  echo "CONFORMANCE PASS: rust bbtool output accepted by python mobkit validator"
else
  echo "CONFORMANCE FAIL: mobkit rejected bbtool output"
  exit 1
fi
