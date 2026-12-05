/*
 * JavaScript's numbers without a libc that has them: exact decimal
 * printing (Number.prototype.toString, toFixed, toPrecision,
 * toExponential) and exact parsing (correctly rounded, as JS's
 * StringToNumber), plus trunc/floor/ToInt32 from the bits. navx's libc
 * prints doubles approximately and has no floor/trunc; the host build
 * uses this code too, so both behave the same (test/test_jsnum.c checks it
 * against the host's libc).
 *
 * Exact by big integers: a double is m × 2^e, so its decimal expansion is
 * finite; printing rounds that expansion, parsing compares against the
 * halfway points.
 */
#include "jsnum.h"

#include <string.h>

/* ---- bits ---- */

static uint64_t bits_of(double d) {
  uint64_t b;
  memcpy(&b, &d, 8);
  return b;
}

static double of_bits(uint64_t b) {
  double d;
  memcpy(&d, &b, 8);
  return d;
}

double js_nan(void) { return of_bits(0x7ff8000000000000ull); }
double js_inf(int neg) { return of_bits(neg ? 0xfff0000000000000ull : 0x7ff0000000000000ull); }
int js_isnan(double d) { return d != d; }
int js_isinf(double d) { return (bits_of(d) & 0x7fffffffffffffffull) == 0x7ff0000000000000ull; }

double js_trunc(double d) {
  uint64_t b = bits_of(d);
  int e = (int)((b >> 52) & 0x7ff) - 1023;
  if (e >= 52) return d; /* integral, inf or NaN */
  if (e < 0) return of_bits(b & 0x8000000000000000ull); /* ±0 */
  return of_bits(b & ~((1ull << (52 - e)) - 1));
}

double js_floor(double d) {
  double t = js_trunc(d);
  return t > d ? t - 1 : t;
}

/* ToInt32: the integer part modulo 2^32, as int32 */
int32_t js_int32(double d) {
  uint64_t b = bits_of(d);
  int e = (int)((b >> 52) & 0x7ff) - 1023;
  if (e < 0 || e >= 1024) return 0; /* |d| < 1, inf, NaN */
  uint64_t m = (b & 0xfffffffffffffull) | 0x10000000000000ull;
  uint32_t v;
  if (e >= 52) v = e - 52 >= 32 ? 0 : (uint32_t)(m << (e - 52));
  else v = (uint32_t)(m >> (52 - e));
  if (b >> 63) v = 0u - v;
  return (int32_t)v;
}

/* ---- big integers: little-endian 32-bit words ---- */

#define BW 160 /* 5120 bits: 2^1074 × 10^25 and 10^340 × 2^60 fit */
typedef struct { uint32_t w[BW]; int n; } big;

static void big_set(big *a, uint64_t v) {
  a->w[0] = (uint32_t)v, a->w[1] = (uint32_t)(v >> 32);
  a->n = a->w[1] ? 2 : a->w[0] ? 1 : 0;
}

static void big_mul_small(big *a, uint32_t m) {
  uint64_t c = 0;
  for (int i = 0; i < a->n; i++) {
    c += (uint64_t)a->w[i] * m;
    a->w[i] = (uint32_t)c, c >>= 32;
  }
  if (c && a->n < BW) a->w[a->n++] = (uint32_t)c;
}

static void big_add_small(big *a, uint32_t v) {
  uint64_t c = v;
  for (int i = 0; c && i < a->n; i++) {
    c += a->w[i];
    a->w[i] = (uint32_t)c, c >>= 32;
  }
  if (c && a->n < BW) a->w[a->n++] = (uint32_t)c;
}

static void big_shl(big *a, int s) {
  if (!a->n || !s) return;
  int words = s / 32, bitsh = s % 32;
  int n = a->n + words + 1;
  if (n > BW) n = BW;
  for (int i = n - 1; i >= 0; i--) {
    int src = i - words;
    uint32_t hi = src >= 0 && src < a->n ? a->w[src] : 0;
    uint32_t lo = src - 1 >= 0 && src - 1 < a->n ? a->w[src - 1] : 0;
    a->w[i] = bitsh ? (hi << bitsh) | (lo >> (32 - bitsh)) : hi;
  }
  a->n = n;
  while (a->n && !a->w[a->n - 1]) a->n--;
}

