/*
 * The system functions the VM runs itself: inpax's internal-functions.ts.
 * Matched to the table's slots by name, so NCSEXPER's CABI table gets the
 * same strcat, timers, conversions … under its own ids (docs/
 * system-functions.md). Everything else goes to the host.
 */
#include "vm_internal.h"

#include "jsnum.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
  B_NONE, B_SETTIMER, B_TESTTIMER, B_EXIT, B_DELAY, B_GETDATE, B_GETTIME, B_STRCAT, B_STRLEN, B_MIDSTR,
  B_REALTOSTRING, B_STRINGTOREAL, B_INTTOSTRING, B_STRINGTOINT, B_HEXCONVERT, B_REALTOINT, B_INTTOREAL,
  B_BYTETOINT, B_INTTOLONG, B_LONGTOREAL, B_FILEOPEN, B_FILECLOSE, B_FILEWRITE, B_FILEREAD, B_BINARYDATA,
  B_SETMENU, B_SETSCREEN, B_SETSTATEMACHINE, B_SETSTATE, B_CALLSTATEMACHINE, B_RETURNSTATEMACHINE,
  B_GETAPISTRING, B_NOOP, B_MIDSTR1,
};

static const struct { const char *name; uint8_t b; } builtins[] = {
  {"settimer", B_SETTIMER}, {"testtimer", B_TESTTIMER}, {"exit", B_EXIT}, {"exitwindows", B_EXIT},
  {"delay", B_DELAY}, {"CDHDelay", B_DELAY}, {"getdate", B_GETDATE}, {"gettime", B_GETTIME},
  {"strcat", B_STRCAT}, {"strlen", B_STRLEN}, {"midstr", B_MIDSTR}, {"realtostring", B_REALTOSTRING},
  {"stringtoreal", B_STRINGTOREAL}, {"inttostring", B_INTTOSTRING}, {"stringtoint", B_STRINGTOINT},
  {"hexconvert", B_HEXCONVERT}, {"realtoint", B_REALTOINT}, {"inttoreal", B_INTTOREAL},
  {"bytetoint", B_BYTETOINT}, {"inttolong", B_INTTOLONG}, {"longtoreal", B_LONGTOREAL},
  {"fileopen", B_FILEOPEN}, {"fileclose", B_FILECLOSE}, {"filewrite", B_FILEWRITE}, {"fileread", B_FILEREAD},
  {"GetBinaryDataString", B_BINARYDATA}, {"setmenu", B_SETMENU}, {"setscreen", B_SETSCREEN},
  {"setstatemachine", B_SETSTATEMACHINE}, {"setstate", B_SETSTATE}, {"callstatemachine", B_CALLSTATEMACHINE},
  {"returnstatemachine", B_RETURNSTATEMACHINE}, {"getapistring", B_GETAPISTRING},
  /* stubs in the TS too */
  {"setjobstatus", B_NOOP}, {"scriptchange", B_NOOP}, {"control", B_NOOP}, {"CreateStructure", B_NOOP},
  {"SetStructureMode", B_NOOP}, {"StructureByte", B_NOOP}, {"StructureInt", B_NOOP}, {"StructureLong", B_NOOP},
  {"StructureString", B_NOOP}, {"StrArrayCreate", B_NOOP}, {"StrArrayDestroy", B_NOOP}, {"StrArrayWrite", B_NOOP},
  {"StrArrayRead", B_NOOP}, {"StrArrayGetElementCount", B_NOOP}, {"StrArrayDelete", B_NOOP},
};

int ipx_builtins_init(ipx_vm_t *vm) {
  vm->builtin = calloc(vm->table->n ? vm->table->n : 1, 1);
  if (!vm->builtin) return -1;
  for (uint16_t s = 0; s < vm->table->n; s++) {
    const char *name = vm->table->slots[s].name;
    if (!name) continue;
    for (size_t i = 0; i < sizeof builtins / sizeof *builtins; i++)
      if (!strcmp(builtins[i].name, name)) vm->builtin[s] = builtins[i].b;
    /* NCSEXPER's midstr counts from 1 (ncsx cabi-syscall-overrides.ts) */
    if (vm->table == &ipx_sys_cabi && vm->builtin[s] == B_MIDSTR) vm->builtin[s] = B_MIDSTR1;
  }
  return 0;
}

static void file_drop(ipx_vm_t *vm) {
  for (uint32_t i = 0; i < vm->n_file_lines; i++)
    if (!--vm->file_lines[i]->rc) free(vm->file_lines[i]);
  free(vm->file_lines);
  vm->file_lines = NULL, vm->n_file_lines = 0, vm->file_read = 0, vm->file_open = 0;
}

void ipx_builtins_free(ipx_vm_t *vm) { file_drop(vm); }

static int out_str(ipx_vm_t *vm, const ipx_arg_t *a, const char *s) { return ipx_out_str(vm, a, s, strlen(s)); }

