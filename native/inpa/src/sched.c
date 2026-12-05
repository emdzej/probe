/*
 * The schedulers: inpax's screen-executor.ts, statemachine-executor.ts,
 * main-scheduler.ts and the VM's menu handling (setMenu /
 * executeMenuItem). The TS runs each on its own timer; here the host calls
 * ipx_vm_tick() and one round does what the TS's timers would.
 */
#include "vm_internal.h"

#include <stdlib.h>
#include <string.h>

#define LINE_HEIGHT 4

uint32_t ipx_now(ipx_vm_t *vm) { return vm->host->now_ms ? vm->host->now_ms(vm) : 0; }

void ipx_sched_init(ipx_vm_t *vm) { vm->menu = -1; }

/* A context or screen still in use where it was dropped: freed next tick. */
static void bury(ipx_vm_t *vm, ipx_ctx_t *c) {
  if (!c) return;
  if (vm->n_grave == IPX_GRAVE) {
    ipx_log(vm, "grave full: context leaked");
    return;
  }
  vm->grave[vm->n_grave++] = c;
}

static void bury_screen(ipx_vm_t *vm, ipx_screen_exec_t *s) {
  if (!s) return;
  bury(vm, s->ctx);
  s->ctx = NULL;
  if (vm->n_grave_screens == IPX_GRAVE) {
    ipx_log(vm, "grave full: screen leaked");
    return;
  }
  vm->grave_screens[vm->n_grave_screens++] = s;
}

static void dig(ipx_vm_t *vm) {
  while (vm->n_grave) ipx_ctx_free(vm->grave[--vm->n_grave]);
  while (vm->n_grave_screens) free(vm->grave_screens[--vm->n_grave_screens]);
}

void ipx_sched_free(ipx_vm_t *vm) {
  if (vm->screen) ipx_ctx_free(vm->screen->ctx), free(vm->screen);
  vm->screen = NULL;
  ipx_ctx_free(vm->menu_ctx);
  vm->menu_ctx = NULL;
  for (int i = 0; i < vm->n_sm; i++) ipx_ctx_free(vm->sm[i].ctx);
  vm->n_sm = 0;
  dig(vm);
}

/* ---- timers (internal-functions settimer / testtimer) ---- */

int ipx_set_timer(ipx_vm_t *vm, int n, double ms) {
  ipx_timer_t *t;
  if (vm->screen) {
    if (n < 0 || n >= IPX_TIMERS) return ipx_vm_fail(vm, "Invalid timer number: %d (must be 0-%d)", n, IPX_TIMERS - 1);
    t = &vm->screen->timers[n];
  } else {
    if (n < 0 || n >= IPX_TIMERS) return 0; /* the TS's Map takes any number; none of ours do */
    t = &vm->timers[n];
  }
  t->set = 1, t->at = ipx_now(vm) + (uint32_t)(ms > 0 ? ms : 0);
  return 0;
}

int ipx_test_timer(ipx_vm_t *vm, int n) {
  ipx_timer_t *ts = vm->screen ? vm->screen->timers : vm->timers;
  if (n < 0 || n >= IPX_TIMERS || !ts[n].set) return 1; /* none: expired */
  return (int32_t)(ipx_now(vm) - ts[n].at) >= 0;
}

/* ---- screens ---- */

static void screen_stop(ipx_vm_t *vm) {
  if (vm->screen) vm->screen->running = 0;
}

int ipx_set_screen(ipx_vm_t *vm, uint16_t id, int frequent) {
  const ipx_screen_t *scr = ipx_screen(vm->file, id);
  if (vm->screen) {
    screen_stop(vm);
    bury_screen(vm, vm->screen);
    vm->screen = NULL;
  }
  if (!scr) return ipx_vm_fail(vm, "Screen not found: %u", id);
  ipx_screen_exec_t *s = calloc(1, sizeof *s);
  if (!s || !(s->ctx = ipx_ctx_new(vm))) return free(s), ipx_vm_fail(vm, "out of memory");
  s->screen = scr, s->frequent = frequent, s->running = 1;
  vm->screen = s;
  if (vm->host->set_screen) vm->host->set_screen(vm, id, frequent);
  uint16_t paintable = 0;
  for (uint16_t i = 0; i < scr->n_lines; i++)
    if (scr->lines[i].func.h.size > 0) paintable++;
  if (vm->host->set_total_lines) vm->host->set_total_lines(vm, paintable);
  return 0;
}