static void big_pow(big *a, uint32_t base, int k) {
  while (k-- > 0) big_mul_small(a, base);
}

static int big_bits(const big *a) {
  if (!a->n) return 0;
  int b = (a->n - 1) * 32;
  for (uint32_t t = a->w[a->n - 1]; t; t >>= 1) b++;
  return b;
}

static int big_cmp(const big *a, const big *b) {
  if (a->n != b->n) return a->n < b->n ? -1 : 1;
  for (int i = a->n - 1; i >= 0; i--)
    if (a->w[i] != b->w[i]) return a->w[i] < b->w[i] ? -1 : 1;
  return 0;
}

/* a /= 10^9; the remainder */
static uint32_t big_div_1e9(big *a) {
  uint64_t r = 0;
  for (int i = a->n - 1; i >= 0; i--) {
    uint64_t cur = (r << 32) | a->w[i];
    a->w[i] = (uint32_t)(cur / 1000000000u), r = cur % 1000000000u;
  }
  while (a->n && !a->w[a->n - 1]) a->n--;
  return (uint32_t)r;
}

/* The decimal digits of a (no leading zeros; "0" for 0) into d, their count. */
static int big_digits(big *a, char *d, int size) {
  char tmp[1600];
  int n = 0;
  if (!a->n) {
    d[0] = '0';
    return 1;
  }
  while (a->n && n + 9 < (int)sizeof tmp) {
    uint32_t r = big_div_1e9(a);
    for (int i = 0; i < 9; i++) tmp[n++] = (char)('0' + r % 10), r /= 10;
  }
  while (n > 1 && tmp[n - 1] == '0') n--;
  int o = 0;
  for (int i = n - 1; i >= 0 && o < size; i--) d[o++] = tmp[i];
  return o;
}

/* ---- printing ---- */

/* The exact decimal expansion of finite |d| > 0: digits (no leading or
 * trailing zeros) and the exponent of the first: |d| = 0.D × 10^(point). */
static int exact(double d, char *dig, int size, int *point) {
  uint64_t b = bits_of(d) & 0x7fffffffffffffffull;
  int be = (int)(b >> 52);
  uint64_t m = b & 0xfffffffffffffull;
  if (be) m |= 0x10000000000000ull;
  else be = 1;
  int e2 = be - 1075; /* |d| = m × 2^e2 */
  big a;
  big_set(&a, m);
  int frac10 = 0; /* digits after the point */
  if (e2 >= 0) big_shl(&a, e2);
  else big_pow(&a, 5, -e2), frac10 = -e2; /* m × 5^k / 10^k */
  int n = big_digits(&a, dig, size);
  *point = n - frac10;
  while (n > 1 && dig[n - 1] == '0') n--;
  return n;
}

/* Round digits d[0..n) to p digits, half to even only when exactly half
 * (JS: half away from zero for toFixed/toPrecision; `even` picks). */
static int round_digits(char *d, int n, int p, int *point) {
  if (p >= n) {
    for (int i = n; i < p; i++) d[i] = '0';
    return p;
  }
  if (p < 0) return 0;
  int up = d[p] >= '5';
  if (up) {
    int i = p - 1;
    while (i >= 0 && d[i] == '9') d[i--] = '0';
    if (i < 0) {
      memmove(d + 1, d, (size_t)p);
      d[0] = '1';
      (*point)++;
    } else {
      d[i]++;
    }
  }
  return p;
}

/* Parse digits × 10^exp10 exactly to the nearest double (ties to even). */
static double from_decimal(const char *dig, int n, int exp10, int neg);

static void put(char *out, size_t size, size_t *o, char c) {
  if (*o + 1 < size) out[*o] = c;
  (*o)++;
}

