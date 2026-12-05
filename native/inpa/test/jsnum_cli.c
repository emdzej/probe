/* Reads "<hex bits> <op> <arg>" lines, prints jsnum's answer; with
 * tools/jsnum-check.mjs, which prints JS's. Ops: s String, f toFixed,
 * e toExponential (arg -1: none), p toPrecision, n parse (bits ignored,
 * arg the text), i ToInt32, t trunc, l floor. */
#include "jsnum.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
  char line[512], out[1400];
  while (fgets(line, sizeof line, stdin)) {
    unsigned long long b;
    char op;
    int arg, at = 0;
    if (sscanf(line, "%llx %c %n", &b, &op, &at) < 2) continue;
    double d;
    memcpy(&d, &b, 8);
    const char *rest = line + at;
    switch (op) {
    case 's': js_number_string(d, out, sizeof out); break;
    case 'f': arg = atoi(rest), js_to_fixed(d, arg, out, sizeof out); break;
    case 'e': arg = atoi(rest), js_to_exponential(d, arg, out, sizeof out); break;
    case 'p': arg = atoi(rest), js_to_precision(d, arg, out, sizeof out); break;
    case 'n': {
      char txt[256];
      size_t n = strcspn(rest, "\n");
      memcpy(txt, rest, n), txt[n] = 0;
      const char *end;
      double v = js_parse_decimal(txt, &end);
      unsigned long long vb;
      memcpy(&vb, &v, 8);
      snprintf(out, sizeof out, "%016llx %d", vb, (int)(end - txt));
      break;
    }
    case 'i': snprintf(out, sizeof out, "%d", js_int32(d)); break;
    case 't': { double t = js_trunc(d); unsigned long long tb; memcpy(&tb, &t, 8); snprintf(out, sizeof out, "%016llx", tb); break; }
    case 'l': { double t = js_floor(d); unsigned long long tb; memcpy(&tb, &t, 8); snprintf(out, sizeof out, "%016llx", tb); break; }
    default: snprintf(out, sizeof out, "?");
    }
    puts(out);
  }
  return 0;
}
