#ifndef INPAX_VM_INTERNAL_H
#define INPAX_VM_INTERNAL_H
#include <inpax/vm.h>

/* A call frame (stack.ts CallFrame): FRAME pushes one, CALL fills in the
 * return address, RET and system calls pop it. */
typedef struct {
  const ipx_func_t *ret; /* NULL: no caller */
  uint32_t ip, saved_off, marker;
} ipx_frame_t;

/* An ExecutionContext: its own value stack and frames. */
typedef struct ipx_ctx {
  ipx_slot_t *v;
  uint32_t n, cap, off;
  ipx_frame_t *frames;
  uint32_t n_frames, cap_frames;
} ipx_ctx_t;

#define IPX_TIMERS 8
#define IPX_MENU_QUEUE 8
#define IPX_SM_DEPTH 16
#define IPX_GRAVE 32

typedef struct { int set; uint32_t at; } ipx_timer_t;

/* screen-executor.ts */
typedef struct {
  const ipx_screen_t *screen;
  int frequent, running, alloc_done;
  int phase; /* 0 init, 1 line, 2 idle */
  int cycle_first, prev_first;
  ipx_ctx_t *ctx;
  ipx_timer_t timers[IPX_TIMERS];
} ipx_screen_exec_t;

typedef struct {
  const ipx_group_t *sm;
  const char *state, *pending;
  ipx_ctx_t *ctx;
} ipx_sm_frame_t;

/* A system call parked on IPX_PENDING, and what to do when it finishes. */
enum { IPX_PARK_NONE = 0, IPX_PARK_INIT, IPX_PARK_MENU, IPX_PARK_SM };
typedef struct {
  int active, stage;        /* IPX_PARK_* */
  ipx_ctx_t *c;             /* the context the call runs in */
  ipx_ctx_t *bury;          /* freed when the unit of work finishes (a throwaway menu context) */
  uint16_t slot;
  uint8_t n;
  int saved_running;        /* ipx_exec's saved state, restored when the unit finishes */
  const ipx_func_t *saved_block;
  uint32_t saved_ip;
  ipx_arg_t args[16];
} ipx_park_t;

struct ipx_vm {
  const ipx_file_t *file;
  const ipx_systable_t *table;
  const ipx_host_t *host;
  void *user;
  ipx_slot_t *globals, *consts;
  uint16_t n_globals, n_consts;
  uint8_t *builtin; /* per slot: the built-in, 0 for the host */
  char err[320];
  int where; /* err already says where */

  /* VMState */
  int running, condition, stopped;
  const ipx_func_t *block;
  uint32_t ip;
  ipx_ctx_t *cur; /* the context a system function was called from */

  int park_ok;       /* the exec in progress may suspend */
  ipx_park_t park;

  /* the schedulers (sched.c) */
  ipx_screen_exec_t *screen;
  ipx_ctx_t *menu_ctx;
  int menu; /* the menu the UI shows, -1 none */
  uint16_t menu_queue[IPX_MENU_QUEUE];
  int n_menu_queue;
  const ipx_func_t *menu_action;
  ipx_sm_frame_t sm[IPX_SM_DEPTH];
  int n_sm, sm_running;
  const char *sm_pending_state;
  const ipx_group_t *sm_pending_call;
  int sm_pending_return;
  ipx_timer_t timers[IPX_TIMERS]; /* settimer without a screen */
  /* freed at the next tick: still in use when they were dropped */
  ipx_ctx_t *grave[IPX_GRAVE];
  ipx_screen_exec_t *grave_screens[IPX_GRAVE];
  int n_grave, n_grave_screens;

  /* builtin.c: fileopen's in-memory file, as the TS */
  ipx_str_t **file_lines;
  uint32_t n_file_lines, file_read;
  int file_open;
};

/* One of two strings. navx-cc's MIPS backend can't select between string
 * literals (`b ? "x" : "y"`), and -Os turns an if/else into that select. */
const char *ipx_sel(int b, const char *t, const char *f);

/* vm.c */
ipx_str_t *ipx_str_new(const char *s, size_t len);
void ipx_slot_release(ipx_slot_t *v);
void ipx_slot_copy(ipx_slot_t *dst, const ipx_slot_t *src);
void ipx_slot_num(ipx_slot_t *v, uint8_t type, double n);
void ipx_slot_bool(ipx_slot_t *v, uint8_t type, int b);
int ipx_slot_str(ipx_vm_t *vm, ipx_slot_t *v, uint8_t type, const char *s, size_t len);
void ipx_slot_default(ipx_slot_t *v, uint8_t type);
int ipx_slot_stringify(ipx_vm_t *vm, ipx_slot_t *dst, const ipx_slot_t *v, uint8_t type);
int ipx_truthy(const ipx_slot_t *v);
double ipx_str_number(const char *s); /* JS Number(s) */
void ipx_js_number(double n, char *buf, size_t size);
int32_t ipx_int32(double n);
ipx_ctx_t *ipx_ctx_new(ipx_vm_t *vm);
void ipx_ctx_free(ipx_ctx_t *c);
int ipx_push(ipx_vm_t *vm, ipx_ctx_t *c, ipx_slot_t *v);
int ipx_pop(ipx_vm_t *vm, ipx_ctx_t *c, ipx_slot_t *out);
void ipx_pop_frame(ipx_ctx_t *c);
ipx_slot_t *ipx_by_ref(ipx_vm_t *vm, ipx_ctx_t *c, const ipx_slot_t *ref, ipx_slot_t *tmp);
int ipx_set_by_ref(ipx_vm_t *vm, ipx_ctx_t *c, const ipx_slot_t *ref, const ipx_slot_t *v);
int ipx_exec(ipx_vm_t *vm, const ipx_func_t *fn, ipx_ctx_t *c); /* IPX_PENDING: parked */
int ipx_resume(ipx_vm_t *vm);                                   /* finish the parked call, run on */
void ipx_park_drop(ipx_vm_t *vm);
int ipx_return(ipx_vm_t *vm, ipx_ctx_t *c);
void ipx_log(ipx_vm_t *vm, const char *fmt, ...);
void ipx_vm_clear_error(ipx_vm_t *vm);

/* builtin.c */
int ipx_builtins_init(ipx_vm_t *vm);
void ipx_builtins_free(ipx_vm_t *vm);
int ipx_builtin(ipx_vm_t *vm, int b, ipx_arg_t *args, uint8_t n);

/* sched.c */
void ipx_sched_init(ipx_vm_t *vm);
void ipx_sched_free(ipx_vm_t *vm);
uint32_t ipx_now(ipx_vm_t *vm);
int ipx_set_menu(ipx_vm_t *vm, uint16_t id);
int ipx_set_screen(ipx_vm_t *vm, uint16_t id, int frequent);
int ipx_sm_start(ipx_vm_t *vm, uint16_t id);
int ipx_sm_set_state(ipx_vm_t *vm, uint16_t handle);
int ipx_sm_call(ipx_vm_t *vm, uint16_t id);
void ipx_sm_return(ipx_vm_t *vm);
int ipx_set_timer(ipx_vm_t *vm, int n, double ms);
int ipx_test_timer(ipx_vm_t *vm, int n);
#endif
