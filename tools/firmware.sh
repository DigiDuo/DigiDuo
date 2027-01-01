#!/bin/sh
# Run from the DigiDuo source root after preparing vendor as in BUILD.md.
# This script writes local artifacts only. It never sends anything to a device.
set -eu
# Keep the macOS host linker separate from the m68k linker on PATH.
if [ "$(uname -s)-$(uname -m)" = Darwin-arm64 ] && [ -z "${CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER:-}" ]; then
  mkdir -p .work
  cat > .work/host-link <<'LINK'
#!/bin/sh
export PATH=/usr/bin:/bin
exec /usr/bin/clang -fuse-ld=/usr/bin/ld "$@"
LINK
  chmod +x .work/host-link
  export CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER="$PWD/.work/host-link"
fi
node --input-type=module -e "import {splash} from './tools/splash.mjs'; splash('vendor', true)"
cd vendor
pk=dist/patchkit/patchkit
out=out/digiduo
mkdir -p "$out/modules" "$out/services" "$out/ports" "$out/TKT"
"$pk" build --tree runtime
"$pk" build core/services/machines core/services/samples
"$pk" apply --firmware firmware/Digitakt_II_OS1.17.syx --modules core/introblank,core/rows,core/dyndsp,core/dynfx,core/ui,core/health,core/input,core/sample-pool,core/usb-bulk,core/usb-bulk-audio,core/plusdrive-write,core/sdhc-large,core/plock-class-step,core/direct-jump,core/voice-pool -o "$out/DigiDuo.syx"
mv "$out/DigiDuo.dksp" "$out/system.dksp"
"$pk" port build --device dt2 --version 1.17 --out "$out/ports"
for service in machines samples; do
  "$pk" pack "core/services/$service" --device dt2 -o "$out/services/$service.dks"
done
for machine in fm-tone fm-drum swarmer wavetone xfade; do
  "$pk" pack "tkt/$machine" --device dt2 -o "$out/modules/$machine.dkm"
done
cp out/dsplift/dn2-oscillators.wav "$out/TKT/DN2-OSCILLATORS.wav"
cp out/dsplift/fm-drum.transients.wav "$out/TKT/FM-DRUM-TRANSIENTS.wav"
