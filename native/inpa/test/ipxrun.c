/*
 * Runs an IPO with a tracing host: every host system function and UI call
 * as one line, for comparing with inpax's TS (tools/ipxrun.mjs prints the
 * same). Deterministic: the clock moves 16 ms per round, the date is fixed,
 * out arguments stay as the script left them.
 *
 *   ipxrun [-n rounds] [-k round:item ...] file.ipo
 */
#include <inpax/vm.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t now;

/* no select between string literals (navx-cc's backend): a call */
__attribute__((noinline)) const char *sel(int b, const char *t, const char *f) { return b ? t : f; }
static void puts_tf(int b) { fputs(sel(b, "true", "false"), stdout); }

static void quote(const char *s) {
  putchar('"');
  for (const uint8_t *p = (const uint8_t *)s; *p; p++)
    if (*p < 0x20 || *p == '"' || *p == '\\' || *p >= 0x7f) printf("\\x%02x", *p);
    else putchar(*p);
  putchar('"');
}

static void args_out(const ipx_arg_t *a, uint8_t n) {
  putchar('(');
  for (uint8_t i = 0; i < n; i++) {
    if (i) putchar(',');
    if (a[i].dir != IPX_IN) putchar('&');
    else if (a[i].v.kind == IPX_K_STR) quote(ipx_arg_str(&a[i]));
    else {
      char buf[48];
      fputs(ipx_to_string(&a[i].v, buf, sizeof buf), stdout);
    }
  }
  puts(")");
}

static int h_sys(ipx_vm_t *vm, uint16_t slot, ipx_arg_t *args, uint8_t n) {
  printf("sys %s", ipx_vm_table(vm)->slots[slot].name);
  args_out(args, n);
  return 0;
}

static int h_native(ipx_vm_t *vm, const char *name, const char *sig, ipx_arg_t *args, uint8_t n) {
  (void)vm;
  printf("native %s:%s", name, sig);
  args_out(args, n);
  return 0;
}

static uint32_t h_now(ipx_vm_t *vm) { (void)vm; return now; }
static void h_clock(ipx_vm_t *vm, int tm[6]) {
  (void)vm;
  tm[0] = 1, tm[1] = 1, tm[2] = 2000, tm[3] = 12, tm[4] = 0, tm[5] = 0;
}
static void h_sleep(ipx_vm_t *vm, uint32_t ms) { (void)vm, now += ms; }
static void h_log(ipx_vm_t *vm, const char *msg) { (void)vm, fprintf(stderr, "log: %s\n", msg); }
static void h_set_screen(ipx_vm_t *vm, uint16_t id, int f) { (void)vm, printf("ui setScreen(%u,", id), puts_tf(f), puts(")"); }
static void h_total(ipx_vm_t *vm, uint16_t n) { (void)vm, printf("ui setTotalLines(%u)\n", n); }
static int h_first(ipx_vm_t *vm) { (void)vm; return 0; }
static int h_count(ipx_vm_t *vm) { (void)vm; return 0; }
static void h_base(ipx_vm_t *vm, int row) { (void)vm, printf("ui setLineBaseRow(%d)\n", row); }
static void h_clear(ipx_vm_t *vm, int r, int c, int w, int h) { (void)vm, printf("ui clearRect(%d,%d,%d,%d)\n", r, c, w, h); }
static void h_blank(ipx_vm_t *vm) { (void)vm, puts("ui blankScreen()"); }
static void h_menu(ipx_vm_t *vm, uint16_t id) { (void)vm, printf("ui setMenu(%u)\n", id); }
static void h_item(ipx_vm_t *vm, int item, const char *text, int en) {
  (void)vm;
  printf("ui setItem(%d,", item);
  quote(text);
  putchar(','), puts_tf(en), puts(")");
}
static void h_exited(ipx_vm_t *vm) { (void)vm, puts("exit"); }

static const ipx_host_t host = {
  .sys = h_sys, .native = h_native, .now_ms = h_now, .sleep_ms = h_sleep, .clock = h_clock, .log = h_log,
  .set_screen = h_set_screen, .set_total_lines = h_total, .first_visible_line = h_first,
  .visible_line_count = h_count, .set_line_base_row = h_base, .clear_rect = h_clear,
  .blank_screen = h_blank, .set_menu = h_menu, .set_item = h_item, .exited = h_exited,
};

int main(int argc, char **argv) {
  int rounds = 5, n_keys = 0, keys[16][2];
  const char *path = NULL;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "-n") && i + 1 < argc) rounds = atoi(argv[++i]);
    else if (!strcmp(argv[i], "-k") && i + 1 < argc && n_keys < 16 && sscanf(argv[++i], "%d:%d", &keys[n_keys][0], &keys[n_keys][1]) == 2) n_keys++;
    else path = argv[i];
  }
  if (!path) return fprintf(stderr, "usage: ipxrun [-n rounds] [-k round:item] file.ipo\n"), 2;
  FILE *fp = fopen(path, "rb");
  if (!fp) return fprintf(stderr, "%s: cannot open\n", path), 1;
  fseek(fp, 0, SEEK_END);
  long len = ftell(fp);
  fseek(fp, 0, SEEK_SET);
  uint8_t *data = malloc((size_t)len + 1);
  if (fread(data, 1, (size_t)len, fp) != (size_t)len) return fprintf(stderr, "read failed\n"), 1;
  fclose(fp);
  ipx_file_t f;
  char err[160];
  if (ipx_parse(&f, data, (size_t)len, err, sizeof err)) return fprintf(stderr, "%s\n", err), 1;
  ipx_vm_t *vm = ipx_vm_new(&f, NULL, &host, NULL);
  if (!vm) return fprintf(stderr, "vm\n"), 1;
  puts("run");
  if (ipx_vm_run(vm)) printf("error %s\n", ipx_vm_error(vm));
  for (int r = 1; r <= rounds && ipx_vm_running(vm); r++) {
    now += 16;
    for (int k = 0; k < n_keys; k++)
      if (keys[k][0] == r) ipx_vm_menu_key(vm, keys[k][1]);
    printf("round %d\n", r);
    ipx_vm_tick(vm);
  }
  ipx_vm_free(vm);
  ipx_free(&f);
  free(data);
  return 0;
}
