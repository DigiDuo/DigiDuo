#!/bin/sh
# Use just the dependency-free virtual CPU. The normal emulator and
# instrument models do not enter the browser distribution.
set -eu
core="${1:?path to digikit source required}/packages/emulator/coldfire/src"
out="${2:?output folder required}"
mkdir -p "$out"
compile_rust() {
  rustc --target wasm32-unknown-unknown --edition=2024 -C opt-level=3 \
    -C panic=abort -C codegen-units=1 -C strip=symbols \
    --remap-path-prefix="$core=coldfire" --remap-path-prefix="$PWD=." "$@"
}
compile_rust --crate-name coldfire --crate-type rlib "$core/lib.rs" -o "$out/libcoldfire.rlib"
compile_rust --crate-name oled --crate-type cdylib --extern "coldfire=$out/libcoldfire.rlib" \
  -C lto=fat src/oled.rs -o "$out/oled.wasm"
compile_rust --crate-name dksample --crate-type cdylib -C lto=fat \
  --remap-path-prefix="$1/packages/dksample=dksample" "$1/packages/dksample/src/lib.rs" -o "$out/dksample.wasm"
