#!/bin/sh
# Builds probe-ediabas.wasm and probe-inpa.wasm from the VM submodules (native/ediabas = ediabasx-embedded,
# native/inpa = inpax-embedded), one module per VM.
# Needs: llvm (clang + wasm-ld) and wasi-libc + wasi-runtimes (brew install wasi-libc wasi-runtimes).
# Usage: native/wasm/build.sh [outdir]      (default: native/wasm/dist)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
native=$(dirname "$here")
out=${1:-$here/dist}
CLANG=${CLANG:-$(brew --prefix llvm 2>/dev/null)/bin/clang}
SYSROOT=${SYSROOT:-/opt/homebrew/share/wasi-sysroot}
TARGET=wasm32-wasip1
mkdir -p "$out"
CFLAGS="--target=$TARGET --sysroot=$SYSROOT -Os -std=gnu99 -Wno-unused-parameter -Wall -Wextra \
  -I$native/ediabas/include -I$native/inpa/include"
LDFLAGS="-nostartfiles -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all -Wl,--export-memory -Wl,--allow-undefined \
  -Wl,--export=malloc -Wl,--export=free"

exports() { for s in "$@"; do printf ' -Wl,--export=%s' "$s"; done; }

E_API="probe_abi_version probe_ediabas_free probe_ediabas_load_sgbd probe_ediabas_exec probe_ediabas_resume \
  probe_ediabas_set_iface probe_ediabas_set_key_bytes probe_ediabas_set_state probe_ediabas_req_op \
  probe_ediabas_req_arg0 probe_ediabas_req_arg1 probe_ediabas_req_bytes probe_ediabas_req_resp_cap \
  probe_ediabas_req_ms probe_ediabas_req_file_kind probe_ediabas_reply probe_ediabas_reply_file \
  probe_ediabas_export_results probe_ediabas_last_error"
I_API="probe_inpa_free probe_inpa_start probe_inpa_tick probe_inpa_running \
  probe_inpa_job_ecu probe_inpa_job_name probe_inpa_job_params probe_inpa_job_results probe_inpa_reply_job \
  probe_inpa_dialog probe_inpa_reply_dialog probe_inpa_req_ms probe_inpa_reply_time probe_inpa_core \
  ipx_inpa_key ipx_inpa_error ipx_inpa_next ipx_inpa_set_visible ipx_inpa_scroll"

ED=$(ls "$native"/ediabas/src/*.c)
IP=$(ls "$native"/inpa/src/*.c)

echo "probe-ediabas.wasm"
# shellcheck disable=SC2046,SC2086
$CLANG $CFLAGS $LDFLAGS $(exports $E_API) -o "$out/probe-ediabas.wasm" $ED "$here/ediabas_exports.c"
echo "probe-inpa.wasm"
# shellcheck disable=SC2046,SC2086
$CLANG $CFLAGS $LDFLAGS $(exports $I_API) -o "$out/probe-inpa.wasm" $IP "$here/inpa_exports.c"
ls -l "$out"/*.wasm
