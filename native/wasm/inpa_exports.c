/* WASM export surface for the IPO module. File access is the host's, through imports; everything
 * that can wait (jobs, dialogs, delays) is a PROBE_WAIT_* the host services, never an import. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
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

/* ---- UI and dialog state for the host, as JSON (everything but the cell grid, which is read in place) ---- */

typedef struct { char *b; size_t n, cap; } sb_t;

static void sb_put(sb_t *s, const char *t, size_t n) {
  if (s->n + n + 1 > s->cap) {
    size_t c = s->cap ? s->cap : 1024;
    while (c < s->n + n + 1) c *= 2;
    char *p = (char *)realloc(s->b, c);
    if (!p) return;
    s->b = p, s->cap = c;
  }
  memcpy(s->b + s->n, t, n), s->n += n, s->b[s->n] = 0;
}
static void sb_f(sb_t *s, const char *fmt, ...) {
  char t[128];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(t, sizeof t, fmt, ap);
  va_end(ap);
  if (n > 0) sb_put(s, t, (size_t)(n < (int)sizeof t ? n : (int)sizeof t - 1));
}
/* A CP1252 string as a JSON string: ASCII as is, everything else \u00XX (the host maps Latin-1/CP1252). */
static void sb_str(sb_t *s, const char *t, size_t len) {
  sb_put(s, "\"", 1);
  for (size_t i = 0; i < len; i++) {
    unsigned char c = (unsigned char)t[i];
    if (c == '"' || c == '\\') { char e[2] = { '\\', (char)c }; sb_put(s, e, 2); }
    else if (c < 0x20 || c >= 0x7f) sb_f(s, "\\u%04x", c);
    else sb_put(s, (const char *)&c, 1);
  }
  sb_put(s, "\"", 1);
}
static void sb_cs(sb_t *s, const char *t) { sb_str(s, t ? t : "", t ? strlen(t) : 0); }
static void sb_num(sb_t *s, double d) { if (d != d || d - d != 0) sb_put(s, "null", 4); else sb_f(s, "%.17g", d); }

EXPORT("probe_wasm_ui_rows") int wasm_ui_rows(void) { return IPX_ROWS; }
EXPORT("probe_wasm_ui_cols") int wasm_ui_cols(void) { return IPX_COLS; }
EXPORT("probe_wasm_ui_cell_size") int wasm_ui_cell_size(void) { return (int)sizeof(ipx_cell_t); }
/* The grid: rows*cols cells of {ch, fg, bg, style, id u16 LE}. Valid until the next tick. */
EXPORT("probe_wasm_ui_cells") const void *wasm_ui_cells(probe_inpa_t *p) { return ipx_inpa_ui(probe_inpa_core(p))->cells; }

EXPORT("probe_wasm_ui_json") char *wasm_ui_json(probe_inpa_t *p) {
  const ipx_ui_t *u = ipx_inpa_ui(probe_inpa_core(p));
  sb_t s = { 0 };
  sb_put(&s, "{\"title\":", 9), sb_cs(&s, u->title);
  sb_put(&s, ",\"menuTitle\":", 13), sb_cs(&s, u->menu_title);
  sb_f(&s, ",\"screen\":%d,\"cyclic\":%d,\"menu\":%d,\"version\":%u", u->screen, u->cyclic, u->menu, (unsigned)u->version);
  sb_f(&s, ",\"firstVisible\":%d,\"visibleCount\":%d,\"totalLines\":%d,\"lineBase\":%d,\"inputState\":%d",
       u->first_visible, u->visible_count, u->total_lines, u->line_base, u->input_state);
  sb_put(&s, ",\"items\":[", 10);
  for (int i = 0; i < u->n_items; i++) {
    sb_f(&s, "%s{\"item\":%d,\"enabled\":%d,\"text\":", i ? "," : "", u->items[i].item, u->items[i].enabled);
    sb_cs(&s, u->items[i].text), sb_put(&s, "}", 1);
  }
  sb_put(&s, "],\"analog\":[", 12);
  for (int i = 0; i < u->n_analog; i++) {
    const ipx_analog_t *a = &u->analog[i];
    sb_f(&s, "%s{\"row\":%d,\"col\":%d,\"value\":", i ? "," : "", a->row, a->col);
    sb_num(&s, a->value), sb_put(&s, ",\"min\":", 7), sb_num(&s, a->min), sb_put(&s, ",\"max\":", 7), sb_num(&s, a->max);
    sb_put(&s, ",\"minValid\":", 12), sb_num(&s, a->min_valid), sb_put(&s, ",\"maxValid\":", 12), sb_num(&s, a->max_valid);
    sb_put(&s, ",\"format\":", 10), sb_cs(&s, a->format);
    sb_f(&s, ",\"mode\":%d,\"multi\":%d}", a->mode, a->multi);
  }
  sb_put(&s, "],\"digital\":[", 13);
  for (int i = 0; i < u->n_digital; i++) {
    const ipx_digital_t *d = &u->digital[i];
    sb_f(&s, "%s{\"row\":%d,\"col\":%d,\"value\":%d,\"on\":", i ? "," : "", d->row, d->col, d->value);
    sb_cs(&s, d->on), sb_put(&s, ",\"off\":", 7), sb_cs(&s, d->off), sb_put(&s, "}", 1);
  }
  sb_put(&s, "],\"boxes\":[", 11);
  int nb = 0;
  for (int i = 0; i < IPX_BOXES; i++) {
    const ipx_userbox_t *b = &u->boxes[i];
    if (!b->used) continue;
    sb_f(&s, "%s{\"num\":%d,\"row\":%d,\"col\":%d,\"height\":%d,\"width\":%d,\"fg\":%d,\"bg\":%d,\"title\":",
         nb++ ? "," : "", b->num, b->row, b->col, b->height, b->width, b->fg, b->bg);
    sb_cs(&s, b->title), sb_put(&s, ",\"lines\":[", 10);
    for (int k = 0; k < b->n_lines; k++) {
      sb_f(&s, "%s{\"row\":%d,\"col\":%d,\"fg\":%d,\"bg\":%d,\"text\":", k ? "," : "", b->lines[k].row, b->lines[k].col,
           b->lines[k].fg, b->lines[k].bg);
      sb_cs(&s, b->lines[k].text), sb_put(&s, "}", 1);
    }
    sb_put(&s, "]}", 2);
  }
  sb_put(&s, "]}", 2);
  return s.b;
}

