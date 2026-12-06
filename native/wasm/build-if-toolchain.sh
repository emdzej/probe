#!/bin/sh
# `pnpm build` entry for native/: build the .wasm modules when the toolchain is present, otherwise say so and succeed
# (the wasm host tests skip when the modules are absent). Set PROBE_REQUIRE_WASM=1 to make a missing toolchain fatal.
here=$(cd "$(dirname "$0")" && pwd)
CLANG=${CLANG:-$(brew --prefix llvm 2>/dev/null)/bin/clang}
SYSROOT=${SYSROOT:-/opt/homebrew/share/wasi-sysroot}
native=$(dirname "$here")
if [ ! -f "$native/ediabas/src/vm.c" ] || [ ! -f "$native/inpa/src/vm.c" ]; then
  echo "probe-native: VM submodules missing; run: git submodule update --init" >&2
  exit 1
fi
if [ -x "$CLANG" ] && [ -d "$SYSROOT" ]; then
  CLANG=$CLANG SYSROOT=$SYSROOT exec sh "$here/build.sh"
fi
echo "probe-native: no llvm clang or wasi sysroot (CLANG=$CLANG SYSROOT=$SYSROOT); skipping .wasm build" >&2
[ "${PROBE_REQUIRE_WASM:-0}" = 1 ] && exit 1
exit 0
