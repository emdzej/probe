/* JavaScript's number conversions, exact, without libc's (jsnum.c). */
#ifndef INPAX_JSNUM_H
#define INPAX_JSNUM_H
#include <stddef.h>
#include <stdint.h>

double js_nan(void);
double js_inf(int neg);
int js_isnan(double d);
int js_isinf(double d);
double js_trunc(double d);
double js_floor(double d);
int32_t js_int32(double d);

void js_number_string(double v, char *out, size_t size);           /* String(v) */
void js_to_fixed(double v, int f, char *out, size_t size);         /* v.toFixed(f) */
void js_to_exponential(double v, int p, char *out, size_t size);   /* v.toExponential(p), p < 0: () */
void js_to_precision(double v, int p, char *out, size_t size);     /* v.toPrecision(p) */
/* A decimal literal at s ([sign] digits [. digits] [e [sign] digits]),
 * correctly rounded; *end past it (s when none, the value then 0). */
double js_parse_decimal(const char *s, const char **end);
/* parseInt(s, 10)'s digits: [sign] digits; *end past them (s when none). */
double js_parse_int(const char *s, const char **end);
#endif
