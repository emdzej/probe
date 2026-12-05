/*
 * INPA's runtime around the VM (include/inpax/inpa.h). Ports, by part:
 *   the screen state     inpax ui-provider-core: ui-provider.ts, screen-buffer.ts
 *   system functions     inpax dispatcher.ts (the cases), with the null
 *                        providers' answers where the TS has no provider
 *   EDIABAS / INP1       inpax ediabasx-provider: ediabasx-provider.ts, inp1-adapter.ts
 *   result formats       inpax core utils/printf.ts (formatSingle, formatMany)
 *   analogout's text     ui-provider-core formatAnalogValue
 *   FsLesen's report     inpax dispatcher format-fs.ts
 *   Windows imports      inpax apps/cli native-imports (ini, ediabas-config,
 *                        strings, system); INI parsing: inpax ini-parser
 */
#include <inpax/inpa.h>

#include "jsnum.h"
#include "systab.h"
#include "vm_internal.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define LINE_HEIGHT 4
#define N_CONFIG 16
#define N_FILES 4
#define N_INI 4

typedef struct { char key[32], value[128]; } kv_t;
typedef struct { char path[160]; char *data; size_t len; } memfile_t;
typedef struct { char path[160]; char *text; } inifile_t; /* text: NUL-terminated */

struct ipx_inpa {
  const ipx_inpa_ops_t *ops;
  int parked; /* an op answered IPX_PENDING during this system call */
  void *user;
  char root[128], ecu_path[128], interface[64], ini_path[160];
  ipx_file_t file;
  int loaded;
  ipx_vm_t *vm;
  ipx_ui_t *ui;
  char err[320], next[64];
  /* EDIABAS */
  int fs_mode;
  char fs_job[64];
  int inp1_state, inp1_error;
  char inp1_error_text[160];
  /* apiSetConfig, the cwd */
  kv_t config[N_CONFIG];
  int n_config;
  char cwd[160];
  memfile_t files[N_FILES]; /* FsLesen's reports for viewopen */
  inifile_t ini[N_INI];
};

static ipx_inpa_t *of(ipx_vm_t *vm) { return ipx_vm_user(vm); }

static void logf_(ipx_inpa_t *in, const char *fmt, ...) {
  if (!in->ops->log) return;
  char buf[256];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  in->ops->log(in, buf);
}

static void scopy(char *dst, size_t size, const char *s) {
  size_t n = strlen(s);
  if (n >= size) n = size - 1;
  memcpy(dst, s, n), dst[n] = 0;
}

/* ---- the screen (ui-provider.ts) ---- */

static void changed(ipx_inpa_t *in) {
  in->ui->version++;
  if (in->ops->changed) in->ops->changed(in);
}

static void cell_clear(ipx_cell_t *c) { c->ch = ' ', c->fg = 7, c->bg = 0, c->style = 0, c->id = 0; }

static void buf_clear_rect(ipx_ui_t *u, int row, int col, int w, int h) {
  for (int r = row; r < row + h; r++) {
    if (r < 0 || r >= IPX_ROWS) continue;
    for (int c = col; c < col + w; c++)
      if (c >= 0 && c < IPX_COLS) cell_clear(&u->cells[r][c]);
  }
}

static void buf_clear(ipx_ui_t *u) {
  buf_clear_rect(u, 0, 0, IPX_COLS, IPX_ROWS);
  memset(u->last_len, 0, sizeof u->last_len);
}

static void buf_write(ipx_ui_t *u, int row, int col, const char *s, int fg, int bg, int style) {
  if (row < 0 || row >= IPX_ROWS) return;
  if (!++u->writes) u->writes = 1;
  for (int i = 0; s[i] && col + i < IPX_COLS; i++)
    if (col + i >= 0) {
      ipx_cell_t *c = &u->cells[row][col + i];
      c->ch = (uint8_t)s[i], c->fg = (uint8_t)fg, c->bg = (uint8_t)bg, c->style = (uint8_t)style, c->id = u->writes;
    }
}

/* writeBuffer: a shorter write at the same place clears the old tail first */
static void paint(ipx_ui_t *u, int row, int col, const char *s, int fg, int bg, int style) {
  int len = (int)strlen(s);
  if (row >= 0 && row < IPX_ROWS && col >= 0 && col < IPX_COLS) {
    int prev = u->last_len[row][col];
    if (prev && prev > len) buf_clear_rect(u, row, col, prev, 1);
    u->last_len[row][col] = (uint8_t)(len > 255 ? 255 : len);
  }
  buf_write(u, row, col, s, fg, bg, style);
}

static void elements_clear(ipx_ui_t *u) { u->n_analog = 0, u->n_digital = 0; }

static void ui_set_screen(ipx_inpa_t *in, int handle, int cyclic) {
  ipx_ui_t *u = in->ui;
  u->screen = handle, u->cyclic = cyclic;
  elements_clear(u);
  u->first_visible = 0, u->total_lines = 0;
  buf_clear(u);
  changed(in);
}

static void clamp_first(ipx_ui_t *u) {
  int max = u->total_lines - u->visible_count;
  if (max < 0) max = 0;
  if (u->first_visible > max) u->first_visible = max;
}

void ipx_inpa_set_visible(ipx_inpa_t *in, int lines) {
  in->ui->visible_count = lines < 0 ? 0 : lines;
  clamp_first(in->ui);
  changed(in);
}

void ipx_inpa_scroll(ipx_inpa_t *in, int delta) {
  ipx_ui_t *u = in->ui;
  if (u->total_lines <= u->visible_count) return;
  int max = u->total_lines - u->visible_count, next = u->first_visible + delta;
  if (next < 0) next = 0;
  if (next > max) next = max;
  if (next == u->first_visible) return;
  u->first_visible = next;
  changed(in);
}

static void set_item(ipx_inpa_t *in, int item, const char *text, int enabled) {
  ipx_ui_t *u = in->ui;
  int i;
  for (i = 0; i < u->n_items && u->items[i].item != item; i++) {}
  if (i == u->n_items) {
    if (u->n_items == IPX_ITEMS) return;
    /* sorted by number */
    for (i = u->n_items; i > 0 && u->items[i - 1].item > item; i--) u->items[i] = u->items[i - 1];
    u->n_items++;
  }
  u->items[i].item = item, u->items[i].enabled = enabled;
  scopy(u->items[i].text, sizeof u->items[i].text, text);
  changed(in);
}

static void digital_out(ipx_inpa_t *in, int value, int row, int col, const char *on, const char *off) {
  ipx_ui_t *u = in->ui;
  int r = row + u->line_base, k = 0;
  for (int i = 0; i < u->n_digital; i++)
    if (!(u->digital[i].row == r && u->digital[i].col == col)) u->digital[k++] = u->digital[i];
  u->n_digital = k;
  if (k < IPX_DIGITALS) {
    ipx_digital_t *d = &u->digital[u->n_digital++];
    d->row = r, d->col = col, d->value = value;
    scopy(d->on, sizeof d->on, on), scopy(d->off, sizeof d->off, off);
  }
  /* paintDigital: ● / ○ and the label (here 'o' / '.': the cells are bytes) */
  char t[140];
  const char *label = ipx_sel(value, on, off);
  if (label[0]) snprintf(t, sizeof t, "%c %s", value ? 'o' : '.', label);
  else snprintf(t, sizeof t, "%c", value ? 'o' : '.');
  paint(u, r, col, t, value ? 2 : 1, u->bg, 0);
  changed(in);
}

/* formatAnalogValue */
static void format_analog(double v, const char *fmt, char *out, size_t size) {
  if (!fmt[0]) { js_number_string(v, out, size); return; }
  /* printf-style: %[w][.d](f|d|e|g), replaced in place */
  const char *p = strchr(fmt, '%');
  while (p) {
    const char *q = p + 1;
    int w = -1, d = -1;
    if (*q >= '0' && *q <= '9') { w = 0; while (*q >= '0' && *q <= '9') w = w * 10 + (*q++ - '0'); }
    if (*q == '.' && q[1] >= '0' && q[1] <= '9') { q++; d = 0; while (*q >= '0' && *q <= '9') d = d * 10 + (*q++ - '0'); }
    if (*q == 'f' || *q == 'd' || *q == 'e' || *q == 'g') {
      char r[64];
      if (*q == 'd') js_number_string(js_floor(v + 0.5), r, sizeof r); /* Math.round */
      else if (d >= 0) js_to_fixed(v, d, r, sizeof r);
      else js_number_string(v, r, sizeof r);
      char padded[96];
      int rl = (int)strlen(r), pl = w > rl ? w - rl : 0;
      memset(padded, ' ', (size_t)pl);
      memcpy(padded + pl, r, (size_t)rl + 1);
      snprintf(out, size, "%.*s%s%s", (int)(p - fmt), fmt, padded, q + 1);
      return;
    }
    p = strchr(p + 1, '%');
  }
  /* BEST/2 style: "w.d" alone */
  const char *s = fmt;
  while (*s == ' ' || *s == '\t') s++;
  int w = -1, d = -1, any = 0;
  const char *q = s;
  if (*q >= '0' && *q <= '9') { w = 0, any = 1; while (*q >= '0' && *q <= '9') w = w * 10 + (*q++ - '0'); }
  if (*q == '.' && q[1] >= '0' && q[1] <= '9') { q++, d = 0, any = 1; while (*q >= '0' && *q <= '9') d = d * 10 + (*q++ - '0'); }
  while (*q == ' ' || *q == '\t') q++;
  if (any && !*q) {
    char r[64];
    if (d >= 0) js_to_fixed(v, d, r, sizeof r);
    else js_number_string(js_floor(v + 0.5), r, sizeof r);
    int rl = (int)strlen(r), pl = w > rl ? w - rl : 0;
    if ((size_t)(pl + rl) >= size) pl = 0;
    memset(out, ' ', (size_t)pl);
    snprintf(out + pl, size - (size_t)pl, "%s", r);
    return;
  }
  snprintf(out, size, "%s", fmt);
}

