/*
 * Runs an IPO on the INPA runtime with an empty EDIABAS (no results, as
 * inpax's NullEdiabasProvider) and dialogs answered "OK", empty, and prints
 * the screen after the start and each round: title, menu, the 80 × 30
 * character grid, the bars and lamps. tools/inpascreen.mjs prints the same
 * from inpax's ui-provider-core.
 *
 *   inpascreen [-n rounds] [-k round:item] [-t picks] [-r inpa-root] file.ipo
 *
 * -t answers togglelist with the picks ("1 3", 1-based) and prints the
 * toggles and each job's parameters, for the masks.
 */
#include <inpax/inpa.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint32_t now = 1000000;

static void quote(const char *s) {
  putchar('"');
  for (const uint8_t *p = (const uint8_t *)s; *p; p++)
    if (*p < 0x20 || *p == '"' || *p == '\\' || *p >= 0x7f) printf("\\x%02x", *p);
    else putchar(*p);
  putchar('"');
}

__attribute__((noinline)) const char *sel(int b, const char *t, const char *f) { return b ? t : f; }

static void num(double v) {
  char b[48];
  ipx_slot_t s = { 0 };
  s.kind = IPX_K_NUM, s.n = v;
  fputs(ipx_to_string(&s, b, sizeof b), stdout);
}

static void dump(const ipx_ui_t *u) {
  printf("title ");
  quote(u->title);
  printf("\nmenutitle ");
  quote(u->menu_title);
  printf("\nitems");
  for (int i = 0; i < u->n_items; i++) {
    printf(" %d:", u->items[i].item);
    quote(u->items[i].text);
    printf(":%s", sel(u->items[i].enabled, "1", "0"));
  }
  printf("\nscreen %d %d lines %d/%d/%d\n", u->screen, u->cyclic, u->first_visible, u->visible_count, u->total_lines);
  for (int r = 0; r < 30; r++) {
    char line[IPX_COLS + 1];
    int any = 0;
    for (int c = 0; c < IPX_COLS; c++) {
      line[c] = (char)u->cells[r][c].ch;
      any |= line[c] != ' ';
    }
    line[IPX_COLS] = 0;
    if (!any) continue;
    printf("row %2d ", r);
    quote(line);
    putchar('\n');
  }
  for (int i = 0; i < u->n_analog; i++) {
    const ipx_analog_t *a = &u->analog[i];
    printf("analog %d %d ", a->row, a->col);
    num(a->value), putchar(' '), num(a->min), putchar(' '), num(a->max), putchar(' ');
    num(a->min_valid), putchar(' '), num(a->max_valid), putchar(' ');
    quote(a->format);
    putchar('\n');
  }
  for (int i = 0; i < u->n_digital; i++) {
    const ipx_digital_t *d = &u->digital[i];
    printf("digital %d %d %d ", d->row, d->col, d->value);
    quote(d->on), putchar(' '), quote(d->off), putchar('\n');
  }
}

static const char *picks;

static int o_job(ipx_inpa_t *in, const char *ecu, const char *job, const char *para, const char *res) {
  (void)in, (void)res;
  if (picks) printf("job %s %s ", ecu, job), quote(para), putchar('\n');
  return 0;
}
static int o_sets(ipx_inpa_t *in) { (void)in; return 0; }
static int o_result(ipx_inpa_t *in, const char *name, int set, ipx_result_t *r) { (void)in, (void)name, (void)set, (void)r; return 0; }

static uint8_t *o_read(ipx_inpa_t *in, const char *path, size_t *len) {
  (void)in;
  FILE *f = fopen(path, "rb");
  if (!f) return NULL;
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  uint8_t *p = malloc((size_t)n + 1);
  if (p && fread(p, 1, (size_t)n, f) != (size_t)n) free(p), p = NULL;
  fclose(f);
  *len = (size_t)n;
  return p;
}

static int o_exists(ipx_inpa_t *in, const char *path) {
  (void)in;
  FILE *f = fopen(path, "rb");
  if (f) fclose(f);
  return f != NULL;
}

