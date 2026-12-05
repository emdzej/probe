/*
 * The IPO virtual machine: a port of inpax's interpreter (packages/
 * interpreter: interpreter.ts, execution-context.ts, stack.ts, the screen,
 * state-machine and main schedulers, internal-functions.ts).
 *
 * Values behave as inpax's: each has its INPA type and, separately, a
 * JavaScript-like value (null, bool, number as a double, string), because
 * the TS's arithmetic, comparisons and conversions are JavaScript's and
 * scripts depend on them (docs/vm.md lists where the C differs on
 * purpose).
 *
 * The VM runs synchronously by default: a system function that waits for the
 * user (input dialogs, message boxes) blocks in the host, which can pump its
 * own events meanwhile, the way INPA's modal dialogs do on Windows.
 *
 * A host that cannot block (WASM, a browser) returns IPX_PENDING from `sys`
 * (or from an inpa op) instead: the VM parks the call, ipx_vm_tick() returns
 * with ipx_vm_parked() set, the host does the work and ticks again. The next
 * tick calls the same system function again with the same arguments, so the
 * host answers from what it recorded. Only calls made from a menu item, a
 * state machine or the startup function may park (ipx_vm_can_park()); screen
 * functions are synchronous.
 */
#ifndef INPAX_VM_H
#define INPAX_VM_H
#include <inpax/ipo.h>

/* Distinct from every value a host op legitimately returns (0, 1, -1, an app's own error codes). */
#define IPX_PENDING 0x4000   /* a host call's "not yet": the VM parks, see above */
#define IPX_UNHANDLED 0x4001 /* wait_ms only: not provided, use sleep_ms / now_ms */

enum { IPX_IN = 1, IPX_OUT = 2, IPX_INOUT = 3 };       /* parameter directions */
enum { IPX_K_NULL, IPX_K_BOOL, IPX_K_NUM, IPX_K_STR }; /* a value's JS kind */
enum { IPX_SCOPE_GLOBAL = 0x00, IPX_SCOPE_CONST = 0x01, IPX_SCOPE_LOCAL = 0x02,
       IPX_SCOPE_SCREEN = 0x40, IPX_SCOPE_MENU = 0x41, IPX_SCOPE_MACHINE = 0x42,
       IPX_SCOPE_STATE = 0x43 /* a state of a state machine (setstate) */ };

typedef struct ipx_str { uint32_t rc, len; char s[1]; } ipx_str_t; /* NUL-terminated, CP1252 */

typedef struct {
  uint8_t type;      /* enum ipx_value_type */
  uint8_t kind;      /* IPX_K_* */
  uint8_t is_ref, ref_scope;
  uint32_t ref_index; /* locals: absolute stack index */
  double n;          /* BOOL (0/1), numbers */
  ipx_str_t *s;      /* STR */
} ipx_slot_t;

/* One system-function slot: name and parameters (direction << 4 | type). */
typedef struct {
  const char *name;
  const uint8_t *params;
  uint8_t n_params, variadic;
} ipx_sysfn_t;
typedef struct { const ipx_sysfn_t *slots; uint16_t n; } ipx_systable_t;
extern const ipx_systable_t ipx_sys_inpa, ipx_sys_cabi; /* src/systab.c */

/* An argument the VM popped for a system function or CALLE. */
typedef struct {
  uint8_t dir, type; /* IPX_IN/OUT/INOUT, the parameter's type */
  ipx_slot_t v;      /* IN, INOUT: the value, converted to the type */
  ipx_slot_t ref;    /* OUT, INOUT: where the answer goes */
} ipx_arg_t;

typedef struct ipx_vm ipx_vm_t;

/* What the host gives the VM. A static const table on OS-9 (no function
 * addresses taken in code). Every hook may be NULL. */