static int out_js_number(ipx_vm_t *vm, const ipx_arg_t *a, double n) {
  char buf[48];
  ipx_js_number(n, buf, sizeof buf);
  return out_str(vm, a, buf);
}

static int js_space(int c) { return c == ' ' || (c >= '\t' && c <= '\r') || c == 0xa0; }

/* parseInt(s, 10), NaN as 0 (the TS's `|| 0`) */
static double parse_int10(const char *s) {
  while (js_space((uint8_t)*s)) s++;
  int neg = *s == '-';
  if (*s == '+' || *s == '-') s++;
  double v = 0;
  int any = 0;
  for (; *s >= '0' && *s <= '9'; s++) v = v * 10 + (*s - '0'), any = 1;
  return any ? (neg ? -v : v) : 0;
}

/* parseFloat(s), NaN as 0 */
static double parse_float(const char *s) {
  while (js_space((uint8_t)*s)) s++;
  const char *p = s;
  if (*p == '+' || *p == '-') p++;
  if (!strncmp(p, "Infinity", 8)) return js_inf(*s == '-');
  const char *end;
  double v = js_parse_decimal(s, &end);
  return v == 0 ? 0 : v; /* -0 || 0 is 0 */
}

static int midstr(ipx_vm_t *vm, ipx_arg_t *out, const char *s, double start, double len) {
  /* String.prototype.substr */
  double size = (double)strlen(s);
  if (start != start) start = 0;
  start = js_trunc(start);
  if (start < 0) start = start + size < 0 ? 0 : start + size;
  if (len != len) len = 0;
  len = js_trunc(len);
  double end = start + len < size ? start + len : size;
  if (start >= size || end <= start) return out_str(vm, out, "");
  return ipx_out_str(vm, out, s + (size_t)start, (size_t)(end - start));
}

/* CABI's midstr: FirstIndex from 1, as String.prototype.substring */
static int midstr1(ipx_vm_t *vm, ipx_arg_t *out, const char *s, double first, double count) {
  double size = (double)strlen(s), start = first - 1 > 0 ? first - 1 : 0, n = count > 0 ? count : 0;
  if (start != start) start = 0;
  if (n != n) n = 0;
  double a = start < size ? js_trunc(start) : size, b = start + n < size ? js_trunc(start + n) : size;
  if (b < a) { double t = a; a = b, b = t; }
  return ipx_out_str(vm, out, s + (size_t)a, (size_t)(b - a));
}

static int hexconvert(ipx_vm_t *vm, ipx_arg_t *a) {
  double num = 0;
  int any = 0;
  for (const char *p = ipx_arg_str(&a[0]); *p; p++) {
    int c = *p, d = c >= '0' && c <= '9' ? c - '0' : (c | 0x20) >= 'a' && (c | 0x20) <= 'f' ? (c | 0x20) - 'a' + 10 : -1;
    if (d >= 0) num = num * 16 + d, any = 1;
  }
  int32_t v = any ? ipx_int32(num) : 0;
  if (ipx_out_num(vm, &a[1], (v >> 24) & 0xff)) return -1;
  if (ipx_out_num(vm, &a[2], (v >> 16) & 0xff)) return -1;
  if (ipx_out_num(vm, &a[3], (v >> 8) & 0xff)) return -1;
  return ipx_out_num(vm, &a[4], v & 0xff);
}

static int delay(ipx_vm_t *vm, double ms) {
  if (!(ms > 0)) return 0;
  if (vm->host->wait_ms) {
    int r = vm->host->wait_ms(vm, (uint32_t)ms); /* 0, IPX_PENDING, -1, IPX_UNHANDLED */
    if (r != IPX_UNHANDLED) return r;
  }
  if (vm->host->sleep_ms) {
    vm->host->sleep_ms(vm, (uint32_t)ms);
    return 0;
  }
  if (!vm->host->now_ms) return 0;
  uint32_t t0 = ipx_now(vm);
  while (ipx_now(vm) - t0 < (uint32_t)ms) { /* busy wait, as the TS */ }
  return 0;
}

static int date_time(ipx_vm_t *vm, const ipx_arg_t *out, int time) {
  int tm[6] = { 1, 1, 1970, 0, 0, 0 };
  if (vm->host->clock) vm->host->clock(vm, tm);
  char buf[16];
  if (time) snprintf(buf, sizeof buf, "%02d:%02d:%02d", tm[3], tm[4], tm[5]);
  else snprintf(buf, sizeof buf, "%02d.%02d.%d", tm[0], tm[1], tm[2]);
  return out_str(vm, out, buf);
}