static void analog_out(ipx_inpa_t *in, const ipx_arg_t *a, int multi) {
  ipx_ui_t *u = in->ui;
  int r = ipx_arg_int(&a[1]) + u->line_base, col = ipx_arg_int(&a[2]), k = 0;
  for (int i = 0; i < u->n_analog; i++)
    if (!(u->analog[i].row == r && u->analog[i].col == col)) u->analog[k++] = u->analog[i];
  u->n_analog = k;
  if (k < IPX_ANALOGS) {
    ipx_analog_t *e = &u->analog[u->n_analog++];
    e->row = r, e->col = col;
    e->value = ipx_arg_num(&a[0]), e->min = ipx_arg_num(&a[3]), e->max = ipx_arg_num(&a[4]);
    e->min_valid = ipx_arg_num(&a[5]), e->max_valid = ipx_arg_num(&a[6]);
    scopy(e->format, sizeof e->format, ipx_arg_str(&a[7]));
    e->multi = multi, e->mode = multi ? ipx_arg_int(&a[8]) : 0;
  }
  char t[96];
  format_analog(ipx_arg_num(&a[0]), ipx_arg_str(&a[7]), t, sizeof t);
  paint(u, r, col, t, u->fg, u->bg, 0);
  changed(in);
}

static ipx_userbox_t *box(ipx_ui_t *u, int num) {
  for (int i = 0; i < IPX_BOXES; i++)
    if (u->boxes[i].used && u->boxes[i].num == num) return &u->boxes[i];
  return NULL;
}

/* ---- results (ediabasx-provider.ts) ---- */

/* getResult: set ≥ 1 a data set, then the system set as a fallback */
static int get_result(ipx_inpa_t *in, const char *name, int set, ipx_result_t *r) {
  memset(r, 0, sizeof *r);
  if (!in->ops->result) return 0;
  char key[96];
  size_t n = strlen(name);
  if (n >= sizeof key) n = sizeof key - 1;
  for (size_t i = 0; i < n; i++) key[i] = (char)(name[i] >= 'a' && name[i] <= 'z' ? name[i] - 32 : name[i]);
  key[n] = 0;
  int sets = in->ops->sets ? in->ops->sets(in) : 0;
  if (set >= 1 && set <= sets && in->ops->result(in, key, set, r)) return 1;
  return in->ops->result(in, key, 0, r);
}

/* coerceText (binary: its bytes as text) */
static void result_text(const ipx_result_t *r, char *out, size_t size) {
  if (r->kind == IPX_R_REAL && r->n == r->n && r->n - r->n == 0) {
    /* a real as EDIABAS gives it, 15 digits: 4245.9, where the TS's String()
     * shows the double's noise (4245.900000000001) */
    js_to_precision(r->n, 15, out, size);
    if (!strchr(out, 'e') && strchr(out, '.')) {
      size_t n = strlen(out);
      while (n && out[n - 1] == '0') out[--n] = 0;
      if (n && out[n - 1] == '.') out[--n] = 0;
      return;
    }
  }
  if (r->kind == IPX_R_INT || r->kind == IPX_R_REAL) {
    js_number_string(r->n, out, size);
    return;
  }
  size_t n = r->len < size - 1 ? r->len : size - 1;
  if (r->bytes) memcpy(out, r->bytes, n);
  out[n] = 0;
}

/* JS values for formatOne: undefined, a number or a string */
enum { V_UNDEF, V_NUM, V_STR };

