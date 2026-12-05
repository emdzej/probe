/*
 * The VM: inpax's interpreter.ts, execution-context.ts and stack.ts, with
 * the schedulers in sched.c and the built-in system functions in
 * builtin.c. Names follow the TS where they can.
 */
#include "vm_internal.h"

#include "jsnum.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

__attribute__((noinline)) const char *ipx_sel(int b, const char *t, const char *f) { return b ? t : f; }

/* ---- strings ---- */

ipx_str_t *ipx_str_new(const char *s, size_t len) {
  ipx_str_t *p = malloc(sizeof *p + len);
  if (!p) return NULL;
  p->rc = 1, p->len = (uint32_t)len;
  memcpy(p->s, s, len);
  p->s[len] = 0;
  return p;
}

static void str_unref(ipx_str_t *s) {
  if (s && !--s->rc) free(s);
}

void ipx_slot_release(ipx_slot_t *v) {
  if (v->kind == IPX_K_STR) str_unref(v->s);
  v->s = NULL;
  v->kind = IPX_K_NULL;
}

/* *dst = *src, sharing the string (dst released first; dst == src is fine). */
void ipx_slot_copy(ipx_slot_t *dst, const ipx_slot_t *src) {
  if (dst == src) return;
  if (src->kind == IPX_K_STR && src->s) src->s->rc++;
  ipx_slot_release(dst);
  *dst = *src;
}

void ipx_slot_num(ipx_slot_t *v, uint8_t type, double n) {
  ipx_slot_release(v);
  memset(v, 0, sizeof *v);
  v->type = type, v->kind = IPX_K_NUM, v->n = n;
}

void ipx_slot_bool(ipx_slot_t *v, uint8_t type, int b) {
  ipx_slot_release(v);
  memset(v, 0, sizeof *v);
  v->type = type, v->kind = IPX_K_BOOL, v->n = b ? 1 : 0;
}

int ipx_slot_str(ipx_vm_t *vm, ipx_slot_t *v, uint8_t type, const char *s, size_t len) {
  ipx_str_t *p = ipx_str_new(s, len);
  if (!p) return ipx_vm_fail(vm, "out of memory");
  ipx_slot_release(v);
  memset(v, 0, sizeof *v);
  v->type = type, v->kind = IPX_K_STR, v->s = p;
  return 0;
}

/* A type's default, as the TS's getDefaultValue. */
void ipx_slot_default(ipx_slot_t *v, uint8_t type) {
  static ipx_str_t empty = { 1u << 30, 0, "" }; /* never freed */
  ipx_slot_release(v);
  memset(v, 0, sizeof *v);
  v->type = type;
  switch (type) {
  case IPX_BOOL: v->kind = IPX_K_BOOL; break;
  case IPX_BYTE: case IPX_INT: case IPX_LONG: case IPX_ULONG: case IPX_NUMERIC: case IPX_OBJECT: case IPX_REAL:
    v->kind = IPX_K_NUM;
    break;
  case IPX_STRING: v->kind = IPX_K_STR, v->s = &empty, empty.rc++; break;
  default: v->kind = IPX_K_NULL;
  }
}

/* ---- JS conversions ---- */

static int is_space(int c) { return c == ' ' || (c >= '\t' && c <= '\r') || c == 0xa0; }

/* JS's StringToNumber: trimmed, "" is 0, 0x hex, Infinity, else the whole
 * rest must be a decimal literal, or NaN. */
double ipx_str_number(const char *s) {
  while (is_space((uint8_t)*s)) s++;
  size_t n = strlen(s);
  while (n && is_space((uint8_t)s[n - 1])) n--;
  if (!n) return 0;
  if (s[0] == '0' && n > 2 && (s[1] | 0x20) == 'x') {
    double v = 0;
    for (size_t i = 2; i < n; i++) {
      int c = s[i] | 0x20, d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
      if (d < 0) return js_nan();
      v = v * 16 + d;
    }
    return v;
  }
  const char *p = s;
  int neg = *p == '-';
  if (*p == '+' || *p == '-') p++;
  if ((size_t)(s + n - p) == 8 && !strncmp(p, "Infinity", 8)) return js_inf(neg);
  const char *end;
  double v = js_parse_decimal(s, &end);
  return end != s + n ? js_nan() : v;
}

double ipx_to_number(const ipx_slot_t *v) {
  switch (v->kind) {
  case IPX_K_BOOL: case IPX_K_NUM: return v->n;
  case IPX_K_STR: return v->s ? ipx_str_number(v->s->s) : 0;
  default: return 0;
  }
}

int ipx_truthy(const ipx_slot_t *v) {
  switch (v->kind) {
  case IPX_K_BOOL: return v->n != 0;
  case IPX_K_NUM: return v->n != 0 && v->n == v->n;
  case IPX_K_STR: return v->s && v->s->len;
  default: return 0;
  }
}

void ipx_js_number(double n, char *buf, size_t size) { js_number_string(n, buf, size); }