static int o_dialog(ipx_inpa_t *in, ipx_dialog_t *d) { /* "OK", empty; -t: the picks */
  (void)in;
  if (picks && d->type == IPX_D_TOGGLE) {
    printf("toggles %d multi %d:", d->n_toggles, d->multi);
    for (int i = 0; i < d->n_toggles; i++) putchar(' '), quote(d->toggles[i]);
    putchar('\n');
    snprintf(d->s1, sizeof d->s1, "%s", picks);
  }
  return 1;
}
static uint32_t o_now(ipx_inpa_t *in) { (void)in; return now; }
static void o_sleep(ipx_inpa_t *in, uint32_t ms) { (void)in, now += ms; }
static void o_clock(ipx_inpa_t *in, int tm[6]) {
  (void)in;
  tm[0] = 1, tm[1] = 1, tm[2] = 2000, tm[3] = 12, tm[4] = 0, tm[5] = 0;
}
static void o_log(ipx_inpa_t *in, const char *m) { (void)in, fprintf(stderr, "log: %s\n", m); }

static const ipx_inpa_ops_t ops = {
  .job = o_job, .sets = o_sets, .result = o_result, .read_file = o_read, .exists = o_exists,
  .dialog = o_dialog, .now_ms = o_now, .sleep_ms = o_sleep, .clock = o_clock, .log = o_log,
};

int main(int argc, char **argv) {
  int rounds = 3, n_keys = 0, keys[16][2];
  const char *path = NULL, *root = "", *list = NULL;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "-n") && i + 1 < argc) rounds = atoi(argv[++i]);
    else if (!strcmp(argv[i], "-r") && i + 1 < argc) root = argv[++i];
    else if (!strcmp(argv[i], "-s") && i + 1 < argc) list = argv[++i];
    else if (!strcmp(argv[i], "-t") && i + 1 < argc) picks = argv[++i];
    else if (!strcmp(argv[i], "-k") && i + 1 < argc && n_keys < 16 && sscanf(argv[++i], "%d:%d", &keys[n_keys][0], &keys[n_keys][1]) == 2) n_keys++;
    else path = argv[i];
  }
  if (list) { /* scriptselect's tree of an INI list */
    ipx_inpa_config_t cfg = { root, "", "", "" };
    ipx_inpa_t *in = ipx_inpa_new(&ops, &cfg, NULL);
    ipx_scripts_t s;
    if (ipx_inpa_scripts(in, list, &s)) return fprintf(stderr, "%s: no list\n", list), 1;
    for (int i = 0; i < s.n_nodes; i++) {
      printf("%*s[", s.nodes[i].depth * 2, ""), quote(s.nodes[i].section), printf("] "), quote(s.nodes[i].description), putchar('\n');
      for (int k = 0; k < s.n_entries; k++)
        if (s.entries[k].node == i) {
          printf("%*s- ", s.nodes[i].depth * 2, "");
          quote(s.entries[k].ipo), putchar(' '), quote(s.entries[k].text), putchar(' '), quote(s.entries[k].extra), putchar('\n');
        }
    }
    ipx_scripts_free(&s);
    ipx_inpa_free(in);
    return 0;
  }
  if (!path) return fprintf(stderr, "usage: inpascreen [-n rounds] [-k round:item] [-t picks] [-r root] file.ipo\n"), 2;
  size_t len;
  uint8_t *data = o_read(NULL, path, &len);
  if (!data) return fprintf(stderr, "%s: cannot read\n", path), 1;
  ipx_inpa_config_t cfg = { root, "", "", "" };
  ipx_inpa_t *in = ipx_inpa_new(&ops, &cfg, NULL);
  if (ipx_inpa_start(in, data, len)) printf("error %s\n", ipx_inpa_error(in));
  puts("== start");
  dump(ipx_inpa_ui(in));
  for (int r = 1; r <= rounds; r++) {
    now += 16;
    for (int k = 0; k < n_keys; k++)
      if (keys[k][0] == r) ipx_inpa_key(in, keys[k][1]);
    if (!ipx_inpa_tick(in)) {
      puts("== stopped");
      break;
    }
    printf("== round %d\n", r);
    dump(ipx_inpa_ui(in));
  }
  ipx_inpa_free(in);
  free(data);
  return 0;
}
