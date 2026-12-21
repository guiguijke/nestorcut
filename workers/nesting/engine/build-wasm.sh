#!/usr/bin/env bash
# Rebuilds the browser WASM artifact of the nesting engine and installs it
# under public/engine/ (served by the app at /engine/*, flag-gated Phase 2).
#
# Prereqs: rustup target wasm32-unknown-unknown, wasm-bindgen-cli (version
# matching the wasm-bindgen crate in Cargo.lock), binaryen's wasm-opt.
#
#   bash workers/nesting/engine/build-wasm.sh
set -euo pipefail
cd "$(dirname "$0")"

check_version() {
    local actual
    actual=$("$1" --version)
    if [[ "$actual" != "$2" && "$actual" != "$2 "* ]]; then
        echo "Expected $2, got $actual" >&2
        exit 1
    fi
}
check_version rustc "rustc 1.94.1"
check_version wasm-bindgen "wasm-bindgen 0.2.126"
check_version wasm-opt "wasm-opt version 132"

cargo build --locked --release --target wasm32-unknown-unknown -p nest-wasm

OUT=../../../public/engine
mkdir -p "$OUT"
wasm-bindgen --target web --out-dir "$OUT" --out-name nest_wasm \
    "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/nest_wasm.wasm"
wasm-opt -O3 --strip-debug --strip-dwarf --strip-producers \
    -o "$OUT/nest_wasm_bg.wasm" "$OUT/nest_wasm_bg.wasm"

RAW=$(stat -c %s "$OUT/nest_wasm_bg.wasm" 2>/dev/null || stat -f %z "$OUT/nest_wasm_bg.wasm")
GZ=$(gzip -9 -c "$OUT/nest_wasm_bg.wasm" | wc -c)
echo "installed: $OUT/nest_wasm_bg.wasm raw=$RAW gzip=$GZ"