const char *ipx_to_string(const ipx_slot_t *v, char *buf, size_t size) {
  switch (v->kind) {
  case IPX_K_BOOL: snprintf(buf, size, "%s", ipx_sel(v->n != 0, "true", "false")); break;
  case IPX_K_NUM: ipx_js_number(v->n, buf, size); break;
  case IPX_K_STR: snprintf(buf, size, "%s", v->s ? v->s->s : ""); break;
  default: snprintf(buf, size, "null");
  }
  return buf;
}

/* String(v) as a new string slot of `type`. */
int ipx_slot_stringify(ipx_vm_t *vm, ipx_slot_t *dst, const ipx_slot_t *v, uint8_t type) {
  if (v->kind == IPX_K_STR && v->s) {
    ipx_slot_t t = *v;
    t.type = type, t.is_ref = 0;
    ipx_slot_copy(dst, &t);
    return 0;
  }
  char buf[48];
  ipx_to_string(v, buf, sizeof buf);
  return ipx_slot_str(vm, dst, type, buf, strlen(buf));
}

int32_t ipx_int32(double n) { return js_int32(n); }

/* ---- the context: stack and frames (stack.ts, execution-context.ts) ---- */

static int ctx_reserve(ipx_vm_t *vm, ipx_ctx_t *c, uint32_t n) {
  if (n <= c->cap) return 0;
  uint32_t cap = c->cap ? c->cap * 2 : 64;
  while (cap < n) cap *= 2;
  ipx_slot_t *p = realloc(c->v, cap * sizeof *p);
  if (!p) return ipx_vm_fail(vm, "out of memory");
  memset(p + c->cap, 0, (cap - c->cap) * sizeof *p);
  c->v = p, c->cap = cap;
  return 0;
}

ipx_ctx_t *ipx_ctx_new(ipx_vm_t *vm) {
  ipx_ctx_t *c = calloc(1, sizeof *c);
  if (!c) ipx_vm_fail(vm, "out of memory");
  return c;
}

static void ctx_truncate(ipx_ctx_t *c, uint32_t n) {
  while (c->n > n) ipx_slot_release(&c->v[--c->n]);
}

void ipx_ctx_free(ipx_ctx_t *c) {
  if (!c) return;
  ctx_truncate(c, 0);
  free(c->v), free(c->frames), free(c);
}

/* Takes ownership of *v. */
int ipx_push(ipx_vm_t *vm, ipx_ctx_t *c, ipx_slot_t *v) {
  if (ctx_reserve(vm, c, c->n + 1)) return ipx_slot_release(v), -1;
  c->v[c->n++] = *v;
  memset(v, 0, sizeof *v);
  return 0;
}

int ipx_pop(ipx_vm_t *vm, ipx_ctx_t *c, ipx_slot_t *out) {
  if (!c->n) return ipx_vm_fail(vm, "Stack underflow");
  *out = c->v[--c->n];
  memset(&c->v[c->n], 0, sizeof c->v[c->n]);
  return 0;
}

static ipx_slot_t *stack_at(ipx_vm_t *vm, ipx_ctx_t *c, int64_t i) {
  if (i < 0 || i >= c->n) return ipx_vm_fail(vm, "Stack index out of bounds: %lld", (long long)i), NULL;
  return &c->v[i];
}

static int push_frame(ipx_vm_t *vm, ipx_ctx_t *c) {
  if (c->n_frames == c->cap_frames) {
    uint32_t cap = c->cap_frames ? c->cap_frames * 2 : 16;
    ipx_frame_t *p = realloc(c->frames, cap * sizeof *p);
    if (!p) return ipx_vm_fail(vm, "out of memory");
    c->frames = p, c->cap_frames = cap;
  }
  ipx_frame_t *f = &c->frames[c->n_frames++];
  f->ret = NULL, f->ip = 0, f->saved_off = c->off, f->marker = c->n;
  return 0;
}

void ipx_pop_frame(ipx_ctx_t *c) {
  if (!c->n_frames) return;
  ipx_frame_t *f = &c->frames[--c->n_frames];
  ctx_truncate(c, f->marker);
  c->off = f->saved_off;
}

static uint32_t top_marker(const ipx_ctx_t *c) {
  return c->n_frames ? c->frames[c->n_frames - 1].marker : c->off;
}

/* getVariable: a pointer to the slot, or for UI handles into `tmp`. */
static ipx_slot_t *get_var(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint32_t index, ipx_slot_t *tmp) {
  switch (scope) {
  case IPX_SCOPE_GLOBAL:
    if (index >= vm->n_globals) return ipx_vm_fail(vm, "Global %u out of range", index), NULL;
    return &vm->globals[index];
  case IPX_SCOPE_CONST:
    if (index >= vm->n_consts) return ipx_vm_fail(vm, "Constant %u out of range", index), NULL;
    return &vm->consts[index];
  case IPX_SCOPE_LOCAL: return stack_at(vm, c, (int64_t)c->off + index);
  case IPX_SCOPE_SCREEN: case IPX_SCOPE_MENU: case IPX_SCOPE_MACHINE: case IPX_SCOPE_STATE:
    memset(tmp, 0, sizeof *tmp);
    tmp->type = IPX_ULONG, tmp->kind = IPX_K_NUM, tmp->n = index;
    tmp->is_ref = 1, tmp->ref_scope = scope, tmp->ref_index = index;
    return tmp;
  default: return ipx_vm_fail(vm, "Unsupported scope: 0x%x", scope), NULL;
  }
}

