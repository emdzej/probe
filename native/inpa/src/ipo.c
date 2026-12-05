/* IPO parser: see include/inpax/ipo.h. A port of inpax's ipo-parser.ts. */
#include "inpax/ipo.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* v1.x → v5.x (ipo-parser.ts, with its provenance). 0: unknown. */
static const uint8_t v1_const_type[6] = { 0, IPX_BOOL, IPX_INT, IPX_REAL, IPX_STRING, IPX_LONG };
static const uint8_t v1_global_type[7] = { IPX_VOID, IPX_BOOL, IPX_INT, IPX_REAL, IPX_STRING, IPX_LONG, IPX_ULONG };

static uint8_t v1_opcode(uint8_t op) {
  switch (op) {
  case 0x0d: return IPX_RET;
  case 0x0e: return IPX_FRAME;
  case 0x0f: return IPX_CALLE;
  case 0x10: return IPX_PUSHIMM;
  default: return op;
  }
}

static uint8_t v1_marker(uint8_t m) {
  switch (m) {
  case 0x52: return 0x54; /* REAL */
  case 0x53: return 0x55; /* STRING */
  case 0x54: return 0x53; /* LONG */
  default: return m;      /* BOOL 0x50, INT 0x51 */
  }
}

struct rd {
  uint8_t *b;
  size_t len, at;
  int v1, bad;
  char *err;
  size_t err_size;
};

static void fail(struct rd *r, const char *fmt, ...) {
  if (r->bad) return;
  r->bad = 1;
  if (!r->err || !r->err_size) return;
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(r->err, r->err_size, fmt, ap);
  va_end(ap);
  if (n >= 0 && (size_t)n < r->err_size) snprintf(r->err + n, r->err_size - (size_t)n, " (at 0x%lx)", (unsigned long)r->at);
}

static int need(struct rd *r, size_t n) {
  if (r->bad) return 0;
  if (r->at + n > r->len) {
    fail(r, "the file ends early");
    return 0;
  }
  return 1;
}

static int peek(struct rd *r) { return r->bad || r->at >= r->len ? -1 : r->b[r->at]; }
static uint8_t u8(struct rd *r) { return need(r, 1) ? r->b[r->at++] : 0; }
static uint16_t u16(struct rd *r) {
  if (!need(r, 2)) return 0;
  uint16_t v = (uint16_t)(r->b[r->at] | r->b[r->at + 1] << 8);
  r->at += 2;
  return v;
}
static uint32_t u32(struct rd *r) {
  if (!need(r, 4)) return 0;
  uint32_t v = (uint32_t)r->b[r->at] | (uint32_t)r->b[r->at + 1] << 8 | (uint32_t)r->b[r->at + 2] << 16 | (uint32_t)r->b[r->at + 3] << 24;
  r->at += 4;
  return v;
}
static double f64(struct rd *r) {
  double d = 0;
  if (!need(r, 8)) return 0;
  uint64_t v = 0;
  for (int i = 7; i >= 0; i--) v = v << 8 | r->b[r->at + (size_t)i];
  memcpy(&d, &v, 8); /* IEEE 754, little-endian on disk */
  r->at += 8;
  return d;
}

/* Up to the next '\n', which becomes the NUL. */
static const char *str(struct rd *r) {
  if (r->bad) return "";
  size_t s = r->at;
  while (r->at < r->len && r->b[r->at] != '\n') r->at++;
  if (r->at >= r->len) {
    fail(r, "a string runs past the end");
    return "";
  }
  r->b[r->at++] = 0;
  return (const char *)r->b + s;
}

static void header(struct rd *r, ipx_block_hdr_t *h) {
  h->type = u8(r);
  h->name = str(r);
  h->id = u16(r);
  h->flags = u16(r);
  h->arg1 = str(r);
  h->arg2 = str(r);
  h->marker = u8(r);
  h->size = u16(r);
}

static void function(struct rd *r, const ipx_block_hdr_t *h, ipx_func_t *f) {
  f->h = *h;
  f->n = 0;
  f->code = NULL;
  if (!h->size || !need(r, (size_t)h->size * 4)) return;
  f->code = malloc(sizeof *f->code * h->size);
  if (!f->code) return fail(r, "no memory");
  for (uint16_t i = 0; i < h->size; i++) {
    uint32_t w = u32(r);
    ipx_insn_t *in = &f->code[i];
    in->raw = w;
    in->op = r->v1 ? v1_opcode((uint8_t)w) : (uint8_t)w;
    in->a1 = (uint8_t)(w >> 8);
    if (r->v1 && (in->op == IPX_ALLOC || in->op == IPX_PUSHIMM)) in->a1 = v1_marker(in->a1);
    in->a2 = (uint16_t)(w >> 16);
  }
  f->n = h->size;
}