static int first_visible(ipx_vm_t *vm) { return vm->host->first_visible_line ? vm->host->first_visible_line(vm) : 0; }
static int visible_count(ipx_vm_t *vm) { return vm->host->visible_line_count ? vm->host->visible_line_count(vm) : 0; }
static void base_row(ipx_vm_t *vm, int row) {
  if (vm->host->set_line_base_row) vm->host->set_line_base_row(vm, row);
}
static void clear_rect(ipx_vm_t *vm, int row, int col, int w, int h) {
  if (vm->host->clear_rect) vm->host->clear_rect(vm, row, col, w, h);
}

/* executeInitPhase */
static int screen_init(ipx_vm_t *vm, ipx_screen_exec_t *s) {
  if (!s->alloc_done) {
    if (vm->host->blank_screen) vm->host->blank_screen(vm);
    if (ipx_exec(vm, &s->screen->alloc, s->ctx)) return -1;
    if (!s->running) return 0;
    s->alloc_done = 1;
  }
  base_row(vm, 0);
  if (s->screen->init.n) {
    if (ipx_exec(vm, &s->screen->init, s->ctx)) return -1;
    if (!s->running) return 0;
  }
  s->phase = 1;
  s->cycle_first = first_visible(vm);
  int count = visible_count(vm);
  if (count > 0 && s->cycle_first != s->prev_first) {
    base_row(vm, 0);
    clear_rect(vm, LINE_HEIGHT, 0, 80, count * LINE_HEIGHT);
    s->prev_first = s->cycle_first;
  }
  return 0;
}

/* executeLinePhase */
static int screen_lines(ipx_vm_t *vm, ipx_screen_exec_t *s) {
  int count = visible_count(vm), first = s->cycle_first;
  for (uint16_t i = 0; i < s->screen->n_lines; i++) {
    if (count && (i < first || i >= first + count)) continue;
    const ipx_line_t *l = &s->screen->lines[i];
    base_row(vm, (i - first + 1) * LINE_HEIGHT);
    if (ipx_exec(vm, &l->func, s->ctx)) return -1;
    if (!s->running) return 0;
    for (uint16_t k = 0; k < l->n_controls; k++) {
      if (ipx_exec(vm, &l->controls[k], s->ctx)) return -1;
      if (!s->running) return 0;
    }
  }
  return 0;
}

/* ScreenExecutor.tick: errors are logged, as the TS's catch. */
static void screen_tick(ipx_vm_t *vm) {
  ipx_screen_exec_t *s = vm->screen;
  if (!s || !s->running || s->phase == 2) return;
  int first = first_visible(vm), rc = 0;
  if (s->alloc_done && first != s->prev_first) {
    int count = visible_count(vm);
    if (count > 0) {
      base_row(vm, 0);
      clear_rect(vm, LINE_HEIGHT, 0, 80, count * LINE_HEIGHT);
    }
    s->cycle_first = s->prev_first = first;
  } else {
    s->phase = 0;
    rc = screen_init(vm, s);
    if (rc || !s->running) goto out;
  }
  s->phase = 1;
  rc = screen_lines(vm, s);
  if (rc || !s->running) goto out;
  s->phase = s->frequent ? 0 : 2;
out:
  if (rc) {
    ipx_log(vm, "screen: %s", vm->err);
    ipx_vm_clear_error(vm);
  }
}

/* ---- menus ---- */

/* setMenu: the UI and the menu's body run on the next round (the TS's
 * setTimeout 0), the handlers' context forgotten now. */
int ipx_set_menu(ipx_vm_t *vm, uint16_t id) {
  if (!ipx_menu(vm->file, id)) return ipx_vm_fail(vm, "Menu not found: %u", id);
  if (vm->menu_ctx) bury(vm, vm->menu_ctx), vm->menu_ctx = NULL;
  if (vm->n_menu_queue == IPX_MENU_QUEUE) return ipx_vm_fail(vm, "setmenu: too many at once");
  vm->menu_queue[vm->n_menu_queue++] = id;
  return 0;
}

static void menu_flush(ipx_vm_t *vm) {
  for (int q = 0; q < vm->n_menu_queue; q++) {
    const ipx_group_t *m = ipx_menu(vm->file, vm->menu_queue[q]);
    if (!m) continue;
    vm->menu = m->h.id;
    if (vm->host->set_menu) vm->host->set_menu(vm, m->h.id);
    for (uint16_t i = 0; i < m->n_items; i++)
      if (m->items[i].h.arg1[0] && vm->host->set_item) vm->host->set_item(vm, m->items[i].h.flags, m->items[i].h.arg1, 1);
    ipx_ctx_t *c = ipx_ctx_new(vm);
    if (!c) continue;
    if (ipx_exec(vm, &m->func, c)) {
      ipx_log(vm, "menu init block failed: %s", vm->err);
      ipx_vm_clear_error(vm);
      bury(vm, c);
    } else {
      if (vm->menu_ctx) bury(vm, vm->menu_ctx);
      vm->menu_ctx = c;
    }
  }
  vm->n_menu_queue = 0;
}