static int set_var(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint32_t index, const ipx_slot_t *v) {
  ipx_slot_t *dst;
  switch (scope) {
  case IPX_SCOPE_GLOBAL:
    if (index >= vm->n_globals) return ipx_vm_fail(vm, "Global %u out of range", index);
    dst = &vm->globals[index];
    break;
  case IPX_SCOPE_LOCAL:
    if (!(dst = stack_at(vm, c, (int64_t)c->off + index))) return -1;
    break;
  case IPX_SCOPE_CONST: return ipx_vm_fail(vm, "Cannot assign to constant");
  case IPX_SCOPE_SCREEN: case IPX_SCOPE_MENU: case IPX_SCOPE_MACHINE: case IPX_SCOPE_STATE:
    return ipx_vm_fail(vm, "Cannot assign to UI handle (scope 0x%x)", scope);
  default: return ipx_vm_fail(vm, "Unsupported scope: 0x%x", scope);
  }
  ipx_slot_copy(dst, v);
  return 0;
}

ipx_slot_t *ipx_by_ref(ipx_vm_t *vm, ipx_ctx_t *c, const ipx_slot_t *ref, ipx_slot_t *tmp) {
  if (ref->ref_scope == IPX_SCOPE_LOCAL) return stack_at(vm, c, ref->ref_index);
  return get_var(vm, c, ref->ref_scope, ref->ref_index, tmp);
}

int ipx_set_by_ref(ipx_vm_t *vm, ipx_ctx_t *c, const ipx_slot_t *ref, const ipx_slot_t *v) {
  if (ref->ref_scope == IPX_SCOPE_LOCAL) {
    ipx_slot_t *dst = stack_at(vm, c, ref->ref_index);
    if (!dst) return -1;
    ipx_slot_copy(dst, v);
    return 0;
  }
  return set_var(vm, c, ref->ref_scope, ref->ref_index, v);
}

/* ---- opcodes (interpreter.ts) ---- */

static int op_load(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint16_t index) {
  ipx_slot_t tmp, *e = get_var(vm, c, scope, index, &tmp), v = { 0 };
  if (!e) return -1;
  ipx_slot_copy(&v, e);
  return ipx_push(vm, c, &v);
}

static int op_pushref(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint16_t index) {
  ipx_slot_t tmp, *e = get_var(vm, c, scope, index, &tmp);
  if (!e) return -1;
  int ui = scope == IPX_SCOPE_SCREEN || scope == IPX_SCOPE_MENU || scope == IPX_SCOPE_MACHINE || scope == IPX_SCOPE_STATE;
  ipx_slot_t r = { 0 };
  r.type = e->type;
  if (ui) r.kind = IPX_K_NUM, r.n = e->n;
  r.is_ref = 1, r.ref_scope = scope;
  r.ref_index = scope == IPX_SCOPE_LOCAL ? c->off + index : index;
  return ipx_push(vm, c, &r);
}

static int op_loadinoutref(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint16_t index) {
  ipx_slot_t tmp, tmp2, *e = get_var(vm, c, scope, index, &tmp), v = { 0 };
  if (!e) return -1;
  if (e->is_ref) {
    ipx_slot_t *t = ipx_by_ref(vm, c, e, &tmp2);
    if (!t) return -1;
    ipx_slot_copy(&v, t);
  } else {
    ipx_slot_copy(&v, e);
  }
  return ipx_push(vm, c, &v);
}

static void op_move(ipx_vm_t *vm, ipx_ctx_t *c, uint16_t count) {
  if (c->n && c->v[c->n - 1].type == IPX_BOOL) vm->condition = ipx_truthy(&c->v[c->n - 1]);
  for (uint16_t i = 0; i < count && c->n; i++) ipx_slot_release(&c->v[--c->n]);
}

static int op_pushr(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint16_t index) {
  if (!c->n) return 0;
  ipx_slot_t top = c->v[c->n - 1];
  return set_var(vm, c, scope, index, &top);
}

static int op_pushrefstore(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t scope, uint16_t index) {
  if (!c->n) return 0;
  ipx_slot_t tmp, *holder = get_var(vm, c, scope, index, &tmp);
  if (!holder) return -1;
  if (!holder->is_ref) return 0;
  ipx_slot_t ref = *holder, top = c->v[c->n - 1];
  return ipx_set_by_ref(vm, c, &ref, &top);
}