/* Grow an array by one; the new element, zeroed. */
static void *grow(struct rd *r, void **arr, uint16_t *n, size_t size) {
  void *p = realloc(*arr, size * ((size_t)*n + 1));
  if (!p) {
    fail(r, "no memory");
    return NULL;
  }
  *arr = p;
  void *e = (uint8_t *)p + size * (*n)++;
  memset(e, 0, size);
  return e;
}

/* A block's children of `kind`, each a function (with its header). */
static void children(struct rd *r, int kind, ipx_func_t **arr, uint16_t *n) {
  while (!r->bad && peek(r) == kind) {
    ipx_block_hdr_t h;
    header(r, &h);
    ipx_func_t *f = grow(r, (void **)arr, n, sizeof **arr);
    if (f) function(r, &h, f);
  }
}

static void constants(struct rd *r, ipx_file_t *f, const ipx_block_hdr_t *h) {
  free(f->constants);
  f->n_constants = 0;
  f->constants = h->size ? calloc(h->size, sizeof *f->constants) : NULL;
  if (h->size && !f->constants) return fail(r, "no memory");
  for (uint16_t i = 0; i < h->size && !r->bad; i++) {
    ipx_value_t *v = &f->constants[i];
    uint8_t t = u8(r);
    if (r->v1) {
      if (t < 1 || t > 5) return fail(r, "unknown v1.x constant type 0x%02x", t);
      v->type = v1_const_type[t];
    } else v->type = t;
    switch (v->type) {
    case IPX_BOOL: v->v.i = u8(r) != 0; break;
    case IPX_BYTE: v->v.i = u8(r); break;
    case IPX_INT: v->v.i = (int16_t)u16(r); break;
    case IPX_LONG: case IPX_ULONG: case IPX_NUMERIC: case IPX_OBJECT: v->v.i = (int32_t)u32(r); break;
    case IPX_REAL: v->v.f = f64(r); break;
    case IPX_STRING: v->v.s = str(r); break;
    default: break; /* as the TS: no value */
    }
    f->n_constants++;
  }
}

static void globals(struct rd *r, ipx_file_t *f, const ipx_block_hdr_t *h) {
  free(f->globals);
  f->n_globals = 0;
  f->globals = h->size ? malloc(h->size) : NULL;
  if (h->size && !f->globals) return fail(r, "no memory");
  for (uint16_t i = 0; i < h->size && !r->bad; i++) {
    uint8_t t = u8(r);
    if (r->v1) {
      if (t > 6) return fail(r, "unknown v1.x global type 0x%02x", t);
      t = v1_global_type[t];
    }
    f->globals[f->n_globals++] = t;
  }
}

static void free_screen(ipx_screen_t *s) {
  free(s->alloc.code), free(s->init.code);
  for (uint16_t k = 0; k < s->n_lines; k++) {
    free(s->lines[k].func.code);
    for (uint16_t c = 0; c < s->lines[k].n_controls; c++) free(s->lines[k].controls[c].code);
    free(s->lines[k].controls);
  }
  free(s->lines);
}

static void free_group(ipx_group_t *g) {
  free(g->func.code);
  for (uint16_t i = 0; i < g->n_items; i++) free(g->items[i].code);
  free(g->items);
}

/* The entry for `id`: an earlier one with the id, emptied (the later
 * block replaces it, as the TS's Map.set: EHC_2.IPO repeats id 0), or a
 * new one. */
#define SLOT(type, arr, n, key, empty)                                \
  do {                                                               \
    for (uint16_t i_ = 0; i_ < (n); i_++)                            \
      if ((arr)[i_].h.id == (key)) {                                 \
        e_ = &(arr)[i_];                                             \
        empty(e_);                                                   \
        memset(e_, 0, sizeof *e_);                                   \
        break;                                                       \
      }                                                              \
    if (!e_) e_ = grow(r, (void **)&(arr), &(n), sizeof(type));      \
  } while (0)

static void free_func(ipx_func_t *fn) { free(fn->code); }

