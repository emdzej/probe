/*
 * INPA's runtime around the VM: the screen state an app draws, the
 * system functions behind it (UI, EDIABAS, INP1, dialogs, files) and the
 * Windows imports INPA scripts call. A port of inpax's ui-provider-core
 * (the screen buffer and element lists), its dispatcher, the EDIABAS and
 * INP1 providers, the CLI's native imports and the FsLesen report.
 *
 * The app supplies what's platform-specific (ipx_inpa_ops_t): EDIABAS jobs,
 * reading files, the user's answers to dialogs, the clock. Everything
 * here is portable C, the same on the host and the unit.
 */
#ifndef INPAX_INPA_H
#define INPAX_INPA_H
#include <inpax/vm.h>

#define IPX_COLS 80
#define IPX_ROWS 64
#define IPX_ITEMS 24
#define IPX_ANALOGS 48
#define IPX_DIGITALS 48
#define IPX_BOXES 4
#define IPX_BOX_LINES 24
#define IPX_TOGGLES 32

/* One character cell: the script's colours, the text's size and
 * attributes (ftextout: size | attr << 2; 0 for plain text), and which
 * write put it there (0: none), so a renderer can draw each string whole
 * where it starts, as later writes left it. */
typedef struct { uint8_t ch, fg, bg, style; uint16_t id; } ipx_cell_t;

typedef struct {
  int row, col;
  double value, min, max, min_valid, max_valid;
  char format[24];
  int mode, multi; /* multianalogout: multi 1 and its mode */
} ipx_analog_t;

typedef struct { int row, col, value; char on[64], off[64]; } ipx_digital_t;
typedef struct { int row, col; uint8_t fg, bg; char text[96]; } ipx_boxline_t;
typedef struct {
  int used, num, row, col, height, width;
  uint8_t fg, bg;
  char title[96];
  ipx_boxline_t lines[IPX_BOX_LINES];
  int n_lines;
} ipx_userbox_t;
typedef struct { int item, enabled; char text[64]; } ipx_item_t;

/* What the screen shows (ui-provider-core's UIProviderState). Rows count
 * from the top: the title strip 0–3, then the LINEs, 4 rows each. */
typedef struct {
  char title[128], menu_title[128];
  int screen, cyclic, menu; /* -1: none */
  int fg, bg;               /* setcolor */
  ipx_cell_t cells[IPX_ROWS][IPX_COLS];
  uint8_t last_len[IPX_ROWS][IPX_COLS]; /* the last write's length at a place */
  ipx_analog_t analog[IPX_ANALOGS];
  int n_analog;
  ipx_digital_t digital[IPX_DIGITALS];
  int n_digital;
  ipx_userbox_t boxes[IPX_BOXES];
  ipx_item_t items[IPX_ITEMS]; /* by item number */
  int n_items;
  int first_visible, visible_count, total_lines; /* INPA's pager, in LINEs */
  int line_base;
  int input_state; /* getinputstate: 0 answered, 1 cancelled */
  uint32_t version; /* bumped on every change */
  uint16_t writes;  /* the last write id */
} ipx_ui_t;

/* A dialog the script opened; the app shows it and fills the answer. */
enum {
  IPX_D_MESSAGE, /* messagebox, infobox */
  IPX_D_TEXT,    /* inputtext; input2text (label1, label2 → s1, s2) */
  IPX_D_NUM,     /* inputnum (real), inputint (whole), input2int: n1 (n2), min/max */
  IPX_D_HEX,     /* inputhex, input2hex, input2hexnum: s1 (s2 or n2), hmin/hmax */
  IPX_D_DIGITAL, /* inputdigital: b, label1 off, label2 on */
  IPX_D_TOGGLE,  /* togglelist / select: the toggles; s1 the picks, "1 3 4" (the runtime makes the masks) */
  IPX_D_SCRIPT,  /* scriptselect: file the INI; s1 the chosen IPO */
  IPX_D_VIEW,    /* viewopen: text (len) under title */
};

typedef struct {
  int type;
  int two;     /* input2…: two fields */
  int whole;   /* NUM: integers only */
  int second_num; /* HEX: the second field is a number (input2hexnum) */
  const char *title, *text, *label1, *label2;
  double min1, max1, min2, max2;
  const char *hmin1, *hmax1, *hmin2, *hmax2;
  const char *file;
  const char *toggles[IPX_TOGGLES];
  int n_toggles, multi;
  const char *view;
  size_t view_len;
  /* the answer */
  char s1[256], s2[256];
  double n1, n2;
  int b;
} ipx_dialog_t;

/* One EDIABAS result as the app's EDIABAS gave it. */
enum { IPX_R_INT = 1, IPX_R_REAL, IPX_R_TEXT, IPX_R_BINARY };
typedef struct {
  int kind;
  double n;          /* INT, REAL */
  const char *bytes; /* TEXT (CP1252), BINARY */
  size_t len;
} ipx_result_t;

typedef struct ipx_inpa ipx_inpa_t;

