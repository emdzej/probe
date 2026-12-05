/* WASM export surface for the BEST/2 module (docs/native-abi.md section 6). Flat scalars and
 * (ptr,len) buffers only; structs never cross the boundary. The host (JS) is always async: it
 * services every PROBE_WAIT_* itself, so this module needs no imports besides libc's WASI stubs. */
#include <stdlib.h>
#include "probe/ediabas.h"

#define EXPORT(n) __attribute__((export_name(n)))

EXPORT("probe_wasm_ediabas_new") probe_ediabas_t *wasm_ediabas_new(uint32_t caps) {
    probe_ediabas_host_t h = {0};
    h.async = 1;
    h.caps = caps;
    return probe_ediabas_new(&h);
}

/* Everything else is the C API itself, exported by name from the link line (see build.sh). */
EXPORT("probe_wasm_alloc") void *wasm_alloc(size_t n) { return malloc(n); }
EXPORT("probe_wasm_free") void wasm_free(void *p) { free(p); }
