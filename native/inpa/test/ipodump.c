/* Canonical dump of a parsed IPO, for comparing with inpax's TS parser
 * (tools/ipodump.mjs). Strings as hex of their CP1252 bytes. */
#include <inpax/ipo.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t fnv(const ipx_func_t *fn) {
  uint32_t h = 2166136261u;
  for (uint16_t i = 0; i < fn->n; i++) {
    uint32_t w = (uint32_t)fn->code[i].op | (uint32_t)fn->code[i].a1 << 8 | (uint32_t)fn->code[i].a2 << 16;
    for (int b = 0; b < 4; b++) h = (h ^ (w >> (8 * b) & 0xff)) * 16777619u;
  }
  return h;
}

static void hex(const char *s) {
  if (!*s) putchar('-');
  for (; *s; s++) printf("%02x", (uint8_t)*s);
}

static void hdr(const ipx_block_hdr_t *h) {
  printf("%u %u ", h->type, h->id);
  hex(h->name);
  putchar(' ');
  hex(h->arg1);
  putchar(' ');
  hex(h->arg2);
}

static void func(const char *tag, const ipx_func_t *fn) {
  printf(" %s:%u:%08x", tag, fn->n, fnv(fn));
}

static int cmp_id(const void *a, const void *b, size_t off) {
  return (int)((const ipx_block_hdr_t *)((const char *)a + off))->id - (int)((const ipx_block_hdr_t *)((const char *)b + off))->id;
}
static int cmp_func(const void *a, const void *b) { return cmp_id(a, b, 0); }
static int cmp_screen(const void *a, const void *b) { return cmp_id(a, b, 0); }
static int cmp_group(const void *a, const void *b) { return cmp_id(a, b, 0); }

int main(int argc, char **argv) {
  if (argc != 2) return fprintf(stderr, "usage: ipodump file.ipo\n"), 2;
  FILE *fp = fopen(argv[1], "rb");
  if (!fp) return perror(argv[1]), 1;
  fseek(fp, 0, SEEK_END);
  long len = ftell(fp);
  fseek(fp, 0, SEEK_SET);
  uint8_t *data = malloc((size_t)len + 1);
  if (fread(data, 1, (size_t)len, fp) != (size_t)len) return fprintf(stderr, "read failed\n"), 1;
  fclose(fp);
  ipx_file_t f;
  char err[160];
  if (ipx_parse(&f, data, (size_t)len, err, sizeof err)) return printf("error\n"), fprintf(stderr, "%s: %s\n", argv[1], err), 1;
  printf("v %u %u\n", f.version_hi, f.version_lo);
  printf("g %u", f.n_globals);
  for (uint16_t i = 0; i < f.n_globals; i++) printf(" %u", f.globals[i]);
  printf("\nc %u\n", f.n_constants);
  for (uint16_t i = 0; i < f.n_constants; i++) {
    const ipx_value_t *v = &f.constants[i];
    printf("  %u ", v->type);
    if (v->type == IPX_STRING) hex(v->v.s);
    else if (v->type == IPX_REAL) {
      uint64_t b;
      memcpy(&b, &v->v.f, 8);
      printf("%016llx", (unsigned long long)b);
    }
    else printf("%d", v->v.i);
    putchar('\n');
  }
  qsort(f.functions, f.n_functions, sizeof *f.functions, cmp_func);
  qsort(f.screens, f.n_screens, sizeof *f.screens, cmp_screen);
  qsort(f.menus, f.n_menus, sizeof *f.menus, cmp_group);
  qsort(f.machines, f.n_machines, sizeof *f.machines, cmp_group);
  for (uint16_t i = 0; i < f.n_functions; i++) {
    printf("f ");
    hdr(&f.functions[i].h);
    func("code", &f.functions[i]);
    putchar('\n');
  }
  for (uint16_t i = 0; i < f.n_screens; i++) {
    const ipx_screen_t *s = &f.screens[i];
    printf("s ");
    hdr(&s->h);
    func("alloc", &s->alloc);
    if (s->init.n) func("init", &s->init);
    putchar('\n');
    for (uint16_t l = 0; l < s->n_lines; l++) {
      printf("  l ");
      hdr(&s->lines[l].func.h);
      func("code", &s->lines[l].func);
      for (uint16_t c = 0; c < s->lines[l].n_controls; c++) func("ctl", &s->lines[l].controls[c]);
      putchar('\n');
    }
  }
  for (int k = 0; k < 2; k++) {
    const ipx_group_t *g = k ? f.machines : f.menus;
    uint16_t n = k ? f.n_machines : f.n_menus;
    for (uint16_t i = 0; i < n; i++) {
      printf("%c ", k ? 'x' : 'm');
      hdr(&g[i].h);
      func("code", &g[i].func);
      for (uint16_t c = 0; c < g[i].n_items; c++) func("item", &g[i].items[c]);
      putchar('\n');
    }
  }
  ipx_free(&f);
  free(data);
  return 0;
}