static int alloc_type(uint8_t marker) {
  switch (marker) {
  case 0x50: return IPX_BOOL;
  case 0x51: return IPX_INT;
  case 0x52: return IPX_BYTE;
  case 0x53: return IPX_LONG;
  case 0x54: return IPX_REAL;
  case 0x55: return IPX_STRING;
  case 0x56: return IPX_OBJECT;
  case 0x57: return IPX_ULONG;
  default: return IPX_VOID;
  }
}

static int op_alloc(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t marker) {
  ipx_slot_t v = { 0 };
  ipx_slot_default(&v, (uint8_t)alloc_type(marker));
  return ipx_push(vm, c, &v);
}

static int op_pushimm(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t marker, uint16_t raw) {
  ipx_slot_t v = { 0 };
  switch (marker) {
  case 0x50: ipx_slot_bool(&v, IPX_BOOL, raw != 0); break;
  case 0x51: ipx_slot_num(&v, IPX_INT, raw > 0x7fff ? raw - 0x10000 : raw); break;
  case 0x52: ipx_slot_num(&v, IPX_BYTE, raw & 0xff); break;
  case 0x53: ipx_slot_num(&v, IPX_LONG, raw > 0x7fff ? raw - 0x10000 : raw); break;
  default: ipx_slot_num(&v, IPX_INT, raw);
  }
  return ipx_push(vm, c, &v);
}

enum { ADD = 0x60, SUB, MUL, DIV, LT, GT, LE, GE, EQ, NE, AND, OR, XOR, NEG, NOT, BAND, BOR, BXOR };

/* JS's === */
static int strict_eq(const ipx_slot_t *a, const ipx_slot_t *b) {
  if (a->kind != b->kind) return 0;
  switch (a->kind) {
  case IPX_K_NULL: return 1;
  case IPX_K_STR: {
    const ipx_str_t *x = a->s, *y = b->s;
    uint32_t xl = x ? x->len : 0, yl = y ? y->len : 0;
    return xl == yl && (!xl || !memcmp(x->s, y->s, xl));
  }
  default: return a->n == b->n;
  }
}

/* JS's <: strings by their bytes, else as numbers (NaN: false). r < 0, 0, > 0, or 2 for unordered. */
static int js_compare(const ipx_slot_t *a, const ipx_slot_t *b) {
  if (a->kind == IPX_K_STR && b->kind == IPX_K_STR) {
    const char *x = a->s ? a->s->s : "", *y = b->s ? b->s->s : "";
    int r = strcmp(x, y);
    return r < 0 ? -1 : r > 0;
  }
  double x = ipx_to_number(a), y = ipx_to_number(b);
  if (x != x || y != y) return 2;
  return x < y ? -1 : x > y;
}

