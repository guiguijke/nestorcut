#!/usr/bin/env bash
# Rebuilds the browser WASM geometry bundle (import+preprocess+export+report)
# and installs it under public/geometry/ (servi par l'app à /geometry/*,
# flag-gaté PR4). Même toolchain que le moteur : wasm-bindgen-cli épinglé à
# la version du crate wasm-bindgen dans Cargo.lock (J-063), wasm-opt binaryen.
#
#   bash workers/geometry/build-wasm.sh
set -euo pipefail
cd "$(dirname "$0")"

WB_VERSION=$(awk '/^name = "wasm-bindgen"$/{getline; gsub(/"/, "", $3); print $3; exit}' Cargo.lock)
echo "wasm-bindgen crate = $WB_VERSION"

# Preserve Cargo's flag precedence. Encoded flags keep paths with spaces intact.
sep=$'\x1f'
flags=${CARGO_ENCODED_RUSTFLAGS-}
add_flag() { flags="${flags:+$flags$sep}$1"; }
if [[ -z ${CARGO_ENCODED_RUSTFLAGS+x} ]]; then
    plain=${RUSTFLAGS-${CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS-${CARGO_BUILD_RUSTFLAGS-}}}
    set -f
    for flag in $plain; do add_flag "$flag"; done
    set +f
fi

# rustc matches paths textually. The last matching prefix wins.
remap() {
    local src=$1 dest=$2
    [[ -n "$src" ]] || return 0
    case "$OSTYPE" in
        msys*|cygwin*)
            local native mixed
            native=$(cygpath -aw "$src")
            mixed=$(cygpath -am "$src")
            add_flag "--remap-path-prefix=$native=$dest"
            add_flag "--remap-path-prefix=$mixed=$dest"
            ;;
        *)
            add_flag "--remap-path-prefix=$src=$dest"
            if [[ -d "$src" ]]; then
                local physical
                physical=$(cd "$src" && pwd -P)
                if [[ "$physical" != "$src" ]]; then
                    add_flag "--remap-path-prefix=$physical=$dest"
                fi
            fi
            ;;
    esac
}
remap "${HOME:-}" /home/build
remap "${USERPROFILE:-}" /home/build
remap "${CARGO_HOME:-}" /home/build/.cargo
remap "${RUSTUP_HOME:-}" /home/build/.rustup
remap "$(cd ../.. && pwd)" /home/build/src

# Keep Git Bash from converting the replacement paths for native Cargo.
excl=${MSYS2_ENV_CONV_EXCL:-}
if [[ "$excl" != "*" ]]; then excl="${excl:+$excl;}CARGO_ENCODED_RUSTFLAGS"; fi
MSYS2_ENV_CONV_EXCL="$excl" \
CARGO_ENCODED_RUSTFLAGS="$flags" \
cargo build --release --target wasm32-unknown-unknown -p nest-geometry-wasm

OUT=../../public/geometry
mkdir -p "$OUT"
wasm-bindgen --target web --out-dir "$OUT" --out-name nest_geometry \
    target/wasm32-unknown-unknown/release/nest_geometry_wasm.wasm
if command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt -O3 --strip-debug --strip-dwarf --strip-producers \
        -o "$OUT/nest_geometry_bg.wasm" "$OUT/nest_geometry_bg.wasm"
else
    echo "wasm-opt absent (binaire non optimisé — ok pour le diff, pas pour la prod)"
fi

RAW=$(stat -c %s "$OUT/nest_geometry_bg.wasm" 2>/dev/null || stat -f %z "$OUT/nest_geometry_bg.wasm")
GZ=$(gzip -9 -c "$OUT/nest_geometry_bg.wasm" | wc -c)
echo "installed: $OUT/nest_geometry_bg.wasm raw=$RAW gzip=$GZ"