static void copy(char *out, size_t size, const char *s) {
  size_t o = 0;
  for (; *s; s++) put(out, size, &o, *s);
  out[o < size ? o : size - 1] = 0;
}

/* NaN, Infinity, -Infinity; 1 if v is one of them */
static int special(double v, char *out, size_t size) {
  if (js_isnan(v)) copy(out, size, "NaN");
  else if (js_isinf(v) && v < 0) copy(out, size, "-Infinity");
  else if (js_isinf(v)) copy(out, size, "Infinity");
  else return 0;
  return 1;
}

static void put_exp(char *out, size_t size, size_t *o, int e) {
  put(out, size, o, 'e');
  put(out, size, o, e < 0 ? '-' : '+');
  char t[8];
  int tn = 0, ae = e < 0 ? -e : e;
  do t[tn++] = (char)('0' + ae % 10), ae /= 10; while (ae);
  while (tn) put(out, size, o, t[--tn]);
}

/* The shortest digits of finite |v| > 0 that read back (the nearest
 * among them): d[0..*k), |v| = 0.D × 10^*point. */
static void shortest(double v, char *d, int *k, int *point) {
  char full[1200];
  int pt, n = exact(v, full, sizeof full, &pt);
  double a = v < 0 ? -v : v;
  for (int p = 1; p <= 17; p++) {
    int pp = pt;
    memcpy(d, full, (size_t)(n < 20 ? n : 20));
    int kk = round_digits(d, n, p, &pp);
    if (from_decimal(d, kk, pp - kk, 0) == a || p == 17) {
      while (kk > 1 && d[kk - 1] == '0') kk--;
      *k = kk, *point = pp;
      return;
    }
  }
}

/* Number.prototype.toString() */
void js_number_string(double v, char *out, size_t size) {
  size_t o = 0;
  if (special(v, out, size)) return;
  if (v == 0) { copy(out, size, "0"); return; }
  char d[24];
  int k, pt;
  shortest(v, d, &k, &pt);
  int e = pt - 1; /* the exponent of the first digit */
  if (v < 0) put(out, size, &o, '-');
  if (e >= 21 || e < -6) {
    put(out, size, &o, d[0]);
    if (k > 1) {
      put(out, size, &o, '.');
      for (int i = 1; i < k; i++) put(out, size, &o, d[i]);
    }
    put_exp(out, size, &o, e);
  } else if (e >= 0) {
    for (int i = 0; i < k || i <= e; i++) {
      if (i == e + 1) put(out, size, &o, '.');
      put(out, size, &o, i < k ? d[i] : '0');
    }
  } else {
    put(out, size, &o, '0');
    put(out, size, &o, '.');
    for (int i = -1; i > e; i--) put(out, size, &o, '0');
    for (int i = 0; i < k; i++) put(out, size, &o, d[i]);
  }
  out[o < size ? o : size - 1] = 0;
}

/* Number.prototype.toFixed(f), f 0..100: n = round(|v| × 10^f), ties up
 * (|v| ≥ 1e21: toString, as JS). */
void js_to_fixed(double v, int f, char *out, size_t size) {
  size_t o = 0;
  if (special(v, out, size)) return;
  if (v >= 1e21 || v <= -1e21) { js_number_string(v, out, size); return; }
  char d[1300], nd[1300];
  int point = 0, n = 0, len = 0;
  if (v != 0) n = exact(v, d, 1200, &point);
  int keep = point + f; /* the digits of n */
  if (n && keep >= 0) {
    if (keep == 0) {
      if (d[0] >= '5') nd[len++] = '1';
    } else {
      int pp = point;
      int k = round_digits(d, n, keep, &pp);
      for (int i = 0; i < k; i++) nd[len++] = d[i];
      for (int i = k; i < pp + f; i++) nd[len++] = '0';
    }
  }
  int start = 0;
  while (start < len - 1 && nd[start] == '0') start++;
  int any = 0;
  for (int i = start; i < len; i++) any |= nd[i] != '0';
  if (v < 0 && any) put(out, size, &o, '-');
  int digits = len - start;
  for (int i = digits; i < f + 1; i++) put(out, size, &o, '0'), digits++; /* left zeros: 0.0d */
  int lead = digits - f, idx = 0;
  int pad = digits - (len - start); /* zeros written */
  for (int i = pad; i < lead; i++) put(out, size, &o, nd[start + idx++]);
  if (f) {
    put(out, size, &o, '.');
    int z = pad > lead ? pad - lead : 0;
    for (int i = 0; i < z; i++) put(out, size, &o, '0');
    while (start + idx < len) put(out, size, &o, nd[start + idx++]);
  }
  out[o < size ? o : size - 1] = 0;
}