static void block(struct rd *r, ipx_file_t *f, const ipx_block_hdr_t *h) {
  switch (h->type) {
  case IPX_B_GLOBALS: globals(r, f, h); break;
  case IPX_B_CONSTANTS: constants(r, f, h); break;
  case IPX_B_SCREEN: {
    ipx_screen_t *e_ = NULL;
    SLOT(ipx_screen_t, f->screens, f->n_screens, h->id, free_screen);
    ipx_screen_t *s = e_;
    if (!s) return;
    s->h = *h;
    function(r, h, &s->alloc);
    if (peek(r) == IPX_B_SCREEN_FUNC) {
      ipx_block_hdr_t fh;
      header(r, &fh);
      function(r, &fh, &s->init);
    }
    while (!r->bad && peek(r) == IPX_B_LINE_FUNC) {
      ipx_block_hdr_t lh;
      header(r, &lh);
      ipx_line_t *l = grow(r, (void **)&s->lines, &s->n_lines, sizeof *l);
      if (!l) return;
      function(r, &lh, &l->func);
      children(r, IPX_B_CONTROL_FUNC, &l->controls, &l->n_controls);
    }
    break;
  }
  case IPX_B_MENU:
  case IPX_B_STATE_MACHINE: {
    int menu = h->type == IPX_B_MENU;
    ipx_group_t *e_ = NULL;
    if (menu) SLOT(ipx_group_t, f->menus, f->n_menus, h->id, free_group);
    else SLOT(ipx_group_t, f->machines, f->n_machines, h->id, free_group);
    ipx_group_t *g = e_;
    if (!g) return;
    g->h = *h;
    function(r, h, &g->func);
    children(r, menu ? IPX_B_MENU_ITEM_FUNC : IPX_B_STATE_FUNC, &g->items, &g->n_items);
    break;
  }
  case IPX_B_FUNCTION:
  case IPX_B_SCREEN_FUNC: case IPX_B_LINE_FUNC: case IPX_B_CONTROL_FUNC:
  case IPX_B_MENU_ITEM_FUNC: case IPX_B_STATE_FUNC: { /* orphans as functions, as the TS */
    ipx_func_t *e_ = NULL;
    SLOT(ipx_func_t, f->functions, f->n_functions, h->id, free_func);
    if (e_) function(r, h, e_);
    break;
  }
  default: /* unknown (LOGTABLE blocks): skipped by their size, as the TS */
    if (need(r, h->size)) r->at += h->size;
  }
}

int ipx_parse(ipx_file_t *f, const uint8_t *data, size_t len, char *err, size_t err_size) {
  memset(f, 0, sizeof *f);
  if (err && err_size) err[0] = 0;
  f->buf = malloc(len + 1);
  if (!f->buf) return -1;
  memcpy(f->buf, data, len);
  f->len = len;
  struct rd r = { f->buf, len, 0, 0, 0, err, err_size };
  f->version_hi = u8(&r), f->version_lo = u8(&r);
  r.v1 = f->version_hi == 1;
  const char *magic = str(&r);
  if (!r.bad && strcmp(magic, "TEST-Infotext")) fail(&r, "not an IPO: no TEST-Infotext");
  while (!r.bad && r.at < r.len) {
    ipx_block_hdr_t h;
    header(&r, &h);
    if (!r.bad) block(&r, f, &h);
  }
  if (r.bad) {
    ipx_free(f);
    return -1;
  }
  return 0;
}

void ipx_free(ipx_file_t *f) {
  for (uint16_t i = 0; i < f->n_functions; i++) free(f->functions[i].code);
  for (uint16_t i = 0; i < f->n_screens; i++) {
    free_screen(&f->screens[i]);
  }
  for (uint16_t i = 0; i < f->n_menus; i++) free_group(&f->menus[i]);
  for (uint16_t i = 0; i < f->n_machines; i++) free_group(&f->machines[i]);
  free(f->functions), free(f->screens), free(f->menus), free(f->machines);
  free(f->globals), free(f->constants), free(f->buf);
  memset(f, 0, sizeof *f);
}

/* Ids are unique: a repeated id replaced the earlier block. */
const ipx_func_t *ipx_function(const ipx_file_t *f, uint16_t id) {
  for (int i = (int)f->n_functions - 1; i >= 0; i--)
    if (f->functions[i].h.id == id) return &f->functions[i];
  return NULL;
}
const ipx_screen_t *ipx_screen(const ipx_file_t *f, uint16_t id) {
  for (int i = (int)f->n_screens - 1; i >= 0; i--)
    if (f->screens[i].h.id == id) return &f->screens[i];
  return NULL;
}
const ipx_group_t *ipx_menu(const ipx_file_t *f, uint16_t id) {
  for (int i = (int)f->n_menus - 1; i >= 0; i--)
    if (f->menus[i].h.id == id) return &f->menus[i];
  return NULL;
}
const ipx_group_t *ipx_machine(const ipx_file_t *f, uint16_t id) {
  for (int i = (int)f->n_machines - 1; i >= 0; i--)
    if (f->machines[i].h.id == id) return &f->machines[i];
  return NULL;
}