static int op_alu(ipx_vm_t *vm, ipx_ctx_t *c, uint8_t op) {
  if (op == NEG || op == NOT) {
    if (!c->n) return ipx_vm_fail(vm, "Stack is empty");
    ipx_slot_t *e = &c->v[c->n - 1];
    uint8_t type = e->type;
    if (op == NEG) {
      double n = -ipx_to_number(e);
      ipx_slot_release(e);
      e->kind = IPX_K_NUM, e->n = n;
    } else {
      int b = !ipx_truthy(e);
      ipx_slot_release(e);
      e->kind = IPX_K_BOOL, e->n = b;
    }
    e->type = type;
    return 0;
  }
  ipx_slot_t rhs, lhs, res = { 0 };
  if (ipx_pop(vm, c, &rhs)) return -1;
  if (ipx_pop(vm, c, &lhs)) return ipx_slot_release(&rhs), -1;
  int rc = 0, cmp;
  uint8_t type = lhs.type;
  switch (op) {
  case ADD:
    if (lhs.type == IPX_STRING || lhs.kind == IPX_K_STR || rhs.kind == IPX_K_STR) {
      char a[48], b[48];
      const char *x = lhs.kind == IPX_K_STR ? (lhs.s ? lhs.s->s : "") : ipx_to_string(&lhs, a, sizeof a);
      const char *y = rhs.kind == IPX_K_STR ? (rhs.s ? rhs.s->s : "") : ipx_to_string(&rhs, b, sizeof b);
      size_t xl = strlen(x), yl = strlen(y);
      ipx_str_t *p = malloc(sizeof *p + xl + yl);
      if (!p) { rc = ipx_vm_fail(vm, "out of memory"); break; }
      p->rc = 1, p->len = (uint32_t)(xl + yl);
      memcpy(p->s, x, xl), memcpy(p->s + xl, y, yl), p->s[xl + yl] = 0;
      res.type = type, res.kind = IPX_K_STR, res.s = p;
    } else {
      ipx_slot_num(&res, type, ipx_to_number(&lhs) + ipx_to_number(&rhs));
    }
    break;
  case SUB: ipx_slot_num(&res, type, ipx_to_number(&lhs) - ipx_to_number(&rhs)); break;
  case MUL: ipx_slot_num(&res, type, ipx_to_number(&lhs) * ipx_to_number(&rhs)); break;
  case DIV:
    if (rhs.kind == IPX_K_NUM && rhs.n == 0) { rc = ipx_vm_fail(vm, "Division by zero"); break; }
    ipx_slot_num(&res, type, ipx_to_number(&lhs) / ipx_to_number(&rhs));
    break;
  case LT: cmp = js_compare(&lhs, &rhs), ipx_slot_bool(&res, IPX_BOOL, cmp == -1); break;
  case LE: cmp = js_compare(&lhs, &rhs), ipx_slot_bool(&res, IPX_BOOL, cmp == -1 || cmp == 0); break;
  case GT: cmp = js_compare(&lhs, &rhs), ipx_slot_bool(&res, IPX_BOOL, cmp == 1); break;
  case GE: cmp = js_compare(&lhs, &rhs), ipx_slot_bool(&res, IPX_BOOL, cmp == 1 || cmp == 0); break;
  case EQ: ipx_slot_bool(&res, IPX_BOOL, strict_eq(&lhs, &rhs)); break;
  case NE: ipx_slot_bool(&res, IPX_BOOL, !strict_eq(&lhs, &rhs)); break;
  case AND: ipx_slot_bool(&res, IPX_BOOL, ipx_truthy(&lhs) && ipx_truthy(&rhs)); break;
  case OR: ipx_slot_bool(&res, IPX_BOOL, ipx_truthy(&lhs) || ipx_truthy(&rhs)); break;
  case XOR: ipx_slot_bool(&res, IPX_BOOL, ipx_truthy(&lhs) != ipx_truthy(&rhs)); break;
  case BAND: ipx_slot_num(&res, type, ipx_int32(ipx_to_number(&lhs)) & ipx_int32(ipx_to_number(&rhs))); break;
  case BOR: ipx_slot_num(&res, type, ipx_int32(ipx_to_number(&lhs)) | ipx_int32(ipx_to_number(&rhs))); break;
  case BXOR: ipx_slot_num(&res, type, ipx_int32(ipx_to_number(&lhs)) ^ ipx_int32(ipx_to_number(&rhs))); break;
  default: rc = ipx_vm_fail(vm, "Unknown ALU op: 0x%x", op);
  }
  if (!rc && op >= LT && op <= XOR) vm->condition = ipx_truthy(&res);
  ipx_slot_release(&lhs), ipx_slot_release(&rhs);
  if (rc) return ipx_slot_release(&res), -1;
  return ipx_push(vm, c, &res);
}

/* ---- calls ---- */

/* Pops a system function's arguments by its parameters, last first (as
 * the dispatcher's collectArguments); args in declaration order. */
static int pop_args(ipx_vm_t *vm, ipx_ctx_t *c, const ipx_sysfn_t *fn, ipx_arg_t *args) {
  for (int i = fn->n_params - 1; i >= 0; i--) {
    ipx_arg_t *a = &args[i];
    memset(a, 0, sizeof *a);
    a->dir = fn->params[i] >> 4, a->type = fn->params[i] & 15;
    ipx_slot_t v;
    if (ipx_pop(vm, c, &v)) return -1;
    if (a->dir == IPX_IN) {
      int rc = 0;
      switch (a->type) {
      case IPX_STRING: rc = ipx_slot_stringify(vm, &a->v, &v, IPX_STRING); break;
      case IPX_REAL: ipx_slot_num(&a->v, IPX_REAL, ipx_to_number(&v)); break;
      case IPX_BOOL: ipx_slot_bool(&a->v, IPX_BOOL, ipx_truthy(&v)); break;
      default: ipx_slot_num(&a->v, a->type, js_floor(ipx_to_number(&v)));
      }
      ipx_slot_release(&v);
      if (rc) return -1;
    } else {
      a->ref = v;
      if (a->dir == IPX_INOUT && v.is_ref) {
        ipx_slot_t tmp, *t = ipx_by_ref(vm, c, &v, &tmp);
        if (!t) return -1;
        ipx_slot_copy(&a->v, t);
      } else if (a->dir == IPX_INOUT) {
        ipx_slot_copy(&a->v, &v);
      }
    }
  }
  return 0;
}

static void free_args(ipx_arg_t *args, uint8_t n) {
  for (uint8_t i = 0; i < n; i++) ipx_slot_release(&args[i].v), ipx_slot_release(&args[i].ref);
}