/* toExponential(p) (p < 0: the shortest digits) and toPrecision(p). */
static void exp_form(double v, int p, char *out, size_t size, int precision_mode) {
  size_t o = 0;
  if (special(v, out, size)) return;
  char d[1300];
  int point = 1, k;
  if (v == 0) {
    k = p < 1 ? 1 : p;
    for (int i = 0; i < k; i++) d[i] = '0';
  } else if (p < 0) {
    shortest(v, d, &k, &point);
  } else {
    int n = exact(v, d, 1200, &point);
    k = round_digits(d, n, p, &point);
  }
  int e = v == 0 ? 0 : point - 1;
  if (v < 0) put(out, size, &o, '-');
  if (precision_mode && e >= -6 && e < p) { /* toPrecision: fixed */
    if (e >= 0) {
      for (int i = 0; i < k; i++) {
        if (i == e + 1) put(out, size, &o, '.');
        put(out, size, &o, d[i]);
      }
    } else {
      put(out, size, &o, '0');
      put(out, size, &o, '.');
      for (int i = -1; i > e; i--) put(out, size, &o, '0');
      for (int i = 0; i < k; i++) put(out, size, &o, d[i]);
    }
  } else {
    put(out, size, &o, d[0]);
    if (k > 1) {
      put(out, size, &o, '.');
      for (int i = 1; i < k; i++) put(out, size, &o, d[i]);
    }
    put_exp(out, size, &o, e);
  }
  out[o < size ? o : size - 1] = 0;
}

void js_to_exponential(double v, int p, char *out, size_t size) {
  if (p < 0) exp_form(v, -1, out, size, 0);
  else exp_form(v, p + 1, out, size, 0);
}
void js_to_precision(double v, int p, char *out, size_t size) { exp_form(v, p, out, size, 1); }

/* ---- parsing ---- */