int ipx_vm_menu(const ipx_vm_t *vm) { return vm->menu; }

/* findMenuItemHandler + queueMenuAction: the latest key wins. */
void ipx_vm_menu_key(ipx_vm_t *vm, int item) {
  const ipx_group_t *m = vm->menu >= 0 ? ipx_menu(vm->file, (uint16_t)vm->menu) : NULL;
  if (!m) return;
  for (uint16_t i = 0; i < m->n_items; i++)
    if (m->items[i].h.flags == item) {
      vm->menu_action = &m->items[i];
      return;
    }
}

/* ---- state machines ---- */

/* By name, as the TS's Map (the last registered with the name). */
static const ipx_group_t *sm_by_name(ipx_vm_t *vm, const char *name) {
  for (int i = (int)vm->file->n_machines - 1; i >= 0; i--)
    if (!strcmp(vm->file->machines[i].h.name, name)) return &vm->file->machines[i];
  return NULL;
}

static const ipx_group_t *sm_by_handle(ipx_vm_t *vm, uint16_t id) {
  const ipx_group_t *g = ipx_machine(vm->file, id);
  return g ? sm_by_name(vm, g->h.name) : NULL;
}

static const ipx_func_t *find_state(const ipx_group_t *sm, const char *name) {
  if (!strcmp(name, "INIT")) return &sm->func;
  for (uint16_t i = 0; i < sm->n_items; i++)
    if (!strcmp(sm->items[i].h.name, name)) return &sm->items[i];
  return NULL;
}

static int sm_push(ipx_vm_t *vm, const ipx_group_t *sm) {
  if (vm->n_sm == IPX_SM_DEPTH) return ipx_vm_fail(vm, "state machines nested too deep");
  ipx_sm_frame_t *f = &vm->sm[vm->n_sm];
  if (!(f->ctx = ipx_ctx_new(vm))) return -1;
  f->sm = sm, f->state = "INIT", f->pending = NULL;
  vm->n_sm++;
  return 0;
}

static void sm_stop(ipx_vm_t *vm) {
  vm->sm_running = 0;
  while (vm->n_sm) bury(vm, vm->sm[--vm->n_sm].ctx);
}

int ipx_sm_start(ipx_vm_t *vm, uint16_t id) {
  const ipx_group_t *sm = sm_by_handle(vm, id);
  if (!sm) {
    ipx_log(vm, "setstatemachine state machine not found for handle %u", id);
    return 0;
  }
  sm_stop(vm);
  vm->sm_pending_state = NULL, vm->sm_pending_call = NULL, vm->sm_pending_return = 0;
  if (sm_push(vm, sm)) return -1;
  vm->sm_running = 1;
  return 0;
}

/* findStateNameByHandle */
int ipx_sm_set_state(ipx_vm_t *vm, uint16_t handle) {
  const char *name = NULL;
  for (uint16_t i = 0; i < vm->file->n_machines && !name; i++) {
    const ipx_group_t *g = &vm->file->machines[i];
    if (g->func.h.id == handle) name = "INIT";
    for (uint16_t k = 0; k < g->n_items && !name; k++)
      if (g->items[k].h.id == handle) name = g->items[k].h.name;
  }
  if (!name) {
    ipx_log(vm, "setstate state not found for handle %u", handle);
    return 0;
  }
  if (!vm->n_sm) return ipx_vm_fail(vm, "No active state machine for setstate()");
  vm->sm_pending_state = name;
  return 0;
}

int ipx_sm_call(ipx_vm_t *vm, uint16_t id) {
  const ipx_group_t *sm = sm_by_handle(vm, id);
  if (!sm) {
    ipx_log(vm, "callstatemachine state machine not found for handle %u", id);
    return 0;
  }
  vm->sm_pending_call = sm;
  return 0;
}

void ipx_sm_return(ipx_vm_t *vm) {
  if (vm->n_sm <= 1) sm_stop(vm);
  else vm->sm_pending_return = 1;
}