static int call_sys(ipx_vm_t *vm, ipx_ctx_t *c, uint16_t slot) {
  const ipx_sysfn_t *fn = slot < vm->table->n ? &vm->table->slots[slot] : NULL;
  if (!fn || !fn->name) return ipx_vm_fail(vm, "Unknown system function: 0x%x", slot);
  ipx_arg_t args[16];
  if (fn->n_params > 16) return ipx_vm_fail(vm, "%s: too many parameters", fn->name);
  memset(args, 0, sizeof args);
  int rc = pop_args(vm, c, fn, args);
  if (!rc) {
    ipx_ctx_t *prev = vm->cur;
    vm->cur = c;
    int b = vm->builtin ? vm->builtin[slot] : 0;
    if (b) rc = ipx_builtin(vm, b, args, fn->n_params);
    else if (vm->host->sys) rc = vm->host->sys(vm, slot, args, fn->n_params);
    else rc = ipx_vm_fail(vm, "No host for system function %s", fn->name);
    vm->cur = prev;
    if (rc == IPX_PENDING) {
      if (!vm->park_ok) {
        free_args(args, fn->n_params);
        return ipx_vm_fail(vm, "%s: the host cannot wait here (not in a menu item or state machine)", fn->name);
      }
      /* park: keep the popped arguments; the frame stays until the call finishes */
      memcpy(vm->park.args, args, sizeof args);
      vm->park.c = c, vm->park.slot = slot, vm->park.n = fn->n_params;
      vm->park.active = 1; /* stage and bury were set by the scheduler when the unit of work began */
      return IPX_PENDING;
    }
  }
  free_args(args, fn->n_params);
  return rc;
}

/* CALLE: "name:<ret>.<params>" from the constant pool (parseNativeImport). */
static int op_calle(ipx_vm_t *vm, ipx_ctx_t *c, uint16_t index) {
  char raw[256], sig[64];
  if (index >= vm->n_consts || vm->consts[index].kind != IPX_K_STR || !vm->consts[index].s) goto drop;
  snprintf(raw, sizeof raw, "%s", vm->consts[index].s->s);
  char *colon = strrchr(raw, ':');
  if (!colon) goto drop;
  *colon = 0;
  char *dot = strchr(colon + 1, '.');
  if (!dot || !dot[1]) goto drop;
  snprintf(sig, sizeof sig, "%s", colon + 1);
  if (!vm->host->native) goto drop;
  ipx_arg_t args[16];
  uint8_t n = 0;
  uint32_t marker = top_marker(c);
  for (const char *p = dot + 1; *p && n < 16; p++) {
    ipx_arg_t *a = &args[n];
    memset(a, 0, sizeof *a);
    int ret = *p == '%';
    if (ret && !*++p) break;
    int up = *p >= 'A' && *p <= 'Z';
    a->dir = ret || up ? IPX_OUT : IPX_IN;
    if (marker + n >= c->n) { n++; continue; } /* the TS reads undefined */
    const ipx_slot_t *s = &c->v[marker + n];
    a->type = s->type;
    if (a->dir == IPX_IN) ipx_slot_copy(&a->v, s);
    else ipx_slot_copy(&a->ref, s);
    n++;
  }
  ipx_ctx_t *prev = vm->cur;
  vm->cur = c;
  int rc = vm->host->native(vm, raw, sig, args, n);
  vm->cur = prev;
  free_args(args, n);
  ipx_pop_frame(c);
  return rc;
drop:
  ipx_pop_frame(c);
  return 0;
}

static const ipx_func_t *find_function(const ipx_vm_t *vm, uint16_t id) { return ipx_function(vm->file, id); }

static int exec_run(ipx_vm_t *vm, ipx_ctx_t *c, int saved_running, const ipx_func_t *saved_block, uint32_t saved_ip);

/* execute(): runs `fn` in `c` until its RET; re-entrant (the TS saves and
 * restores running, the block and ip around each run). Returns IPX_PENDING
 * when a system call parked (vm->park): ipx_resume() finishes it and runs on. */
int ipx_exec(ipx_vm_t *vm, const ipx_func_t *fn, ipx_ctx_t *c) {
  int saved_running = vm->running;
  const ipx_func_t *saved_block = vm->block;
  uint32_t saved_ip = vm->ip;
  vm->block = fn, vm->ip = 0, vm->running = 1;
  vm->park.saved_running = saved_running, vm->park.saved_block = saved_block, vm->park.saved_ip = saved_ip;
  return exec_run(vm, c, saved_running, saved_block, saved_ip);
}