static double from_decimal(const char *dig, int n, int exp10, int neg) {
  /* strip leading zeros, cap the digits (more can't change the result
   * past the sticky digit) */
  while (n && *dig == '0') dig++, n--;
  if (!n) return neg ? -0.0 : 0.0;
  int sticky = 0;
  if (n > 800) {
    for (int i = 800; i < n; i++) sticky |= dig[i] != '0';
    exp10 += n - 800, n = 800;
  }
  int mag = n + exp10; /* the value < 10^mag */
  if (mag > 310) return js_inf(neg);
  if (mag < -330) return neg ? -0.0 : 0.0;
  big num, den;
  big_set(&num, 0);
  for (int i = 0; i < n; i++) big_mul_small(&num, 10), big_add_small(&num, (uint32_t)(dig[i] - '0'));
  if (!num.n && !sticky) return neg ? -0.0 : 0.0;
  big_set(&den, 1);
  if (exp10 >= 0) big_pow(&num, 10, exp10);
  else big_pow(&den, 10, -exp10);
  /* find e2 with 2^52 ≤ num / den × 2^-e2 < 2^53 */
  int e2 = big_bits(&num) - big_bits(&den) - 53;
  for (;;) {
    if (e2 < -1074) e2 = -1074;
    big a = num, b = den;
    if (e2 < 0) big_shl(&a, -e2);
    else big_shl(&b, e2);
    /* q = a / b, 53 bits: compare against 2^52·b and 2^53·b */
    big lo = b, hi = b;
    big_shl(&lo, 52), big_shl(&hi, 53);
    int sub = e2 == -1074; /* subnormal: fewer bits, at the smallest exponent */
    if (!sub && big_cmp(&a, &lo) < 0) {
      e2--;
      continue;
    }
    if (big_cmp(&a, &hi) >= 0) { e2++; continue; }
    /* the quotient bit by bit */
    uint64_t q = 0;
    big rem = a, step;
    for (int bit = 52; bit >= 0; bit--) {
      step = b;
      big_shl(&step, bit);
      if (big_cmp(&rem, &step) >= 0) {
        /* rem -= step */
        int64_t c = 0;
        for (int i = 0; i < rem.n; i++) {
          int64_t t = (int64_t)rem.w[i] - (i < step.n ? step.w[i] : 0) + c;
          rem.w[i] = (uint32_t)t, c = t < 0 ? -1 : 0;
        }
        while (rem.n && !rem.w[rem.n - 1]) rem.n--;
        q |= 1ull << bit;
      }
    }
    /* round: compare 2·rem with b */
    big r2 = rem;
    big_shl(&r2, 1);
    int c = big_cmp(&r2, &b);
    if (c == 0 && sticky) c = 1;
    if (c > 0 || (c == 0 && (q & 1))) q++;
    if (q == (1ull << 53)) q >>= 1, e2++;
    if (q < (1ull << 52)) /* subnormal (or rounded up into the normals) */
      return of_bits(((uint64_t)neg << 63) | q);
    /* value = q × 2^e2 */
    int be = e2 + 52 + 1023;
    if (be >= 2047) return js_inf(neg);
    return of_bits(((uint64_t)neg << 63) | ((uint64_t)be << 52) | (q & 0xfffffffffffffull));
  }
}

/* A decimal literal at s: [sign] digits [. digits] [e [sign] digits].
 * The value; *end past it (s when none). */
double js_parse_decimal(const char *s, const char **end) {
  const char *p = s;
  int neg = 0;
  if (*p == '+' || *p == '-') neg = *p++ == '-';
  char dig[820];
  int n = 0, exp10 = 0, any = 0, sticky = 0;
  for (; *p >= '0' && *p <= '9'; p++, any = 1) {
    if (n < 810) dig[n++] = *p;
    else exp10++, sticky |= *p != '0';
  }
  if (*p == '.') {
    const char *q = p + 1;
    int frac = 0;
    for (; *q >= '0' && *q <= '9'; q++, frac = 1) {
      if (n < 810) dig[n++] = *q, exp10--;
      else sticky |= *q != '0';
    }
    if (any || frac) p = q, any = 1;
  }
  if (!any) {
    *end = s;
    return 0;
  }
  if ((*p | 0x20) == 'e') {
    const char *q = p + 1;
    int eneg = 0, ev = 0, ed = 0;
    if (*q == '+' || *q == '-') eneg = *q++ == '-';
    for (; *q >= '0' && *q <= '9'; q++, ed = 1)
      if (ev < 100000) ev = ev * 10 + (*q - '0');
    if (ed) p = q, exp10 += eneg ? -ev : ev;
  }
  *end = p;
  if (sticky && n < 820) dig[n++] = '1', exp10--; /* below the kept digits: only rounds */
  return from_decimal(dig, n, exp10, neg);
}

/* parseInt's digits, base 10: [sign] digits (no white space skipped);
 * *end past them (s when none). */
double js_parse_int(const char *s, const char **end) {
  const char *p = s;
  int neg = 0;
  if (*p == '+' || *p == '-') neg = *p++ == '-';
  const char *d = p;
  while (*p >= '0' && *p <= '9') p++;
  if (p == d) {
    *end = s;
    return 0;
  }
  *end = p;
  return from_decimal(d, (int)(p - d), 0, neg);
}