typedef struct {
  /* EDIABAS: run a job (0 ok; else the error, text by job_error); the
   * last job's data sets; one result, set 0 being the system set (1 found). */
  int (*job)(ipx_inpa_t *in, const char *ecu, const char *job, const char *para, const char *results);
  const char *(*job_error)(ipx_inpa_t *in);
  int (*sets)(ipx_inpa_t *in);
  int (*result)(ipx_inpa_t *in, const char *name, int set, ipx_result_t *r);
  /* A whole file (malloc'd, the caller frees), by the app's path; NULL if none. */
  uint8_t *(*read_file)(ipx_inpa_t *in, const char *path, size_t *len);
  /* Whether path is a file. */
  int (*exists)(ipx_inpa_t *in, const char *path);
  /* The user's answer: 1 given, 0 cancelled. May run the app's own loop. */
  int (*dialog)(ipx_inpa_t *in, ipx_dialog_t *d);
  void (*changed)(ipx_inpa_t *in); /* the screen state changed */
  uint32_t (*now_ms)(ipx_inpa_t *in);
  void (*sleep_ms)(ipx_inpa_t *in, uint32_t ms);
  void (*clock)(ipx_inpa_t *in, int tm[6]); /* day, month, year, hour, minute, second */
  void (*log)(ipx_inpa_t *in, const char *msg);
  /* Asynchronous hosts: job, dialog and wait_ms may return IPX_PENDING (vm.h) after recording the
   * request; the next tick repeats the call and they answer from the reply. Check
   * ipx_vm_can_park(ipx_inpa_vm(in)) first: outside a menu item / state machine they must block. */
  int (*wait_ms)(ipx_inpa_t *in, uint32_t ms);
} ipx_inpa_ops_t;

typedef struct {
  const char *root;      /* INPA's root: <root>/EC-APPS/INPA/CFGDAT, <root>/EDIABAS/BIN */
  const char *ecu_path;  /* apiGetConfig ECUPATH */
  const char *interface; /* apiGetConfig INTERFACE */
  const char *ini_path;  /* apiGetConfig EDIABASINIPATH */
} ipx_inpa_config_t;

ipx_inpa_t *ipx_inpa_new(const ipx_inpa_ops_t *ops, const ipx_inpa_config_t *cfg, void *user);
void ipx_inpa_free(ipx_inpa_t *in);
void *ipx_inpa_user(const ipx_inpa_t *in);

/* Load a script (the IPO's bytes) and run its startup. 0, or -1 with
 * ipx_inpa_error(). */
int ipx_inpa_start(ipx_inpa_t *in, const uint8_t *ipo, size_t len);
/* The same for a script built in memory (tests, generated scripts): borrowed, must outlive the run. */
int ipx_inpa_start_file(ipx_inpa_t *in, const ipx_file_t *f);
/* One round of the script (~16 ms apart). 1 while it runs. */
int ipx_inpa_tick(ipx_inpa_t *in);
/* Async hosts: a system call is parked on an op that answered IPX_PENDING; answer it, then tick. */
int ipx_inpa_parked(const ipx_inpa_t *in);
/* An F-key: 1..10, Shift+F 11..20. */
void ipx_inpa_key(ipx_inpa_t *in, int item);
/* INPA's pager: how many LINEs fit (0: all), and a step up or down. */
void ipx_inpa_set_visible(ipx_inpa_t *in, int lines);
void ipx_inpa_scroll(ipx_inpa_t *in, int delta);
const ipx_ui_t *ipx_inpa_ui(const ipx_inpa_t *in);
ipx_vm_t *ipx_inpa_vm(const ipx_inpa_t *in);
const char *ipx_inpa_error(const ipx_inpa_t *in);
/* After the script picked another (scriptselect), its IPO name; "" none. */
const char *ipx_inpa_next(const ipx_inpa_t *in);
/* A path in INPA's terms (Windows, maybe relative) as the app's path into
 * buf: the first that exists of <root>/EDIABAS/BIN/p, <root>/EC-APPS/INPA/
 * CFGDAT/p, <root>/p, p (the TS's resolveIniPath). 0, or -1 for none. */
int ipx_inpa_path(ipx_inpa_t *in, const char *p, char *buf, size_t size);

/* scriptselect's list (web-provider script-select.ts): the INI's sections
 * as a tree (a section's parent is the longest "_"-prefix that is one, else
 * the root: the section with the fewest parts), each with its DESCRIPTION
 * and ENTRY lines "ipo, text, extra". Children sorted by name. */
typedef struct { const char *section, *description; int parent, depth; } ipx_script_node_t;
typedef struct { int node; const char *ipo, *text, *extra; } ipx_script_entry_t;
typedef struct {
  char *buf;
  ipx_script_node_t *nodes; /* in tree order: a node, then its children */
  ipx_script_entry_t *entries;
  int n_nodes, n_entries;
} ipx_scripts_t;
/* The list in `file` (INPA's name, found as ipx_inpa_path does). 0 or -1. */
int ipx_inpa_scripts(ipx_inpa_t *in, const char *file, ipx_scripts_t *out);
void ipx_scripts_free(ipx_scripts_t *s);
#endif