static int exec_run(ipx_vm_t *vm, ipx_ctx_t *c, int saved_running, const ipx_func_t *saved_block, uint32_t saved_ip) {
  int rc = 0;
  while (!rc && vm->running && vm->block) {
    const ipx_func_t *b = vm->block;
    if (vm->ip >= b->n) {
      rc = ipx_return(vm, c);
      continue;
    }
    const ipx_insn_t *in = &b->code[vm->ip];
    int next = 1;
    switch (in->op) {
    case IPX_LOAD: rc = op_load(vm, c, in->a1, in->a2); break;
    case IPX_PUSHREF: rc = op_pushref(vm, c, in->a1, in->a2); break;
    case IPX_LOADINOUTREF: rc = op_loadinoutref(vm, c, in->a1, in->a2); break;
    case IPX_NOP: break;
    case IPX_MOVE: op_move(vm, c, in->a2); break;
    case IPX_PUSHR: rc = op_pushr(vm, c, in->a1, in->a2); break;
    case IPX_PUSHREFSTORE: rc = op_pushrefstore(vm, c, in->a1, in->a2); break;
    case IPX_ALLOC: rc = op_alloc(vm, c, in->a1); break;
    case IPX_ALU: rc = op_alu(vm, c, in->a1); break;
    case IPX_JMP: vm->ip = in->a2, next = 0; break;
    case IPX_JMPZ:
      if (!vm->condition) vm->ip = in->a2, next = 0;
      break;
    case IPX_CALL:
      next = 0;
      vm->ip++;
      if (in->a1 == 0x80) {
        const ipx_func_t *f = find_function(vm, in->a2);
        if (!f) { rc = ipx_vm_fail(vm, "Function not found: %u", in->a2); break; }
        if (!c->n_frames) { rc = ipx_vm_fail(vm, "No call frame for return address"); break; }
        c->frames[c->n_frames - 1].ret = b, c->frames[c->n_frames - 1].ip = vm->ip;
        c->off = top_marker(c);
        vm->block = f, vm->ip = 0;
      } else {
        rc = call_sys(vm, c, in->a2);
        if (rc == IPX_PENDING) return IPX_PENDING; /* parked: block/ip stay, the frame stays */
        ipx_pop_frame(c);
      }
      break;
    case IPX_CALLE: rc = op_calle(vm, c, in->a2); break;
    case IPX_RET: rc = ipx_return(vm, c), next = 0; break;
    case IPX_FRAME: rc = push_frame(vm, c); break;
    case IPX_LOGTABLE: {
      ipx_slot_t v = { 0 };
      ipx_slot_num(&v, IPX_LONG, 0);
      rc = ipx_push(vm, c, &v);
      break;
    }
    case IPX_PUSHIMM: rc = op_pushimm(vm, c, in->a1, in->a2); break;
    default: rc = ipx_vm_fail(vm, "Unknown opcode: 0x%x", in->op);
    }
    if (rc && !vm->where) {
      vm->where = 1;
      size_t l = strlen(vm->err);
      snprintf(vm->err + l, sizeof vm->err - l, " [in %s#%u @pc=%u op=0x%02x op1=0x%x op2=0x%x frameOffset=%u stackLen=%u]",
               b->h.name, b->h.id, vm->ip, in->op, in->a1, in->a2, c->off, c->n);
    }
    if (!rc && next) vm->ip++;
  }
  vm->running = saved_running, vm->block = saved_block, vm->ip = saved_ip;
  return rc;
}


/* Finish the parked call: the host is asked again with the same arguments (it answers from
 * what it recorded), the frame pops, and the unit of work runs on from the next instruction. */
int ipx_resume(ipx_vm_t *vm) {
  ipx_park_t *p = &vm->park;
  const ipx_sysfn_t *fn = &vm->table->slots[p->slot];
  ipx_ctx_t *c = p->c, *prev = vm->cur;
  vm->cur = c;
  int b = vm->builtin ? vm->builtin[p->slot] : 0;
  int rc = b ? ipx_builtin(vm, b, p->args, p->n) : vm->host->sys ? vm->host->sys(vm, p->slot, p->args, p->n) : -1;
  vm->cur = prev;
  (void)fn;
  if (rc == IPX_PENDING) return IPX_PENDING;
  free_args(p->args, p->n);
  p->active = 0;
  if (rc) {
    vm->running = p->saved_running, vm->block = p->saved_block, vm->ip = p->saved_ip;
    return rc;
  }
  ipx_pop_frame(c);
  return exec_run(vm, c, p->saved_running, p->saved_block, p->saved_ip);
}

/* The parked call is abandoned (the script stopped, or the VM is freed). */
void ipx_park_drop(ipx_vm_t *vm) {
  if (!vm->park.active) return;
  free_args(vm->park.args, vm->park.n);
  vm->park.active = 0;
}

/* doReturn */
int ipx_return(ipx_vm_t *vm, ipx_ctx_t *c) {
  if (!c->n_frames || !c->frames[c->n_frames - 1].ret) {
    vm->running = 0;
    return 0;
  }
  ipx_frame_t *f = &c->frames[c->n_frames - 1];
  vm->block = f->ret, vm->ip = f->ip, vm->condition = 0;
  ipx_pop_frame(c);
  return 0;
}

/* ---- the VM ---- */

int ipx_vm_fail(ipx_vm_t *vm, const char *fmt, ...) {
  if (vm->err[0]) return -1; /* the first error stands */
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(vm->err, sizeof vm->err, fmt, ap);
  va_end(ap);
  vm->where = 0;
  return -1;
}