/* StateMachineExecutor.tick: one pending change, then the state's body. */
static int sm_tick(ipx_vm_t *vm) {
  if (!vm->sm_running || !vm->n_sm) return 0;
  if (vm->sm_pending_return) {
    vm->sm_pending_return = 0;
    bury(vm, vm->sm[--vm->n_sm].ctx);
    if (!vm->n_sm) vm->sm_running = 0;
  } else if (vm->sm_pending_call) {
    const ipx_group_t *sm = vm->sm_pending_call;
    vm->sm_pending_call = NULL;
    if (sm_push(vm, sm)) return -1;
  } else if (vm->sm_pending_state) {
    ipx_sm_frame_t *f = &vm->sm[vm->n_sm - 1];
    const char *name = vm->sm_pending_state;
    vm->sm_pending_state = NULL;
    if (!find_state(f->sm, name)) return ipx_vm_fail(vm, "State '%s' not found in state machine '%s'", name, f->sm->h.name);
    f->state = name;
  }
  if (!vm->n_sm) return 0;
  ipx_sm_frame_t *f = &vm->sm[vm->n_sm - 1];
  const ipx_func_t *st = find_state(f->sm, f->state);
  if (!st) return ipx_vm_fail(vm, "State '%s' not found in state machine '%s'", f->state, f->sm->h.name);
  vm->park_ok = 1, vm->park.stage = IPX_PARK_SM, vm->park.bury = NULL;
  int rc = ipx_exec(vm, st, f->ctx);
  vm->park_ok = 0;
  if (rc != IPX_PENDING) vm->park.stage = IPX_PARK_NONE;
  return rc;
}

/* ---- the VM's run and the main scheduler ---- */

int ipx_vm_run(ipx_vm_t *vm) {
  const ipx_func_t *init = ipx_function(vm->file, 0);
  if (!init) return ipx_vm_fail(vm, "__inpa_startup__ function not found");
  ipx_ctx_t *c = ipx_ctx_new(vm);
  if (!c) return -1;
  vm->park_ok = 1, vm->park.stage = IPX_PARK_INIT, vm->park.bury = c;
  int rc = ipx_exec(vm, init, c);
  vm->park_ok = 0;
  if (rc == IPX_PENDING) return rc; /* tick resumes it, then buries c and flushes the menu */
  vm->park.stage = IPX_PARK_NONE, vm->park.bury = NULL;
  bury(vm, c);
  if (!rc) menu_flush(vm);
  return rc;
}

int ipx_vm_running(const ipx_vm_t *vm) { return !vm->stopped; }

int ipx_vm_tick(ipx_vm_t *vm) {
  if (vm->stopped) return 0;
  int rc = 0, stage = IPX_PARK_NONE;
  if (vm->park.active) {
    /* A call parked on the host: finish it (the host answers from what it recorded), then carry on
     * with whatever the tick would have done after that unit of work. */
    vm->park_ok = 1;
    rc = ipx_resume(vm);
    vm->park_ok = 0;
    if (rc == IPX_PENDING) return 1;
    stage = vm->park.stage;
    ipx_ctx_t *b = vm->park.bury;
    vm->park.stage = IPX_PARK_NONE, vm->park.bury = NULL;
    if (b) bury(vm, b);
    if (stage == IPX_PARK_INIT) {
      if (!rc) menu_flush(vm);
      if (rc) ipx_log(vm, "tick: %s", vm->err), ipx_vm_clear_error(vm);
      return !vm->stopped;
    }
  } else {
    dig(vm);
    menu_flush(vm);
    if (vm->menu_action) {
      const ipx_func_t *item = vm->menu_action;
      vm->menu_action = NULL;
      if (vm->screen && vm->screen->running) screen_stop(vm);
      ipx_ctx_t *c = vm->menu_ctx, *own = NULL;
      if (!c) c = own = ipx_ctx_new(vm);
      if (c) {
        vm->park_ok = 1, vm->park.stage = IPX_PARK_MENU, vm->park.bury = own;
        rc = ipx_exec(vm, item, c);
        vm->park_ok = 0;
        if (rc == IPX_PENDING) return 1;
        vm->park.stage = IPX_PARK_NONE, vm->park.bury = NULL;
      } else {
        rc = -1;
      }
      if (own) bury(vm, own);
    }
  }
  if (!rc && !vm->stopped && stage != IPX_PARK_SM) {
    rc = sm_tick(vm);
    if (rc == IPX_PENDING) return 1;
  }
  if (rc) {
    ipx_log(vm, "tick: %s", vm->err);
    ipx_vm_clear_error(vm);
  }
  if (!vm->stopped) screen_tick(vm);
  return !vm->stopped;
}

/* VM.stop */
void ipx_vm_stop(ipx_vm_t *vm) {
  if (vm->park.active) {
    if (vm->park.bury) bury(vm, vm->park.bury);
    vm->park.bury = NULL, vm->park.stage = IPX_PARK_NONE;
    ipx_park_drop(vm);
  }
  vm->running = 0;
  vm->stopped = 1;
  screen_stop(vm);
  sm_stop(vm);
}