typedef struct {
  /* Every system function the VM doesn't run itself, by slot of the
   * table in use. 0, or -1 with ipx_vm_fail(). */
  int (*sys)(ipx_vm_t *vm, uint16_t slot, ipx_arg_t *args, uint8_t n);
  /* CALLE (a DLL import): name ("kernel32::GetPrivateProfileStringA"), its
   * signature letters, the arguments in order. NULL: the call is dropped. */
  int (*native)(ipx_vm_t *vm, const char *name, const char *sig, ipx_arg_t *args, uint8_t n);
  uint32_t (*now_ms)(ipx_vm_t *vm);
  void (*sleep_ms)(ipx_vm_t *vm, uint32_t ms); /* delay(); NULL: waits on now_ms */
  void (*clock)(ipx_vm_t *vm, int tm[6]);       /* day, month, year, hour, minute, second */
  void (*log)(ipx_vm_t *vm, const char *msg);
  /* The UI calls the schedulers make, as inpax's IUIProvider. */
  void (*set_screen)(ipx_vm_t *vm, uint16_t id, int frequent);
  void (*set_total_lines)(ipx_vm_t *vm, uint16_t n);
  int (*first_visible_line)(ipx_vm_t *vm);
  int (*visible_line_count)(ipx_vm_t *vm); /* 0: all */
  void (*set_line_base_row)(ipx_vm_t *vm, int row);
  void (*clear_rect)(ipx_vm_t *vm, int row, int col, int w, int h);
  void (*blank_screen)(ipx_vm_t *vm);
  void (*set_menu)(ipx_vm_t *vm, uint16_t id);
  void (*set_item)(ipx_vm_t *vm, int item, const char *text, int enabled);
  void (*exited)(ipx_vm_t *vm); /* the script called exit() */
  /* delay() for a host that cannot block: 0 when done, IPX_PENDING to park (the
   * next tick calls it again, and it returns 0 once the wait is over), -1.
   * Tried before sleep_ms. */
  int (*wait_ms)(ipx_vm_t *vm, uint32_t ms);
} ipx_host_t;

/* table NULL: by the file, v1.x NCSEXPER CABI, else INPA. */
ipx_vm_t *ipx_vm_new(const ipx_file_t *f, const ipx_systable_t *table, const ipx_host_t *host, void *user);
void ipx_vm_free(ipx_vm_t *vm);
void *ipx_vm_user(const ipx_vm_t *vm);
const ipx_file_t *ipx_vm_file(const ipx_vm_t *vm);
const ipx_systable_t *ipx_vm_table(const ipx_vm_t *vm);

/* __inpa_startup__ (function 0), then the menu it set. 0 or -1; IPX_PENDING when
 * it parked (tick to resume). */
int ipx_vm_run(ipx_vm_t *vm);
/* A call is parked, waiting for the host; tick again once it has the answer. */
int ipx_vm_parked(const ipx_vm_t *vm);
/* The call being made may park (IPX_PENDING); if not, a host must answer it now. */
int ipx_vm_can_park(const ipx_vm_t *vm);
/* One scheduler round (the menu key queued, the state machine, the
 * screen); call it every ~16 ms. 1 while the script runs, 0 once stopped. */
int ipx_vm_tick(ipx_vm_t *vm);
/* F-key `item` on the current menu: its handler runs on the next tick. */
void ipx_vm_menu_key(ipx_vm_t *vm, int item);
void ipx_vm_stop(ipx_vm_t *vm);
int ipx_vm_running(const ipx_vm_t *vm);
int ipx_vm_menu(const ipx_vm_t *vm); /* -1: none */

/* The last error ("" for none); ipx_vm_fail sets it (printf-like), -1. */
const char *ipx_vm_error(const ipx_vm_t *vm);
int ipx_vm_fail(ipx_vm_t *vm, const char *fmt, ...);

/* Arguments, as the TS's popInt/popReal/popBool/popString saw them. */
double ipx_arg_num(const ipx_arg_t *a);
int32_t ipx_arg_int(const ipx_arg_t *a);
int ipx_arg_bool(const ipx_arg_t *a);
const char *ipx_arg_str(const ipx_arg_t *a); /* "" unless a string */
/* Answers into OUT / INOUT arguments: a number, bool or string value with
 * the parameter's type (as the TS: the value as given). 0 or -1. */
int ipx_out_num(ipx_vm_t *vm, const ipx_arg_t *a, double v);
int ipx_out_bool(ipx_vm_t *vm, const ipx_arg_t *a, int b);
int ipx_out_str(ipx_vm_t *vm, const ipx_arg_t *a, const char *s, size_t len);

/* A value as JS's String(v) (into buf, at most size-1 bytes); buf. */
const char *ipx_to_string(const ipx_slot_t *v, char *buf, size_t size);
double ipx_to_number(const ipx_slot_t *v);
#endif
