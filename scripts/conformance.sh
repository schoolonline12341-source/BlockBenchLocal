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

if [ $# -ge 1 ]; then
  MODELS=("$1")
else
  MODELS=(examples/*.bbmodel)
fi

if [ ! -x bbtool/target/release/bbtool ]; then
  echo "-- building bbtool (release, offline) --"
  cargo build --manifest-path bbtool/Cargo.toml --release --offline
fi

TMP="$(mktemp -d -t conformance.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

FAILS=0
for MODEL in "${MODELS[@]}"; do
  STEM="$(basename "$MODEL" .bbmodel)"
  echo "== conformance: $MODEL (bbtool rust → mobkit python) =="
  OUT="$TMP/$STEM"
  mkdir -p "$OUT"
  ./bbtool/target/release/bbtool geo "$MODEL" -o "$OUT/" || { FAILS=$((FAILS+1)); continue; }
  GEO="$OUT/$STEM.geo.json"
  ANIM="$OUT/$STEM.animation.json"
  [ -f "$GEO" ] || { echo "FAIL: bbtool did not emit $GEO"; FAILS=$((FAILS+1)); continue; }
  [ -f "$ANIM" ] || { echo "FAIL: bbtool did not emit $ANIM"; FAILS=$((FAILS+1)); continue; }
  if python3 mobkit/validate_bedrock.py "$GEO" "$ANIM"; then
    echo "PASS $STEM"
  else
    echo "FAIL $STEM: mobkit rejected bbtool output"
    FAILS=$((FAILS+1))
  fi
done

if [ "$FAILS" -eq 0 ]; then
  echo "CONFORMANCE PASS: ${#MODELS[@]} fixture(s) accepted by python mobkit validator"
else
  echo "CONFORMANCE FAIL: $FAILS fixture(s) rejected"
  exit 1
fi
