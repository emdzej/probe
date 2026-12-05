/* WASM export surface for the IPO module. File access is the host's, through imports; everything
 * that can wait (jobs, dialogs, delays) is a PROBE_WAIT_* the host services, never an import. */
#include <stdlib.h>
#include "probe/inpa.h"

#define EXPORT(n) __attribute__((export_name(n)))
#define IMPORT(n) __attribute__((import_module("probe"), import_name(n)))

/* The host allocates the buffer with probe_wasm_alloc and returns its pointer (0: no such file). */
IMPORT("read_file") extern uint8_t *host_read_file(const char *path, size_t *len);
IMPORT("exists")    extern int host_exists(const char *path);
IMPORT("now_ms")    extern uint32_t host_now_ms(void);
IMPORT("clock")     extern void host_clock(int *tm6);
IMPORT("log")       extern void host_log(const char *msg);
IMPORT("changed")   extern void host_changed(void);

static uint8_t *h_read(void *c, const char *p, size_t *l) { (void)c; return host_read_file(p, l); }
static int h_exists(void *c, const char *p) { (void)c; return host_exists(p); }
static uint32_t h_now(void *c) { (void)c; return host_now_ms(); }
static void h_clock(void *c, int tm[6]) { (void)c; host_clock(tm); }
static void h_log(void *c, const char *m) { (void)c; host_log(m); }
static void h_changed(void *c) { (void)c; host_changed(); }

static const probe_inpa_host_t HOST = { NULL, h_read, h_exists, h_now, h_clock, h_log, h_changed };

EXPORT("probe_wasm_inpa_new") probe_inpa_t *wasm_inpa_new(const char *root, const char *ecu_path,
                                                          const char *iface, const char *ini_path) {
    ipx_inpa_config_t cfg = { root, ecu_path, iface, ini_path };
    return probe_inpa_new(&HOST, &cfg);
}
EXPORT("probe_wasm_abi_version") uint32_t wasm_abi_version(void) { return PROBE_ABI_VERSION; }
EXPORT("probe_wasm_alloc") void *wasm_alloc(size_t n) { return malloc(n); }
EXPORT("probe_wasm_free") void wasm_free(void *p) { free(p); }