const char *ipx_vm_error(const ipx_vm_t *vm) { return vm->err; }
void ipx_vm_clear_error(ipx_vm_t *vm) { vm->err[0] = 0, vm->where = 0; }
void *ipx_vm_user(const ipx_vm_t *vm) { return vm->user; }
const ipx_file_t *ipx_vm_file(const ipx_vm_t *vm) { return vm->file; }
const ipx_systable_t *ipx_vm_table(const ipx_vm_t *vm) { return vm->table; }

void ipx_log(ipx_vm_t *vm, const char *fmt, ...) {
  if (!vm->host->log) return;
  char buf[256];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  vm->host->log(vm, buf);
}

ipx_vm_t *ipx_vm_new(const ipx_file_t *f, const ipx_systable_t *table, const ipx_host_t *host, void *user) {
  static const ipx_host_t none;
  ipx_vm_t *vm = calloc(1, sizeof *vm);
  if (!vm) return NULL;
  vm->file = f, vm->host = host ? host : &none, vm->user = user;
  if (table) vm->table = table;
  else if (f->version_hi == 1) vm->table = &ipx_sys_cabi;
  else vm->table = &ipx_sys_inpa;
  vm->n_globals = f->n_globals, vm->n_consts = f->n_constants;
  vm->globals = calloc(vm->n_globals ? vm->n_globals : 1, sizeof *vm->globals);
  vm->consts = calloc(vm->n_consts ? vm->n_consts : 1, sizeof *vm->consts);
  if (!vm->globals || !vm->consts) return ipx_vm_free(vm), NULL;
  for (uint16_t i = 0; i < f->n_globals; i++) ipx_slot_default(&vm->globals[i], f->globals[i]);
  for (uint16_t i = 0; i < f->n_constants; i++) {
    const ipx_value_t *v = &f->constants[i];
    ipx_slot_t *s = &vm->consts[i];
    s->type = v->type;
    if (v->type == IPX_STRING) {
      if (ipx_slot_str(vm, s, IPX_STRING, v->v.s, strlen(v->v.s))) return ipx_vm_free(vm), NULL;
    } else if (v->type == IPX_BOOL) {
      ipx_slot_bool(s, IPX_BOOL, v->v.i != 0);
    } else if (v->type == IPX_REAL) {
      ipx_slot_num(s, IPX_REAL, v->v.f);
    } else if (v->type == IPX_VOID) {
      s->kind = IPX_K_NULL;
    } else {
      ipx_slot_num(s, v->type, v->v.i);
    }
  }
  if (ipx_builtins_init(vm)) return ipx_vm_free(vm), NULL;
  ipx_sched_init(vm);
  return vm;
}

void ipx_vm_free(ipx_vm_t *vm) {
  if (!vm) return;
  ipx_park_drop(vm);
  ipx_sched_free(vm);
  for (uint16_t i = 0; i < vm->n_globals; i++) ipx_slot_release(&vm->globals[i]);
  for (uint16_t i = 0; i < vm->n_consts; i++) ipx_slot_release(&vm->consts[i]);
  free(vm->globals), free(vm->consts), free(vm->builtin);
  ipx_builtins_free(vm);
  free(vm);
}

int ipx_vm_parked(const ipx_vm_t *vm) { return vm->park.active; }
int ipx_vm_can_park(const ipx_vm_t *vm) { return vm->park_ok; }

/* ---- arguments for the host ---- */

double ipx_arg_num(const ipx_arg_t *a) { return ipx_to_number(&a->v); }
int32_t ipx_arg_int(const ipx_arg_t *a) { return ipx_int32(js_floor(ipx_to_number(&a->v))); }
int ipx_arg_bool(const ipx_arg_t *a) { return ipx_truthy(&a->v); }
const char *ipx_arg_str(const ipx_arg_t *a) { return a->v.kind == IPX_K_STR && a->v.s ? a->v.s->s : ""; }

/* writeOutParams: typed by the parameter; the ref must be one. */
static int out_slot(ipx_vm_t *vm, const ipx_arg_t *a, ipx_slot_t *v) {
  int rc;
  if (!a->ref.is_ref) rc = ipx_vm_fail(vm, "Expected reference for out parameter");
  else rc = ipx_set_by_ref(vm, vm->cur, &a->ref, v);
  ipx_slot_release(v);
  return rc;
}

/* As the TS: the JS value the function gave, with the parameter's type. */
int ipx_out_num(ipx_vm_t *vm, const ipx_arg_t *a, double n) {
  ipx_slot_t v = { 0 };
  ipx_slot_num(&v, a->type, n);
  return out_slot(vm, a, &v);
}

int ipx_out_bool(ipx_vm_t *vm, const ipx_arg_t *a, int b) {
  ipx_slot_t v = { 0 };
  ipx_slot_bool(&v, a->type, b);
  return out_slot(vm, a, &v);
}

int ipx_out_str(ipx_vm_t *vm, const ipx_arg_t *a, const char *s, size_t len) {
  ipx_slot_t v = { 0 };
  if (ipx_slot_str(vm, &v, a->type, s, len)) return -1;
  return out_slot(vm, a, &v);
}