/* The dialog a PROBE_WAIT_UI is asking. */
EXPORT("probe_wasm_dialog_json") char *wasm_dialog_json(probe_inpa_t *p) {
  const ipx_dialog_t *d = probe_inpa_dialog(p);
  sb_t s = { 0 };
  sb_f(&s, "{\"type\":%d,\"two\":%d,\"whole\":%d,\"secondNum\":%d,\"multi\":%d", d->type, d->two, d->whole, d->second_num, d->multi);
  sb_put(&s, ",\"title\":", 9), sb_cs(&s, d->title);
  sb_put(&s, ",\"text\":", 8), sb_cs(&s, d->text);
  sb_put(&s, ",\"label1\":", 10), sb_cs(&s, d->label1);
  sb_put(&s, ",\"label2\":", 10), sb_cs(&s, d->label2);
  sb_put(&s, ",\"min1\":", 8), sb_num(&s, d->min1), sb_put(&s, ",\"max1\":", 8), sb_num(&s, d->max1);
  sb_put(&s, ",\"min2\":", 8), sb_num(&s, d->min2), sb_put(&s, ",\"max2\":", 8), sb_num(&s, d->max2);
  sb_put(&s, ",\"hmin1\":", 9), sb_cs(&s, d->hmin1), sb_put(&s, ",\"hmax1\":", 9), sb_cs(&s, d->hmax1);
  sb_put(&s, ",\"hmin2\":", 9), sb_cs(&s, d->hmin2), sb_put(&s, ",\"hmax2\":", 9), sb_cs(&s, d->hmax2);
  sb_put(&s, ",\"file\":", 8), sb_cs(&s, d->file);
  sb_put(&s, ",\"toggles\":[", 12);
  for (int i = 0; i < d->n_toggles; i++) sb_put(&s, i ? "," : "", i ? 1 : 0), sb_cs(&s, d->toggles[i]);
  sb_put(&s, "],\"view\":", 9);
  sb_str(&s, d->view ? d->view : "", d->view ? d->view_len : 0);
  sb_put(&s, "}", 1);
  return s.b;
}
EXPORT("probe_wasm_dialog_answer") void wasm_dialog_answer(probe_inpa_t *p, int ok, const char *s1, const char *s2,
                                                          double n1, double n2, int b) {
  ipx_dialog_t a;
  memset(&a, 0, sizeof a);
  if (s1) strncpy(a.s1, s1, sizeof a.s1 - 1);
  if (s2) strncpy(a.s2, s2, sizeof a.s2 - 1);
  a.n1 = n1, a.n2 = n2, a.b = b;
  probe_inpa_reply_dialog(p, ok, &a);
}

/* scriptselect's tree for `file` (INPA's name, found through the host's files). */
EXPORT("probe_wasm_scripts_json") char *wasm_scripts_json(probe_inpa_t *p, const char *file) {
  ipx_scripts_t sc;
  sb_t s = { 0 };
  if (ipx_inpa_scripts(probe_inpa_core(p), file, &sc)) { sb_put(&s, "null", 4); return s.b; }
  sb_put(&s, "{\"nodes\":[", 10);
  for (int i = 0; i < sc.n_nodes; i++) {
    sb_f(&s, "%s{\"parent\":%d,\"depth\":%d,\"section\":", i ? "," : "", sc.nodes[i].parent, sc.nodes[i].depth);
    sb_cs(&s, sc.nodes[i].section), sb_put(&s, ",\"description\":", 15), sb_cs(&s, sc.nodes[i].description), sb_put(&s, "}", 1);
  }
  sb_put(&s, "],\"entries\":[", 13);
  for (int i = 0; i < sc.n_entries; i++) {
    sb_f(&s, "%s{\"node\":%d,\"ipo\":", i ? "," : "", sc.entries[i].node);
    sb_cs(&s, sc.entries[i].ipo), sb_put(&s, ",\"text\":", 8), sb_cs(&s, sc.entries[i].text);
    sb_put(&s, ",\"extra\":", 9), sb_cs(&s, sc.entries[i].extra), sb_put(&s, "}", 1);
  }
  sb_put(&s, "]}", 2);
  ipx_scripts_free(&sc);
  return s.b;
}