int ipx_builtin(ipx_vm_t *vm, int b, ipx_arg_t *a, uint8_t n) {
  (void)n;
  switch (b) {
  case B_SETTIMER: return ipx_set_timer(vm, ipx_arg_int(&a[0]), js_floor(ipx_arg_num(&a[1])));
  case B_TESTTIMER: return ipx_out_bool(vm, &a[1], ipx_test_timer(vm, ipx_arg_int(&a[0])));
  case B_EXIT:
    ipx_vm_stop(vm);
    if (vm->host->exited) vm->host->exited(vm);
    return 0;
  case B_DELAY: return delay(vm, ipx_arg_num(&a[0]));
  case B_GETDATE: return date_time(vm, &a[0], 0);
  case B_GETTIME: return date_time(vm, &a[0], 1);
  case B_STRCAT: {
    const char *l = ipx_arg_str(&a[1]), *r = ipx_arg_str(&a[2]);
    size_t ll = strlen(l), rl = strlen(r);
    char *s = malloc(ll + rl + 1);
    if (!s) return ipx_vm_fail(vm, "out of memory");
    memcpy(s, l, ll), memcpy(s + ll, r, rl + 1);
    int rc = ipx_out_str(vm, &a[0], s, ll + rl);
    free(s);
    return rc;
  }
  case B_STRLEN: return ipx_out_num(vm, &a[0], (double)strlen(ipx_arg_str(&a[1])));
  case B_MIDSTR: return midstr(vm, &a[0], ipx_arg_str(&a[1]), ipx_arg_num(&a[2]), ipx_arg_num(&a[3]));
  case B_MIDSTR1: return midstr1(vm, &a[0], ipx_arg_str(&a[1]), ipx_arg_num(&a[2]), ipx_arg_num(&a[3]));
  case B_REALTOSTRING: return out_js_number(vm, &a[2], ipx_arg_num(&a[0])); /* the format is ignored, as the TS */
  case B_STRINGTOREAL: return ipx_out_num(vm, &a[1], parse_float(ipx_arg_str(&a[0])));
  case B_INTTOSTRING: return out_js_number(vm, &a[1], ipx_arg_num(&a[0]));
  case B_STRINGTOINT: return ipx_out_num(vm, &a[1], parse_int10(ipx_arg_str(&a[0])));
  case B_HEXCONVERT: return hexconvert(vm, a);
  case B_REALTOINT: return ipx_out_num(vm, &a[1], js_floor(ipx_arg_num(&a[0])));
  case B_INTTOREAL: case B_INTTOLONG: case B_LONGTOREAL: return ipx_out_num(vm, &a[1], ipx_arg_num(&a[0]));
  case B_BYTETOINT: return ipx_out_num(vm, &a[1], ipx_int32(ipx_arg_num(&a[0])) & 0xff);
  case B_FILEOPEN:
    file_drop(vm);
    vm->file_open = 1;
    ipx_log(vm, "file I/O not fully implemented: %s (%s)", ipx_arg_str(&a[0]), ipx_arg_str(&a[1]));
    return 0;
  case B_FILECLOSE: file_drop(vm); return 0;
  case B_FILEWRITE: {
    if (!vm->file_open) return 0;
    ipx_str_t **p = realloc(vm->file_lines, (vm->n_file_lines + 1) * sizeof *p);
    if (!p) return ipx_vm_fail(vm, "out of memory");
    vm->file_lines = p;
    const char *s = ipx_arg_str(&a[0]);
    if (!(p[vm->n_file_lines] = ipx_str_new(s, strlen(s)))) return ipx_vm_fail(vm, "out of memory");
    vm->n_file_lines++;
    return 0;
  }
  case B_FILEREAD:
    if (vm->file_open && vm->file_read < vm->n_file_lines) {
      ipx_str_t *l = vm->file_lines[vm->file_read++];
      if (ipx_out_str(vm, &a[0], l->s, l->len)) return -1;
      return ipx_out_bool(vm, &a[1], 0);
    }
    if (out_str(vm, &a[0], "")) return -1;
    return ipx_out_bool(vm, &a[1], 1);
  case B_BINARYDATA:
    if (out_str(vm, &a[0], "")) return -1;
    return ipx_out_num(vm, &a[1], 0);
  case B_SETMENU: return ipx_set_menu(vm, (uint16_t)ipx_arg_int(&a[0]));
  case B_SETSCREEN: return ipx_set_screen(vm, (uint16_t)ipx_arg_int(&a[0]), ipx_arg_bool(&a[1]));
  case B_SETSTATEMACHINE: return ipx_sm_start(vm, (uint16_t)ipx_arg_int(&a[0]));
  case B_SETSTATE: return ipx_sm_set_state(vm, (uint16_t)ipx_arg_int(&a[0]));
  case B_CALLSTATEMACHINE: return ipx_sm_call(vm, (uint16_t)ipx_arg_int(&a[0]));
  case B_RETURNSTATEMACHINE: ipx_sm_return(vm); return 0;
  case B_GETAPISTRING: return out_str(vm, &a[2], "");
  case B_NOOP: return 0;
  default: return ipx_vm_fail(vm, "builtin %d", b);
  }
}