/* formatOne (printf.ts) for one spec */
static void format_one(int kind, double num, const char *sval, const char *spec, size_t speclen, char *out, size_t size) {
  int is_num = kind == V_NUM;
  int left = 0, w = 0, prec = -1;
  size_t i = 1;
  if (spec[i] == '-') left = 1, i++;
  while (i < speclen && strchr("+#0 ", spec[i])) i++;
  while (i < speclen && spec[i] >= '0' && spec[i] <= '9') w = w * 10 + (spec[i++] - '0');
  if (i < speclen && spec[i] == '.') {
    prec = 0, i++;
    while (i < speclen && spec[i] >= '0' && spec[i] <= '9') prec = prec * 10 + (spec[i++] - '0');
  }
  char conv = spec[speclen - 1], body[400];
  double v = is_num ? num : kind == V_STR ? ipx_str_number(sval) : js_nan();
  if (kind == V_UNDEF) sval = "";
  switch (conv) {
  case 'd': case 'i': js_number_string(js_trunc(v), body, sizeof body); break;
  case 'u': case 'o': case 'x': case 'X': {
    double t = js_trunc(v);
    uint32_t u = (uint32_t)js_int32(t);
    if (js_isnan(t) || js_isinf(t)) u = 0;
    if (conv == 'u') snprintf(body, sizeof body, "%lu", (unsigned long)u);
    else if (conv == 'o') snprintf(body, sizeof body, "%lo", (unsigned long)u);
    else if (conv == 'x') snprintf(body, sizeof body, "%lx", (unsigned long)u);
    else snprintf(body, sizeof body, "%lX", (unsigned long)u);
    break;
  }
  case 'f': case 'F': js_to_fixed(v, prec >= 0 ? prec : 6, body, sizeof body); break;
  case 'e': case 'E':
    js_to_exponential(v, prec, body, sizeof body);
    if (conv == 'E')
      for (char *p = body; *p; p++)
        if (*p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
    break;
  case 'g': case 'G':
    js_to_precision(v, prec >= 0 ? prec : 6, body, sizeof body);
    if (conv == 'G')
      for (char *p = body; *p; p++)
        if (*p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
    break;
  case 's': {
    if (is_num) js_number_string(num, body, sizeof body);
    else scopy(body, sizeof body, sval);
    if (prec >= 0 && (size_t)prec < strlen(body)) body[prec] = 0;
    break;
  }
  case 'c':
    if (is_num) js_number_string(num, body, sizeof body);
    else scopy(body, sizeof body, sval);
    body[body[0] ? 1 : 0] = 0;
    break;
  default: /* ' ': String(value) */
    if (is_num) js_number_string(num, body, sizeof body);
    else if (kind == V_UNDEF) scopy(body, sizeof body, "undefined");
    else scopy(body, sizeof body, sval);
  }
  int bl = (int)strlen(body), pad = w > bl ? w - bl : 0;
  if (left) snprintf(out, size, "%s%*s", body, pad, "");
  else snprintf(out, size, "%*s%s", pad, "", body);
}

/* SPEC_RE: %(-?)([+#0 ]*)(\d*)(?:\.(\d+))?([dioxXuefgEFG sc]) — its first match in s */
static const char *find_spec(const char *s, size_t *len) {
  for (const char *p = strchr(s, '%'); p; p = strchr(p + 1, '%')) {
    const char *q = p + 1;
    if (*q == '-') q++;
    while (*q && strchr("+#0 ", *q)) q++;
    while (*q >= '0' && *q <= '9') q++;
    if (*q == '.' && q[1] >= '0' && q[1] <= '9') {
      q++;
      while (*q >= '0' && *q <= '9') q++;
    }
    if (*q && strchr("dioxXuefgEFG sc", *q)) {
      *len = (size_t)(q + 1 - p);
      return p;
    }
  }
  return NULL;
}

/* formatSingle(value, format) */
static void format_single(int is_num, double num, const char *sval, const char *fmt, char *out, size_t size) {
  size_t sl;
  const char *sp = find_spec(fmt, &sl);
  if (!sp) {
    if (is_num) js_number_string(num, out, size);
    else scopy(out, size, sval);
    return;
  }
  char one[400];
  format_one(is_num ? V_NUM : V_STR, num, sval, sp, sl, one, sizeof one);
  snprintf(out, size, "%.*s%s%s", (int)(sp - fmt), fmt, one, sp + sl);
}

/* formatMany(format, []): every spec formats undefined */
static void format_many(const char *fmt, char *out, size_t size) {
  size_t o = 0, sl;
  out[0] = 0;
  while (*fmt) {
    const char *sp = find_spec(fmt, &sl);
    if (!sp) {
      snprintf(out + o, size - o, "%s", fmt);
      return;
    }
    char one[400];
    format_one(V_UNDEF, 0, "", sp, sl, one, sizeof one);
    int w = snprintf(out + o, size - o, "%.*s%s", (int)(sp - fmt), fmt, one);
    if (w < 0 || (size_t)w >= size - o) return;
    o += (size_t)w;
    fmt = sp + sl;
  }
}

/* parseInt(s, 10) / parseFloat(s), NaN as `or` */
static double parse_int10_or(const char *s, double or) {
  while (*s == ' ' || (*s >= '\t' && *s <= '\r')) s++;
  const char *end;
  double v = js_parse_int(s, &end);
  return end == s ? or : v;
}

static double parse_float_or(const char *s, double or) {
  while (*s == ' ' || (*s >= '\t' && *s <= '\r')) s++;
  const char *p = s + (*s == '+' || *s == '-');
  if (!strncmp(p, "Infinity", 8)) return js_inf(*s == '-');
  const char *end;
  double v = js_parse_decimal(s, &end);
  return end == s ? or : v;
}

/* resultText(name, set, format) */
/* EDIABAS's own result format, apiResultText's: [-][width][.precision]type,
 * type C B I W L D (whole numbers), R (a real, precision decimals, 6 if
 * none), T (text); "-" left-justifies. 1 if fmt is one. */
static int ediabas_format(const ipx_result_t *r, const char *fmt, char *out, size_t size) {
  const char *p = fmt;
  int left = 0, w = 0, prec = -1;
  if (*p == '-') left = 1, p++;
  while (*p >= '0' && *p <= '9') w = w * 10 + (*p++ - '0');
  if (*p == '.') {
    prec = 0, p++;
    while (*p >= '0' && *p <= '9') prec = prec * 10 + (*p++ - '0');
  }
  char t = (char)(*p >= 'a' && *p <= 'z' ? *p - 32 : *p);
  if (!t || p[1] || !strchr("CBIWLDRT", t)) return 0;
  char v[128];
  int num = r->kind == IPX_R_INT || r->kind == IPX_R_REAL;
  double n = num ? r->n : 0;
  if (!num && t != 'T') {
    result_text(r, v, sizeof v);
    n = parse_float_or(v, 0), num = 1;
  }
  if (t == 'R') js_to_fixed(n, prec < 0 ? 6 : prec, v, sizeof v);
  else if (t == 'T') result_text(r, v, sizeof v);
  else js_number_string(n >= 0 ? js_floor(n + 0.5) : -js_floor(-n + 0.5), v, sizeof v);
  int l = (int)strlen(v), pad = w > l ? w - l : 0;
  if ((size_t)(l + pad) >= size) pad = 0;
  size_t o = 0;
  if (!left) memset(out, ' ', (size_t)pad), o = (size_t)pad;
  memcpy(out + o, v, (size_t)l), o += (size_t)l;
  if (left) memset(out + o, ' ', (size_t)pad), o += (size_t)pad;
  out[o] = 0;
  return 1;
}

static void inpa_result_text(ipx_inpa_t *in, const char *name, int set, const char *fmt, char *out, size_t size) {
  ipx_result_t r;
  if (!get_result(in, name, set, &r)) {
    out[0] = 0;
    return;
  }
  if (fmt[0] && !strchr(fmt, '%') && ediabas_format(&r, fmt, out, size)) return;
  if ((r.kind == IPX_R_INT || r.kind == IPX_R_REAL) && fmt[0]) {
    format_single(1, r.n, "", fmt, out, size);
    return;
  }
  result_text(&r, out, size);
}

static double inpa_result_int(ipx_inpa_t *in, const char *name, int set) {
  ipx_result_t r;
  if (!get_result(in, name, set, &r)) return 0;
  if (r.kind == IPX_R_INT || r.kind == IPX_R_REAL) return r.n >= 0 ? js_floor(r.n) : -js_floor(-r.n);
  if (r.kind == IPX_R_TEXT) {
    char t[64];
    result_text(&r, t, sizeof t);
    return parse_int10_or(t, 0);
  }
  return 0;
}

static double inpa_result_real(ipx_inpa_t *in, const char *name, int set) {
  ipx_result_t r;
  if (!get_result(in, name, set, &r)) return 0;
  if (r.kind == IPX_R_INT || r.kind == IPX_R_REAL) return r.n;
  if (r.kind == IPX_R_TEXT) {
    char t[64];
    result_text(&r, t, sizeof t);
    return parse_float_or(t, 0);
  }
  return 0;
}

/* resultDigital */
static int inpa_result_digital(ipx_inpa_t *in, const char *name, int set) {
  ipx_result_t r;
  if (!get_result(in, name, set, &r)) return 0;
  if (r.kind == IPX_R_INT || r.kind == IPX_R_REAL) return r.n != 0;
  if (r.kind != IPX_R_TEXT) return 0;
  char t[64];
  result_text(&r, t, sizeof t);
  char *s = t;
  while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') s++;
  size_t n = strlen(s);
  while (n && (s[n - 1] == ' ' || s[n - 1] == '\t' || s[n - 1] == '\r' || s[n - 1] == '\n')) n--;
  s[n] = 0;
  for (char *p = s; *p; p++)
    if (*p >= 'A' && *p <= 'Z') *p = (char)(*p + 32);
  return !strcmp(s, "true") || !strcmp(s, "1") || !strcmp(s, "okay") || !strcmp(s, "ja") || !strcmp(s, "yes");
}

static int ediabas_job(ipx_inpa_t *in, const char *ecu, const char *job, const char *para, const char *results) {
  if (!in->ops->job) return -1;
  int rc = in->ops->job(in, ecu, job, para, results);
  if (rc == IPX_PENDING) return in->parked = 1, rc; /* state untouched: the next tick repeats the call */
  if (rc) {
    const char *t = ipx_sel(in->ops->job_error != NULL, in->ops->job_error ? in->ops->job_error(in) : NULL, "");
    logf_(in, "[ediabas] job error: %s", t);
    in->inp1_state = 3, in->inp1_error = -1;
    scopy(in->inp1_error_text, sizeof in->inp1_error_text, t);
  } else {
    in->inp1_state = 2;
  }
  return rc;
}

/* ---- FsLesen's report (format-fs.ts) ---- */

typedef struct { char *buf; size_t len, cap; } sb_t;

static void sb_add(sb_t *b, const char *s) {
  size_t n = strlen(s);
  if (b->len + n + 1 > b->cap) {
    size_t cap = b->cap ? b->cap * 2 : 1024;
    while (cap < b->len + n + 1) cap *= 2;
    char *p = realloc(b->buf, cap);
    if (!p) return;
    b->buf = p, b->cap = cap;
  }
  memcpy(b->buf + b->len, s, n + 1);
  b->len += n;
}

static void sb_addf(sb_t *b, const char *fmt, ...) {
  char t[512];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(t, sizeof t, fmt, ap);
  va_end(ap);
  sb_add(b, t);
}

static int has(ipx_inpa_t *in, const char *name, int set) {
  ipx_result_t r;
  return get_result(in, name, set, &r);
}

#define EOL "\r\n"
#define RULE "----------------------------------------------------------------"

static void fault_entry(ipx_inpa_t *in, sb_t *b, int set, int mode) {
  char text[256], wert[96], einh[64], key[32];
  sb_t e = { 0 };
  const char *ort = ipx_sel(has(in, "F_ORT_NR", set), "F_ORT_NR", "F_ORT_Nr");
  inpa_result_text(in, "F_ORT_TEXT", set, "", text, sizeof text);
  char nr[32];
  js_number_string(inpa_result_int(in, ort, set), nr, sizeof nr);
  sb_addf(&e, "%3s   %s" EOL EOL, nr, text);
  if ((mode & 0x20) && has(in, "F_HFK", set)) {
    js_number_string(inpa_result_int(in, "F_HFK", set), nr, sizeof nr);
    sb_addf(&e, "Error frequency : %s" EOL, nr);
  }
  static const char *const lz[] = { "F_LZ", "F_LOGZAEHLER", "F_LOG_ZAE" };
  for (int i = 0; i < 3; i++)
    if (has(in, lz[i], set)) {
      js_number_string(inpa_result_int(in, lz[i], set), nr, sizeof nr);
      sb_addf(&e, "Logistic counter: %s" EOL, nr);
      break;
    }
  sb_add(&e, EOL);
  if ((mode & 0x02) && has(in, "F_UW_ANZ", set)) {
    int anz = (int)inpa_result_int(in, "F_UW_ANZ", set);
    for (int i = 1; i <= anz; i++) {
      snprintf(key, sizeof key, "F_UW%d_TEXT", i);
      text[0] = 0;
      if (has(in, key, set)) inpa_result_text(in, key, set, "", text, sizeof text);
      if (!text[0]) {
        sb_add(&e, "    ---" EOL);
        continue;
      }
      wert[0] = einh[0] = 0;
      snprintf(key, sizeof key, "F_UW%d_WERT", i);
      if ((mode & 0x08) && has(in, key, set)) inpa_result_text(in, key, set, "", wert, sizeof wert);
      snprintf(key, sizeof key, "F_UW%d_EINH", i);
      if ((mode & 0x10) && has(in, key, set)) inpa_result_text(in, key, set, "", einh, sizeof einh);
      /* dataLine: the text padded so the value ends at column 48, trimmed */
      char line[512];
      int col = 48 - 4 - (int)strlen(wert) - 1;
      snprintf(line, sizeof line, "    %-*s %s  %s", col > 0 ? col : 0, text, wert, einh);
      size_t n = strlen(line);
      while (n && (line[n - 1] == ' ' || line[n - 1] == '\t')) line[--n] = 0;
      sb_addf(&e, "%s" EOL, line);
    }
    sb_add(&e, EOL);
  }
  if ((mode & 0x04) && has(in, "F_ART_ANZ", set)) {
    int anz = (int)inpa_result_int(in, "F_ART_ANZ", set);
    for (int i = 1; i <= anz; i++) {
      snprintf(key, sizeof key, "F_ART%d_TEXT", i);
      text[0] = 0;
      if (has(in, key, set)) inpa_result_text(in, key, set, "", text, sizeof text);
      if (!text[0]) sb_add(&e, "    ---" EOL);
      else sb_addf(&e, "    %s" EOL, text);
    }
    sb_add(&e, EOL);
  }
  ipx_result_t hx;
  if (get_result(in, "F_HEX_CODE", set, &hx) && hx.kind == IPX_R_BINARY && hx.len) {
    sb_add(&e, "Errorcode:");
    for (size_t i = 0; i < hx.len; i++) sb_addf(&e, " %02X", (uint8_t)hx.bytes[i]);
    sb_add(&e, EOL);
  }
  /* out.join(EOL) + EOL: the lines above each end in EOL already, except
   * that join drops the last one's; the same text */
  if (mode & 0x01) {
    if (e.buf) sb_add(b, e.buf);
  }
  free(e.buf);
}

static void read_system_string(ipx_inpa_t *in, const char *name, int total, char *out, size_t size) {
  out[0] = 0;
  if (has(in, name, 0)) {
    inpa_result_text(in, name, 0, "", out, size);
    return;
  }
  for (int set = 1; set <= total; set++)
    if (has(in, name, set)) {
      inpa_result_text(in, name, set, "", out, size);
      return;
    }
}

static int has_ort(ipx_inpa_t *in, int set) {
  return (has(in, "F_ORT_NR", set) || has(in, "F_ORT_Nr", set)) && has(in, "F_ORT_TEXT", set);
}

static void fs_report(ipx_inpa_t *in, const char *ecu, sb_t *b) {
  int total = in->ops->sets ? in->ops->sets(in) : 0, faults = 0;
  for (int set = 1; set <= total; set++) faults += has_ort(in, set);
  char status[64], variant[64];
  read_system_string(in, "JOB_STATUS", total, status, sizeof status);
  if (!status[0]) scopy(status, sizeof status, "OKAY");
  read_system_string(in, "VARIANTE", total, variant, sizeof variant);
  if (!variant[0]) scopy(variant, sizeof variant, ecu);
  int tm[6] = { 1, 1, 1970, 0, 0, 0 };
  if (in->ops->clock) in->ops->clock(in, tm);
  sb_add(b, EOL "            E R R O R   M E M O R Y   R E P O R T" EOL);
  sb_add(b, "            ---------------------------------------------" EOL EOL);
  sb_addf(b, "Date:       %02d/%02d/%02d %02d:%02d:%02d" EOL, tm[1], tm[0], tm[2] % 100, tm[3], tm[4], tm[5]);
  sb_addf(b, "ECU:        %s" EOL "JobStatus:  %s" EOL "Variant:    %s" EOL RULE EOL EOL, ecu, status, variant);
  sb_addf(b, "RESULT:     %d %s in error memory !" EOL RULE EOL, faults, ipx_sel(faults == 1, "error", "errors"));
  int any = 0;
  for (int set = 1; set <= total; set++) {
    if (!has_ort(in, set)) continue;
    sb_add(b, EOL);
    fault_entry(in, b, set, in->fs_mode);
    sb_add(b, EOL RULE EOL);
    any = 1;
  }
  if (!any) sb_add(b, EOL "(no faults stored)" EOL EOL);
}

static memfile_t *memfile(ipx_inpa_t *in, const char *path, int create) {
  for (int i = 0; i < N_FILES; i++)
    if (in->files[i].data && !strcmp(in->files[i].path, path)) return &in->files[i];
  if (!create) return NULL;
  for (int i = 0; i < N_FILES; i++)
    if (!in->files[i].data) return &in->files[i];
  free(in->files[0].data);
  memmove(&in->files[0], &in->files[1], (N_FILES - 1) * sizeof in->files[0]);
  memset(&in->files[N_FILES - 1], 0, sizeof in->files[0]);
  return &in->files[N_FILES - 1];
}

static void fs_lesen(ipx_inpa_t *in, const char *ecu, const char *file) {
  if (ediabas_job(in, ecu, ipx_sel(in->fs_job[0], in->fs_job, "FS_LESEN"), file, "")) {} /* the TS formats even after an error */
  sb_t b = { 0 };
  fs_report(in, ecu, &b);
  memfile_t *m = memfile(in, file, 1);
  free(m->data);
  scopy(m->path, sizeof m->path, file);
  m->data = b.buf, m->len = b.len;
}

/* ---- INI files (ini-parser.ts) and paths ---- */

static int file_exists(ipx_inpa_t *in, const char *path) {
  if (in->ops->exists) return in->ops->exists(in, path);
  size_t len;
  uint8_t *p = in->ops->read_file ? in->ops->read_file(in, path, &len) : NULL;
  free(p);
  return p != NULL;
}

/* a/b/../c → a/c */
static void normalise(char *p) {
  char out[320];
  size_t o = 0;
  const char *s = p;
  int abs = *s == '/';
  if (abs) out[o++] = '/';
  while (*s) {
    while (*s == '/') s++;
    const char *e = strchr(s, '/');
    size_t n = e ? (size_t)(e - s) : strlen(s);
    if (n == 1 && s[0] == '.') {
    } else if (n == 2 && s[0] == '.' && s[1] == '.') {
      if (o > (size_t)abs) {
        if (out[o - 1] == '/') o--;
        while (o > (size_t)abs && out[o - 1] != '/') o--;
      }
    } else if (n) {
      if (o > (size_t)abs && out[o - 1] != '/') out[o++] = '/';
      if (o + n >= sizeof out) break;
      memcpy(out + o, s, n), o += n;
    }
    s += n;
  }
  out[o] = 0;
  strcpy(p, out);
}

int ipx_inpa_path(ipx_inpa_t *in, const char *p, char *buf, size_t size) {
  char norm[256];
  scopy(norm, sizeof norm, p);
  for (char *q = norm; *q; q++)
    if (*q == '\\') *q = '/';
  if (!norm[0]) return -1;
  /* "C:/x": drive letters mean nothing here */
  const char *rel = norm;
  if (((rel[0] | 0x20) >= 'a' && (rel[0] | 0x20) <= 'z') && rel[1] == ':') rel += 2;
  int absolute = rel[0] == '/';
  char cand[320];
  if (in->root[0] && !absolute) {
    static const char *const sub[] = { "EDIABAS/BIN/", "EC-APPS/INPA/CFGDAT/", "" };
    for (int i = 0; i < 3; i++) {
      snprintf(cand, sizeof cand, "%s/%s%s", in->root, sub[i], rel);
      normalise(cand);
      if (file_exists(in, cand)) return scopy(buf, size, cand), 0;
    }
  }
  snprintf(cand, sizeof cand, "%s", rel);
  normalise(cand);
  if (file_exists(in, cand)) return scopy(buf, size, cand), 0;
  return -1;
}

static const char *ini_text(ipx_inpa_t *in, const char *path) {
  for (int i = 0; i < N_INI; i++)
    if (in->ini[i].text && !strcmp(in->ini[i].path, path)) return in->ini[i].text;
  size_t len;
  uint8_t *p = in->ops->read_file ? in->ops->read_file(in, path, &len) : NULL;
  if (!p) return NULL;
  char *t = malloc(len + 1);
  if (!t) return free(p), NULL;
  memcpy(t, p, len), t[len] = 0;
  free(p);
  inifile_t *slot = &in->ini[0];
  for (int i = 0; i < N_INI; i++)
    if (!in->ini[i].text) { slot = &in->ini[i]; break; }
  free(slot->text);
  scopy(slot->path, sizeof slot->path, path);
  slot->text = t;
  return t;
}

/* getFirst(parse(text), section, key): '//' comments, trimmed, empty
 * values skipped, case-sensitive; 1 found. */
static int ini_get(const char *text, const char *section, const char *key, char *out, size_t size) {
  char cur[128] = "";
  for (const char *line = text; line && *line;) {
    const char *nl = strchr(line, '\n');
    size_t n = nl ? (size_t)(nl - line) : strlen(line);
    char buf[512];
    if (n >= sizeof buf) n = sizeof buf - 1;
    memcpy(buf, line, n), buf[n] = 0;
    line = nl ? nl + 1 : NULL;
    char *c = strstr(buf, "//");
    if (c) *c = 0;
    char *s = buf;
    while (*s == ' ' || *s == '\t' || *s == '\r') s++;
    size_t l = strlen(s);
    while (l && (s[l - 1] == ' ' || s[l - 1] == '\t' || s[l - 1] == '\r')) s[--l] = 0;
    if (!l) continue;
    if (s[0] == '[' && s[l - 1] == ']' && l > 2 && !memchr(s + 1, ']', l - 2)) {
      s[l - 1] = 0;
      char *t = s + 1;
      while (*t == ' ' || *t == '\t') t++;
      size_t tl = strlen(t);
      while (tl && (t[tl - 1] == ' ' || t[tl - 1] == '\t')) t[--tl] = 0;
      scopy(cur, sizeof cur, t);
      continue;
    }
    char *eq = strchr(s, '=');
    if (!eq || !cur[0]) continue;
    *eq = 0;
    char *k = s, *v = eq + 1;
    size_t kl = strlen(k);
    while (kl && (k[kl - 1] == ' ' || k[kl - 1] == '\t')) k[--kl] = 0;
    while (*k == ' ' || *k == '\t') k++;
    while (*v == ' ' || *v == '\t') v++;
    if (!*v || !*k) continue;
    if (!strcmp(cur, section) && !strcmp(k, key)) {
      scopy(out, size, v);
      return 1;
    }
  }
  return 0;
}

/* ---- the Windows imports (native-imports) ---- */

static const char *config_get(ipx_inpa_t *in, const char *key) {
  char k[32];
  scopy(k, sizeof k, key);
  for (char *p = k; *p; p++)
    if (*p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
  for (int i = 0; i < in->n_config; i++)
    if (!strcmp(in->config[i].key, k)) return in->config[i].value;
  if (!strcmp(k, "ECUPATH")) return in->ecu_path;
  if (!strcmp(k, "INTERFACE")) return in->interface;
  if (!strcmp(k, "EDIABASINIPATH")) return in->ini_path;
  return ipx_sel(!strcmp(k, "APITRACE") || !strcmp(k, "IFHTRACE"), "0", "");
}

static void config_set(ipx_inpa_t *in, const char *key, const char *value) {
  char k[32];
  scopy(k, sizeof k, key);
  for (char *p = k; *p; p++)
    if (*p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
  int i;
  for (i = 0; i < in->n_config && strcmp(in->config[i].key, k); i++) {}
  if (i == in->n_config) {
    if (in->n_config == N_CONFIG) return;
    in->n_config++;
  }
  scopy(in->config[i].key, sizeof in->config[i].key, k);
  scopy(in->config[i].value, sizeof in->config[i].value, value);
}

/* The handler's answers: each OUT gets `s` (strings) or the return value
 * `ret`; as the TS's writeOut / returnIndex helpers. */
static int out_all(ipx_vm_t *vm, ipx_arg_t *a, uint8_t n, const char *sig, const char *s, double ret, int ret_is_len) {
  (void)sig;
  for (uint8_t i = 0; i < n; i++) {
    if (a[i].dir != IPX_OUT || !a[i].ref.is_ref) continue;
    int is_ret = i == n - 1 && strchr(sig, '%');
    int rc = 0;
    if (is_ret) rc = ipx_out_num(vm, &a[i], ret_is_len ? (double)strlen(s) : ret);
    else rc = ipx_out_str(vm, &a[i], s, strlen(s));
    if (rc) return rc;
  }
  return 0;
}

static int out_ret(ipx_vm_t *vm, ipx_arg_t *a, uint8_t n, const char *sig, double ret) {
  if (n && strchr(sig, '%') && a[n - 1].ref.is_ref) return ipx_out_num(vm, &a[n - 1], ret);
  return 0;
}

static int h_native(ipx_vm_t *vm, const char *name, const char *sig, ipx_arg_t *a, uint8_t n) {
  ipx_inpa_t *in = of(vm);
  char tmp[256];
  const char *fn = strstr(name, "::");
  fn = fn ? fn + 2 : name;
  /* the TS keys by the whole "dll::name"; the 16-bit kernel:: and user::
   * names have no handler there (left untouched) */
  int k32 = !strncmp(name, "kernel32::", 10), u32 = !strncmp(name, "user32::", 8), api = !strncmp(name, "api32.DLL::", 11);
#define IN(i) ((i) < n && a[i].dir == IPX_IN ? &a[i] : NULL)
#define STR(i) ipx_sel(IN(i) != NULL, IN(i) ? ipx_arg_str(&a[i]) : NULL, "")
#define NUM(i) (IN(i) ? ipx_to_number(&a[i].v) : 0)
  if (k32 && !strcmp(fn, "GetPrivateProfileStringA")) {
    char path[320];
    const char *ini = ipx_inpa_path(in, STR(5), path, sizeof path) ? NULL : ini_text(in, path);
    int size = (int)NUM(4);
    if (!size) size = 256;
    char v[256];
    if (!ini || !ini_get(ini, STR(0), STR(1), v, sizeof v)) scopy(v, sizeof v, STR(2));
    if (size - 1 >= 0 && (size_t)(size - 1) < strlen(v)) v[size - 1] = 0;
    return out_all(vm, a, n, sig, v, 0, 1);
  }
  if (k32 && !strcmp(fn, "GetPrivateProfileIntA")) {
    char path[320], v[64];
    const char *ini = ipx_inpa_path(in, STR(3), path, sizeof path) ? NULL : ini_text(in, path);
    double value = NUM(2);
    if (ini && ini_get(ini, STR(0), STR(1), v, sizeof v)) {
      const char *s = v, *end;
      while (*s == ' ' || *s == '\t') s++;
      double p = js_parse_int(s, &end);
      if (end != s) value = p;
    }
    return out_ret(vm, a, n, sig, value);
  }
  if (k32 && !strcmp(fn, "WritePrivateProfileStringA")) {
    logf_(in, "WritePrivateProfileStringA %s: not written (read-only)", STR(3));
    return out_ret(vm, a, n, sig, 0);
  }
  if (api && !strcmp(fn, "__apiGetConfig")) return out_all(vm, a, n, sig, config_get(in, STR(1)), 1, 0);
  if (api && !strcmp(fn, "__apiSetConfig")) {
    if (STR(1)[0]) config_set(in, STR(1), STR(2));
    return out_ret(vm, a, n, sig, 1);
  }
  if (u32 && !strcmp(fn, "wvsprintfA")) {
    format_many(STR(1), tmp, sizeof tmp);
    int first = 1;
    for (uint8_t i = 0; i < n; i++) {
      if (a[i].dir != IPX_OUT || !a[i].ref.is_ref) continue;
      int rc, is_ret = i == n - 1 && strchr(sig, '%');
      if (is_ret) rc = ipx_out_num(vm, &a[i], (double)strlen(tmp));
      else if (first) rc = ipx_out_str(vm, &a[i], tmp, strlen(tmp)), first = 0;
      else rc = ipx_out_num(vm, &a[i], 0);
      if (rc) return rc;
    }
    return 0;
  }
  if (u32 && (!strcmp(fn, "CharLowerA") || !strcmp(fn, "CharUpperA"))) {
    scopy(tmp, sizeof tmp, STR(0));
    int up = fn[4] == 'U';
    for (char *p = tmp; *p; p++) {
      if (up && *p >= 'a' && *p <= 'z') *p = (char)(*p - 32);
      if (!up && *p >= 'A' && *p <= 'Z') *p = (char)(*p + 32);
    }
    if (n && strchr(sig, '%') && a[n - 1].ref.is_ref) return ipx_out_str(vm, &a[n - 1], tmp, strlen(tmp));
    return 0;
  }
  if (k32 && !strcmp(fn, "GetTickCount")) return out_ret(vm, a, n, sig, (double)(in->ops->now_ms ? in->ops->now_ms(in) : 0));
  if (k32 && !strcmp(fn, "GetCurrentDirectoryA")) return out_all(vm, a, n, sig, in->cwd, 0, 1);
  if (k32 && !strcmp(fn, "SetCurrentDirectoryA")) {
    if (STR(0)[0]) scopy(in->cwd, sizeof in->cwd, STR(0));
    return out_ret(vm, a, n, sig, 1);
  }
  if (k32 && !strcmp(fn, "GetWindowsDirectoryA")) return out_all(vm, a, n, sig, "C:\\WINDOWS", 0, 1);
  if (k32 && !strcmp(fn, "GetEnvironmentVariableA")) return out_all(vm, a, n, sig, "", 0, 1);
  if (k32 && !strcmp(fn, "GetCommandLineA")) {
    if (n && strchr(sig, '%') && a[n - 1].ref.is_ref) return ipx_out_str(vm, &a[n - 1], "INPA.EXE", 8);
    return 0;
  }
  if (k32 && !strcmp(fn, "GetComputerNameA")) {
    int k = 0;
    for (uint8_t i = 0; i < n; i++) {
      if (a[i].dir != IPX_OUT || !a[i].ref.is_ref) continue;
      int rc, is_ret = i == n - 1 && strchr(sig, '%');
      if (is_ret) rc = ipx_out_num(vm, &a[i], 1);
      else if (!k++) rc = ipx_out_str(vm, &a[i], "NAVX", 4);
      else rc = ipx_out_num(vm, &a[i], 4);
      if (rc) return rc;
    }
    return 0;
  }
#undef IN
#undef STR
#undef NUM
  logf_(in, "[native-imports] no handler: %s", name);
  return 0;
}

/* ---- the system functions (dispatcher.ts) ---- */

static void toggles(ipx_inpa_t *in, ipx_dialog_t *d) {
  const ipx_screen_t *s = in->vm && in->vm->screen ? in->vm->screen->screen : NULL;
  d->n_toggles = 0;
  if (!s) return;
  for (uint16_t i = 0; i < s->n_lines && d->n_toggles < IPX_TOGGLES; i++)
    if (s->lines[i].func.h.size == 0 && s->lines[i].func.h.arg1[0]) d->toggles[d->n_toggles++] = s->lines[i].func.h.arg1;
}

/* togglelist with ArgNumFlag false: the picks ("1 3 4", 1-based) as their
 * masks (a LINE's arg2, "0xNN;0xNN;…") OR'd byte by byte, written back
 * as "0xNN;…" (toggle-list.ts). Single select keeps the first pick. */
static int hexval(int c) { return c >= '0' && c <= '9' ? c - '0' : (c | 0x20) >= 'a' && (c | 0x20) <= 'f' ? (c | 0x20) - 'a' + 10 : -1; }

static void toggle_masks(ipx_inpa_t *in, ipx_dialog_t *d) {
  const ipx_screen_t *s = in->vm->screen->screen;
  uint8_t out[32];
  int len = 0, nth = 0;
  memset(out, 0, sizeof out);
  for (const char *p = d->s1; *p;) {
    int k = 0;
    while (*p == ' ') p++;
    if (!*p) break;
    while (*p >= '0' && *p <= '9') k = k * 10 + (*p++ - '0');
    while (*p && *p != ' ') p++;
    if (k < 1 || k > d->n_toggles || (!d->multi && nth++)) continue;
    for (uint16_t i = 0, j = 0; i < s->n_lines; i++) {
      const char *m;
      if (s->lines[i].func.h.size || !s->lines[i].func.h.arg1[0] || ++j != (uint16_t)k) continue;
      m = s->lines[i].func.h.arg2;
      for (int b = 0; *m && b < (int)sizeof out; b++) {
        int v = 0, h;
        while (*m == ' ') m++;
        if (m[0] == '0' && (m[1] | 0x20) == 'x') m += 2;
        while ((h = hexval((unsigned char)*m)) >= 0) v = v * 16 + h, m++;
        out[b] |= (uint8_t)v;
        if (b + 1 > len) len = b + 1;
        while (*m && *m != ';') m++;
        if (*m == ';') m++;
      }
      break;
    }
  }
  d->s1[0] = 0;
  for (int b = 0, n = 0; b < len; b++) {
    if (b) d->s1[n++] = ';';
    n += snprintf(d->s1 + n, sizeof d->s1 - n, "0x%02X", out[b]);
  }
}

static int dialog(ipx_inpa_t *in, ipx_dialog_t *d) {
  int ok = in->ops->dialog ? in->ops->dialog(in, d) : 0;
  if (ok == IPX_PENDING) return in->parked = 1, 0; /* the handler's follow-up is overwritten on the repeat */
  in->ui->input_state = ok ? 0 : 1;
  changed(in);
  return ok;
}

static void dialog_init(ipx_dialog_t *d, int type, const char *title, const char *text) {
  memset(d, 0, sizeof *d);
  d->type = type, d->title = title, d->text = text;
  d->label1 = d->label2 = d->hmin1 = d->hmax1 = d->hmin2 = d->hmax2 = d->file = "";
}

static int h_sys_do(ipx_vm_t *vm, uint16_t slot, ipx_arg_t *a, uint8_t n) {
  ipx_inpa_t *in = of(vm);
  ipx_ui_t *u = in->ui;
  (void)n;
  if (vm->table != &ipx_sys_inpa) {
    logf_(in, "%s: no NCSEXPERT runtime here", vm->table->slots[slot].name);
    return 0;
  }
#define S(i) ipx_arg_str(&a[i])
#define I(i) ipx_arg_int(&a[i])
#define N(i) ipx_arg_num(&a[i])
#define B(i) ipx_arg_bool(&a[i])
  char t[512];
  ipx_dialog_t d;
  switch (slot) {
  case IPX_SYS_setmenutitle: scopy(u->menu_title, sizeof u->menu_title, S(0)); changed(in); return 0;
  case IPX_SYS_setitem: set_item(in, I(0), S(1), B(2)); return 0;
  case IPX_SYS_setitemrepeat:
    for (int i = 0; i < u->n_items; i++)
      if (u->items[i].item == I(0)) u->items[i].enabled = B(1), changed(in);
    return 0;
  case IPX_SYS_settitle: scopy(u->title, sizeof u->title, S(0)); changed(in); return 0;
  case IPX_SYS_setcolor: u->fg = I(0), u->bg = I(1); return 0;
  case IPX_SYS_clearrect: {
    int r = I(0) + u->line_base;
    buf_clear_rect(u, r, I(1), I(2), I(3));
    changed(in);
    return 0;
  }
  case IPX_SYS_blankscreen: elements_clear(u), buf_clear(u), changed(in); return 0;
  case IPX_SYS_text: paint(u, I(0) + u->line_base, I(1), S(2), u->fg, u->bg, 0); changed(in); return 0;
  case IPX_SYS_textout: paint(u, I(1) + u->line_base, I(2), S(0), u->fg, u->bg, 0); changed(in); return 0;
  case IPX_SYS_ftextout:
    paint(u, I(1) + u->line_base, I(2), S(0), u->fg, u->bg, (I(3) & 3) | (I(4) & 0x3f) << 2);
    changed(in);
    return 0;
  case IPX_SYS_ftextclear: buf_clear_rect(u, I(1) + u->line_base, I(2), (int)strlen(S(0)), 1); changed(in); return 0;
  case IPX_SYS_hexdump: return 0; /* the TS passes the int it popped as the data: nothing to show */
  case IPX_SYS_digitalout: digital_out(in, B(0), I(1), I(2), S(3), S(4)); return 0;
  case IPX_SYS_analogout: analog_out(in, a, 0); return 0;
  case IPX_SYS_multianalogout: analog_out(in, a, 1); return 0;
  case IPX_SYS_getinputstate: return ipx_out_num(vm, &a[0], u->input_state);
  case IPX_SYS_inputtext:
  case IPX_SYS_input2text:
    dialog_init(&d, IPX_D_TEXT, S(slot == IPX_SYS_inputtext ? 2 : 2), S(3));
    if (slot == IPX_SYS_inputtext) d.title = S(1), d.text = S(2);
    else d.two = 1, d.title = S(2), d.text = S(3), d.label1 = S(4), d.label2 = S(5);
    dialog(in, &d);
    if (ipx_out_str(vm, &a[0], d.s1, strlen(d.s1))) return -1;
    if (slot == IPX_SYS_input2text) return ipx_out_str(vm, &a[1], d.s2, strlen(d.s2));
    return 0;
  case IPX_SYS_inputnum:
  case IPX_SYS_inputint:
    dialog_init(&d, IPX_D_NUM, S(1), S(2));
    d.whole = slot == IPX_SYS_inputint, d.min1 = N(3), d.max1 = N(4);
    if (!dialog(in, &d) || d.n1 != d.n1 || d.n1 == 0) d.n1 = d.min1; /* Number(v) || min */
    return ipx_out_num(vm, &a[0], d.whole ? js_floor(d.n1) : d.n1);
  case IPX_SYS_input2int:
    dialog_init(&d, IPX_D_NUM, S(2), S(3));
    d.two = 1, d.whole = 1, d.label1 = S(4), d.label2 = S(5), d.min1 = N(6), d.max1 = N(7), d.min2 = N(8), d.max2 = N(9);
    if (!dialog(in, &d) || d.n1 != d.n1 || d.n1 == 0) d.n1 = d.min1;
    if (ipx_out_num(vm, &a[0], js_floor(d.n1))) return -1;
    return ipx_out_num(vm, &a[1], d.n2 == d.n2 ? js_floor(d.n2) : d.min2);
  case IPX_SYS_inputhex:
    dialog_init(&d, IPX_D_HEX, S(1), S(2));
    d.hmin1 = S(3), d.hmax1 = S(4);
    if (!dialog(in, &d) || !d.s1[0]) scopy(d.s1, sizeof d.s1, d.hmin1);
    return ipx_out_str(vm, &a[0], d.s1, strlen(d.s1));
  case IPX_SYS_input2hex:
  case IPX_SYS_input2hexnum:
    dialog_init(&d, IPX_D_HEX, S(2), S(3));
    d.two = 1, d.label1 = S(4), d.label2 = S(5), d.hmin1 = S(6), d.hmax1 = S(7);
    d.second_num = slot == IPX_SYS_input2hexnum;
    if (d.second_num) d.min2 = N(8), d.max2 = N(9);
    else d.hmin2 = S(8), d.hmax2 = S(9);
    if (!dialog(in, &d) || !d.s1[0]) scopy(d.s1, sizeof d.s1, d.hmin1);
    if (ipx_out_str(vm, &a[0], d.s1, strlen(d.s1))) return -1;
    if (d.second_num) return ipx_out_num(vm, &a[1], d.n2 == d.n2 ? d.n2 : d.min2);
    if (!d.s2[0]) scopy(d.s2, sizeof d.s2, d.hmin2);
    return ipx_out_str(vm, &a[1], d.s2, strlen(d.s2));
  case IPX_SYS_inputdigital:
    dialog_init(&d, IPX_D_DIGITAL, S(1), S(2));
    d.label1 = S(3), d.label2 = S(4);
    dialog(in, &d);
    return ipx_out_bool(vm, &a[0], d.b);
  case IPX_SYS_messagebox:
  case IPX_SYS_infobox:
    dialog_init(&d, IPX_D_MESSAGE, S(0), S(1));
    dialog(in, &d);
    return 0;
  case IPX_SYS_togglelist:
    dialog_init(&d, IPX_D_TOGGLE, "Please select the objects to be controlled", "");
    d.multi = B(0);
    toggles(in, &d);
    if (dialog(in, &d) && !B(1) && d.n_toggles) toggle_masks(in, &d);
    return ipx_out_str(vm, &a[2], d.s1, strlen(d.s1));
  case IPX_SYS_select:
    dialog_init(&d, IPX_D_TOGGLE, "Please select the objects to be controlled", "");
    d.multi = B(0);
    toggles(in, &d);
    if (d.n_toggles) dialog(in, &d);
    return 0;
  case IPX_SYS_deselect: case IPX_SYS_start: case IPX_SYS_stop: return 0; /* the control session: nothing reads it */
  case IPX_SYS_scriptselect:
    dialog_init(&d, IPX_D_SCRIPT, "Select script", S(0));
    d.file = S(0);
    if (dialog(in, &d) && d.s1[0]) {
      scopy(in->next, sizeof in->next, d.s1);
      ipx_vm_stop(vm);
    }
    return 0;
  case IPX_SYS_userboxopen: {
    ipx_userbox_t *bx = box(u, I(0));
    for (int i = 0; !bx && i < IPX_BOXES; i++)
      if (!u->boxes[i].used) bx = &u->boxes[i];
    if (!bx) bx = &u->boxes[0];
    memset(bx, 0, sizeof *bx);
    bx->used = 1, bx->num = I(0), bx->row = I(1), bx->col = I(2), bx->height = I(3), bx->width = I(4);
    bx->fg = (uint8_t)u->fg, bx->bg = (uint8_t)u->bg;
    scopy(bx->title, sizeof bx->title, S(5));
    changed(in);
    return 0;
  }
  case IPX_SYS_userboxclose: {
    ipx_userbox_t *bx = box(u, I(0));
    if (bx) bx->used = 0;
    changed(in);
    return 0;
  }
  case IPX_SYS_userboxftextout: {
    ipx_userbox_t *bx = box(u, I(0));
    if (bx && bx->n_lines < IPX_BOX_LINES) {
      ipx_boxline_t *l = &bx->lines[bx->n_lines++];
      l->row = I(2), l->col = I(3), l->fg = (uint8_t)I(4), l->bg = (uint8_t)I(5);
      scopy(l->text, sizeof l->text, S(1));
      changed(in);
    }
    return 0;
  }
  case IPX_SYS_userboxclear: {
    ipx_userbox_t *bx = box(u, I(0));
    if (bx) bx->n_lines = 0, changed(in);
    return 0;
  }
  case IPX_SYS_userboxsetcolor: {
    ipx_userbox_t *bx = box(u, I(0));
    if (bx) bx->fg = (uint8_t)I(1), bx->bg = (uint8_t)I(2), changed(in);
    return 0;
  }
  case IPX_SYS_viewopen: {
    memfile_t *m = memfile(in, S(0), 0);
    char path[320];
    uint8_t *data = NULL;
    size_t len = 0;
    if (!m && !ipx_inpa_path(in, S(0), path, sizeof path) && in->ops->read_file) data = in->ops->read_file(in, path, &len);
    dialog_init(&d, IPX_D_VIEW, S(1), "");
    d.view = m ? m->data : (const char *)data, d.view_len = m ? m->len : len;
    if (!d.view) d.view = "", d.view_len = 0;
    dialog(in, &d);
    free(data);
    return 0;
  }
  case IPX_SYS_viewclose: case IPX_SYS_winhelp: case IPX_SYS_winhelpkey: case IPX_SYS_callwin: return 0;
  case IPX_SYS_simnum: case IPX_SYS_simdigital: return 0; /* no simulation provider */
  /* EDIABAS */
  case IPX_SYS_INPAapiInit: case IPX_SYS_INPAapiEnd: return 0;
  case IPX_SYS_INPAapiJob: ediabas_job(in, S(0), S(1), S(2), S(3)); return 0;
  case IPX_SYS_INPAapiResultText: inpa_result_text(in, S(1), I(2), S(3), t, sizeof t); return ipx_out_str(vm, &a[0], t, strlen(t));
  case IPX_SYS_INPAapiResultInt: return ipx_out_num(vm, &a[0], inpa_result_int(in, S(1), I(2)));
  case IPX_SYS_INPAapiResultSets: return ipx_out_num(vm, &a[0], in->ops->sets ? in->ops->sets(in) : 0);
  case IPX_SYS_INPAapiResultDigital: return ipx_out_bool(vm, &a[0], inpa_result_digital(in, S(1), I(2)));
  case IPX_SYS_INPAapiResultAnalog: return ipx_out_num(vm, &a[0], inpa_result_real(in, S(1), I(2)));
  case IPX_SYS_INPAapiResultBinary: return 0;
  case IPX_SYS_INPAapiCheckJobStatus: return 0; /* the TS returns whether it matches; nothing reads it */
  case IPX_SYS_INPAapiFsLesen: case IPX_SYS_INPAapiFsLesen2: fs_lesen(in, S(0), S(1)); return 0;
  case IPX_SYS_INPAapiFsMode:
    in->fs_mode = I(0);
    scopy(in->fs_job, sizeof in->fs_job, ipx_sel(S(4)[0], S(4), "FS_LESEN"));
    return 0;
  /* INP1 (inp1-adapter.ts) */
  case IPX_SYS_INP1apiInit: return ipx_out_bool(vm, &a[0], 1);
  case IPX_SYS_INP1apiEnd: return 0;
  case IPX_SYS_INP1apiJob: in->inp1_state = 1; ediabas_job(in, S(0), S(1), S(2), S(3)); return 0;
  case IPX_SYS_INP1apiState: return ipx_out_num(vm, &a[0], in->inp1_state);
  case IPX_SYS_INP1apiResultText:
    if (ipx_out_bool(vm, &a[0], has(in, S(2), I(3)))) return -1;
    inpa_result_text(in, S(2), I(3), S(4), t, sizeof t);
    return ipx_out_str(vm, &a[1], t, strlen(t));
  case IPX_SYS_INP1apiResultInt:
    if (ipx_out_bool(vm, &a[0], has(in, S(2), I(3)))) return -1;
    return ipx_out_num(vm, &a[1], inpa_result_int(in, S(2), I(3)));
  case IPX_SYS_INP1apiResultSets: {
    int sets = in->ops->sets ? in->ops->sets(in) : 0;
    if (ipx_out_bool(vm, &a[0], sets > 0)) return -1;
    return ipx_out_num(vm, &a[1], sets);
  }
  case IPX_SYS_INP1apiResultReal:
    if (ipx_out_bool(vm, &a[0], has(in, S(2), I(3)))) return -1;
    return ipx_out_num(vm, &a[1], inpa_result_real(in, S(2), I(3)));
  case IPX_SYS_INP1apiResultBinary: return ipx_out_bool(vm, &a[0], has(in, S(1), I(2)));
  case IPX_SYS_INP1apiErrorCode: return ipx_out_num(vm, &a[0], in->inp1_error);
  case IPX_SYS_INP1apiErrorText: return ipx_out_str(vm, &a[0], in->inp1_error_text, strlen(in->inp1_error_text));
  default:
    /* print, PEM, DTM, SPS and the rest: the null providers do nothing */
    return 0;
  }
#undef S
#undef I
#undef N
#undef B
}

/* ---- the VM's host ---- */

/* A handler whose op answered IPX_PENDING runs on with defaults (nothing but OUT arguments and local
 * state, all rewritten when the call is repeated); the call then parks. */
static int h_sys(ipx_vm_t *vm, uint16_t slot, ipx_arg_t *a, uint8_t n) {
  ipx_inpa_t *in = of(vm);
  in->parked = 0;
  int rc = h_sys_do(vm, slot, a, n);
  if (in->parked) {
    in->parked = 0;
    return IPX_PENDING;
  }
  return rc;
}

static uint32_t h_now(ipx_vm_t *vm) { ipx_inpa_t *in = of(vm); return in->ops->now_ms ? in->ops->now_ms(in) : 0; }
static void h_sleep(ipx_vm_t *vm, uint32_t ms) { ipx_inpa_t *in = of(vm); if (in->ops->sleep_ms) in->ops->sleep_ms(in, ms); }
static int h_wait(ipx_vm_t *vm, uint32_t ms) { ipx_inpa_t *in = of(vm); return in->ops->wait_ms ? in->ops->wait_ms(in, ms) : IPX_UNHANDLED; }
static void h_clock(ipx_vm_t *vm, int tm[6]) { ipx_inpa_t *in = of(vm); if (in->ops->clock) in->ops->clock(in, tm); }
static void h_log(ipx_vm_t *vm, const char *msg) { ipx_inpa_t *in = of(vm); if (in->ops->log) in->ops->log(in, msg); }
static void h_set_screen(ipx_vm_t *vm, uint16_t id, int f) { ui_set_screen(of(vm), id, f); }
static void h_total(ipx_vm_t *vm, uint16_t n) {
  ipx_inpa_t *in = of(vm);
  in->ui->total_lines = n;
  clamp_first(in->ui);
  changed(in);
}
static int h_first(ipx_vm_t *vm) { return of(vm)->ui->first_visible; }
static int h_count(ipx_vm_t *vm) { return of(vm)->ui->visible_count; }
static void h_base(ipx_vm_t *vm, int row) { of(vm)->ui->line_base = row; }
static void h_clear(ipx_vm_t *vm, int r, int c, int w, int h) {
  ipx_inpa_t *in = of(vm);
  buf_clear_rect(in->ui, r + in->ui->line_base, c, w, h);
  changed(in);
}
static void h_blank(ipx_vm_t *vm) {
  ipx_inpa_t *in = of(vm);
  elements_clear(in->ui), buf_clear(in->ui), changed(in);
}
static void h_menu(ipx_vm_t *vm, uint16_t id) {
  ipx_inpa_t *in = of(vm);
  in->ui->menu = id, in->ui->n_items = 0;
  changed(in);
}
static void h_item(ipx_vm_t *vm, int item, const char *text, int en) { set_item(of(vm), item, text, en); }

static const ipx_host_t host = {
  .sys = h_sys, .native = h_native, .now_ms = h_now, .sleep_ms = h_sleep, .wait_ms = h_wait, .clock = h_clock, .log = h_log,
  .set_screen = h_set_screen, .set_total_lines = h_total, .first_visible_line = h_first,
  .visible_line_count = h_count, .set_line_base_row = h_base, .clear_rect = h_clear,
  .blank_screen = h_blank, .set_menu = h_menu, .set_item = h_item,
};

/* ---- the API ---- */

ipx_inpa_t *ipx_inpa_new(const ipx_inpa_ops_t *ops, const ipx_inpa_config_t *cfg, void *user) {
  ipx_inpa_t *in = calloc(1, sizeof *in);
  if (!in) return NULL;
  if (!(in->ui = calloc(1, sizeof *in->ui))) return free(in), NULL;
  in->ops = ops, in->user = user;
  if (cfg) {
    scopy(in->root, sizeof in->root, ipx_sel(cfg->root != NULL, cfg->root, ""));
    scopy(in->ecu_path, sizeof in->ecu_path, ipx_sel(cfg->ecu_path != NULL, cfg->ecu_path, ""));
    scopy(in->interface, sizeof in->interface, ipx_sel(cfg->interface != NULL, cfg->interface, ""));
    scopy(in->ini_path, sizeof in->ini_path, ipx_sel(cfg->ini_path != NULL, cfg->ini_path, ""));
  }
  scopy(in->fs_job, sizeof in->fs_job, "FS_LESEN");
  scopy(in->cwd, sizeof in->cwd, in->root);
  in->ui->screen = in->ui->menu = -1, in->ui->fg = 1;
  strcpy(in->ui->title, "INPA");
  buf_clear(in->ui);
  return in;
}

static void unload(ipx_inpa_t *in) {
  ipx_vm_free(in->vm);
  in->vm = NULL;
  if (in->loaded == 1) ipx_free(&in->file); /* 2: borrowed (ipx_inpa_start_file) */
  in->loaded = 0;
}

void ipx_inpa_free(ipx_inpa_t *in) {
  if (!in) return;
  unload(in);
  for (int i = 0; i < N_FILES; i++) free(in->files[i].data);
  for (int i = 0; i < N_INI; i++) free(in->ini[i].text);
  free(in->ui);
  free(in);
}

void *ipx_inpa_user(const ipx_inpa_t *in) { return in->user; }
const ipx_ui_t *ipx_inpa_ui(const ipx_inpa_t *in) { return in->ui; }
ipx_vm_t *ipx_inpa_vm(const ipx_inpa_t *in) { return in->vm; }
const char *ipx_inpa_error(const ipx_inpa_t *in) { return in->err; }
const char *ipx_inpa_next(const ipx_inpa_t *in) { return in->next; }

int ipx_inpa_start(ipx_inpa_t *in, const uint8_t *ipo, size_t len) {
  unload(in);
  in->err[0] = in->next[0] = 0;
  /* a new script: the screen as INPA starts one */
  int visible = in->ui->visible_count;
  memset(in->ui, 0, sizeof *in->ui);
  in->ui->screen = in->ui->menu = -1, in->ui->fg = 1, in->ui->visible_count = visible;
  strcpy(in->ui->title, "INPA");
  buf_clear(in->ui);
  if (ipx_parse(&in->file, ipo, len, in->err, sizeof in->err)) return -1;
  in->loaded = 1;
  if (!(in->vm = ipx_vm_new(&in->file, NULL, &host, in))) return scopy(in->err, sizeof in->err, "out of memory"), -1;
  int rc = ipx_vm_run(in->vm);
  if (rc && rc != IPX_PENDING) {
    scopy(in->err, sizeof in->err, ipx_vm_error(in->vm));
    return -1;
  }
  changed(in);
  return 0; /* parked on the host (IPX_PENDING): ipx_inpa_parked(), then tick */
}

int ipx_inpa_start_file(ipx_inpa_t *in, const ipx_file_t *f) {
  unload(in);
  in->err[0] = in->next[0] = 0;
  int visible = in->ui->visible_count;
  memset(in->ui, 0, sizeof *in->ui);
  in->ui->screen = in->ui->menu = -1, in->ui->fg = 1, in->ui->visible_count = visible;
  strcpy(in->ui->title, "INPA");
  buf_clear(in->ui);
  in->file = *f;
  in->loaded = 2;
  if (!(in->vm = ipx_vm_new(&in->file, NULL, &host, in))) return scopy(in->err, sizeof in->err, "out of memory"), -1;
  int rc = ipx_vm_run(in->vm);
  if (rc && rc != IPX_PENDING) {
    scopy(in->err, sizeof in->err, ipx_vm_error(in->vm));
    return -1;
  }
  changed(in);
  return 0;
}
int ipx_inpa_tick(ipx_inpa_t *in) { return in->vm ? ipx_vm_tick(in->vm) : 0; }
int ipx_inpa_parked(const ipx_inpa_t *in) { return in->vm && ipx_vm_parked(in->vm); }

void ipx_inpa_key(ipx_inpa_t *in, int item) {
  if (!in->vm) return;
  for (int i = 0; i < in->ui->n_items; i++)
    if (in->ui->items[i].item == item && in->ui->items[i].enabled) {
      ipx_vm_menu_key(in->vm, item);
      return;
    }
}

/* ---- scriptselect's list (script-select.ts) ---- */

typedef struct { char *section, *description; int parent, n_parts, done; } snode_t;

static int parts(const char *s) {
  int n = 1;
  for (; *s; s++) n += *s == '_';
  return n;
}

/* localeCompare, near enough: case-insensitive, then by case */
static int lcmp(const char *a, const char *b) {
  for (const char *x = a, *y = b;; x++, y++) {
    int cx = *x >= 'A' && *x <= 'Z' ? *x + 32 : (uint8_t)*x, cy = *y >= 'A' && *y <= 'Z' ? *y + 32 : (uint8_t)*y;
    if (cx != cy) return cx - cy;
    if (!*x) break;
  }
  return strcmp(b, a); /* lower case first */
}

static char *trim(char *s) {
  while (*s == ' ' || *s == '\t' || *s == '\r') s++;
  size_t n = strlen(s);
  while (n && (s[n - 1] == ' ' || s[n - 1] == '\t' || s[n - 1] == '\r')) s[--n] = 0;
  return s;
}

int ipx_inpa_scripts(ipx_inpa_t *in, const char *file, ipx_scripts_t *out) {
  memset(out, 0, sizeof *out);
  char path[320];
  size_t len;
  if (ipx_inpa_path(in, file, path, sizeof path) || !in->ops->read_file) return -1;
  uint8_t *data = in->ops->read_file(in, path, &len);
  if (!data) return -1;
  char *buf = malloc(len + 1);
  if (!buf) return free(data), -1;
  memcpy(buf, data, len), buf[len] = 0;
  free(data);
  /* parse: sections (first DESCRIPTION) and ENTRY lines, in file order */
  int cap_n = 16, cap_e = 64, n = 0, ne = 0;
  snode_t *nodes = malloc((size_t)cap_n * sizeof *nodes);
  ipx_script_entry_t *ents = malloc((size_t)cap_e * sizeof *ents);
  if (!nodes || !ents) goto fail;
  int cur = -1;
  for (char *line = buf; line && *line;) {
    char *nl = strchr(line, '\n');
    if (nl) *nl = 0;
    char *next = nl ? nl + 1 : NULL;
    char *c = strstr(line, "//");
    if (c) *c = 0;
    char *t = trim(line);
    size_t l = strlen(t);
    if (l > 2 && t[0] == '[' && t[l - 1] == ']' && !memchr(t + 1, ']', l - 2)) {
      t[l - 1] = 0;
      char *name = trim(t + 1);
      cur = -1;
      for (int i = 0; i < n; i++)
        if (!strcmp(nodes[i].section, name)) cur = i;
      if (cur < 0) {
        if (n == cap_n) {
          snode_t *p = realloc(nodes, (size_t)(cap_n *= 2) * sizeof *nodes);
          if (!p) goto fail;
          nodes = p;
        }
        nodes[n].section = name, nodes[n].description = NULL, nodes[n].parent = -1, nodes[n].n_parts = parts(name), nodes[n].done = 0;
        cur = n++;
      }
    } else if (cur >= 0 && (c = strchr(t, '='))) {
      *c = 0;
      char *k = trim(t), *v = trim(c + 1);
      if (*k && *v) {
        if (!strcmp(k, "DESCRIPTION") && !nodes[cur].description) nodes[cur].description = v;
        if (!strcmp(k, "ENTRY")) {
          if (ne == cap_e) {
            ipx_script_entry_t *p = realloc(ents, (size_t)(cap_e *= 2) * sizeof *ents);
            if (!p) goto fail;
            ents = p;
          }
          ipx_script_entry_t *e = &ents[ne++];
          e->node = cur;
          char *f1 = strchr(v, ','), *f2 = f1 ? strchr(f1 + 1, ',') : NULL;
          char *f3 = f2 ? strchr(f2 + 1, ',') : NULL; /* split(",", 3): the rest is dropped */
          if (f1) *f1 = 0;
          if (f2) *f2 = 0;
          if (f3) *f3 = 0;
          e->ipo = trim(v), e->text = ipx_sel(f1 != NULL, f1 ? trim(f1 + 1) : NULL, ""), e->extra = ipx_sel(f2 != NULL, f2 ? trim(f2 + 1) : NULL, "");
        }
      }
    }
    line = next;
  }
  if (!n) goto fail;
  /* the root: the fewest parts, then by name */
  int root = 0;
  for (int i = 1; i < n; i++)
    if (nodes[i].n_parts < nodes[root].n_parts || (nodes[i].n_parts == nodes[root].n_parts && lcmp(nodes[i].section, nodes[root].section) < 0)) root = i;
  for (int i = 0; i < n; i++) {
    if (i == root) continue;
    char cand[128];
    scopy(cand, sizeof cand, nodes[i].section);
    nodes[i].parent = root;
    for (char *u = strrchr(cand, '_'); u; u = strrchr(cand, '_')) {
      *u = 0;
      int found = -1;
      for (int k = 0; k < n; k++)
        if (!strcmp(nodes[k].section, cand)) found = k;
      if (found >= 0) {
        nodes[i].parent = found;
        break;
      }
    }
  }
  /* depth-first, children by name */
  out->nodes = malloc((size_t)n * sizeof *out->nodes);
  int *map = malloc((size_t)n * sizeof *map), *stack = malloc((size_t)n * 2 * sizeof *stack);
  if (!out->nodes || !map || !stack) {
    free(map), free(stack);
    goto fail;
  }
  int sp = 0, o = 0;
  stack[sp++] = root;
  while (sp) {
    int k = stack[--sp];
    if (nodes[k].done) continue;
    nodes[k].done = 1;
    map[k] = o;
    ipx_script_node_t *dst = &out->nodes[o++];
    dst->section = nodes[k].section, dst->description = ipx_sel(nodes[k].description != NULL, nodes[k].description, "");
    dst->parent = nodes[k].parent >= 0 ? map[nodes[k].parent] : -1;
    dst->depth = dst->parent >= 0 ? out->nodes[dst->parent].depth + 1 : 0;
    /* children pushed in reverse name order, so they pop in order */
    int kids[256], nk = 0;
    for (int i = 0; i < n && nk < 256; i++)
      if (nodes[i].parent == k && !nodes[i].done) kids[nk++] = i;
    for (int a = 1; a < nk; a++)
      for (int b = a; b > 0 && lcmp(nodes[kids[b - 1]].section, nodes[kids[b]].section) > 0; b--) {
        int tmp = kids[b];
        kids[b] = kids[b - 1], kids[b - 1] = tmp;
      }
    for (int i = nk - 1; i >= 0; i--) stack[sp++] = kids[i];
  }
  out->n_nodes = o;
  for (int i = 0; i < ne; i++) ents[i].node = nodes[ents[i].node].done ? map[ents[i].node] : 0;
  free(map), free(stack), free(nodes);
  out->buf = buf, out->entries = ents, out->n_entries = ne;
  return 0;
fail:
  free(nodes), free(ents), free(buf), free(out->nodes);
  memset(out, 0, sizeof *out);
  return -1;
}

void ipx_scripts_free(ipx_scripts_t *s) {
  free(s->buf), free(s->nodes), free(s->entries);
  memset(s, 0, sizeof *s);
}
