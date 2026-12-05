/* The IPO VM's suspension: a system call may answer IPX_PENDING, the VM parks it, the next tick
 * repeats the call with the same arguments and the script runs on. The program is built in memory
 * (no IPO file): startup = delay(50); INPAapiJob("ECU","JOB","PARA","RES"); delay(7). */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#undef NDEBUG
#include <assert.h>
#include <inpax/vm.h>
#include "../src/systab.h"

enum { SLOT_DELAY = 0x1b, SLOT_JOB = 0x62 };

static struct { int wait_calls, job_calls; uint32_t last_ms; int job_args_ok; int can_park_seen; } T;
static int answered_wait, answered_job; /* the host has the reply */

static int h_wait(ipx_vm_t *vm, uint32_t ms) {
  assert(ipx_vm_can_park(vm));
  T.wait_calls++, T.last_ms = ms;
  if (!answered_wait) return IPX_PENDING;
  answered_wait = 0;
  return 0;
}
static int h_sys(ipx_vm_t *vm, uint16_t slot, ipx_arg_t *a, uint8_t n) {
  assert(slot == SLOT_JOB && n == 4);
  assert(ipx_vm_can_park(vm));
  T.job_calls++;
  T.job_args_ok = !strcmp(ipx_arg_str(&a[0]), "ECU") && !strcmp(ipx_arg_str(&a[1]), "JOB") &&
                  !strcmp(ipx_arg_str(&a[2]), "PARA") && !strcmp(ipx_arg_str(&a[3]), "RES");
  if (!answered_job) return IPX_PENDING;
  answered_job = 0;
  return 0;
}

static const ipx_host_t HOST = { .sys = h_sys, .wait_ms = h_wait };

#define INS(o, x, y) { (uint8_t)(o), (uint8_t)(x), (uint16_t)(y), 0 }

int main(void) {
  ipx_value_t consts[4] = {
    { IPX_STRING, { .s = "ECU" } }, { IPX_STRING, { .s = "JOB" } },
    { IPX_STRING, { .s = "PARA" } }, { IPX_STRING, { .s = "RES" } },
  };
  ipx_insn_t code[] = {
    INS(IPX_FRAME, 0, 0), INS(IPX_PUSHIMM, 0x51, 50), INS(IPX_CALL, 0, SLOT_DELAY),
    INS(IPX_FRAME, 0, 0),
    INS(IPX_LOAD, IPX_SCOPE_CONST, 0), INS(IPX_LOAD, IPX_SCOPE_CONST, 1),
    INS(IPX_LOAD, IPX_SCOPE_CONST, 2), INS(IPX_LOAD, IPX_SCOPE_CONST, 3),
    INS(IPX_CALL, 0, SLOT_JOB),
    INS(IPX_FRAME, 0, 0), INS(IPX_PUSHIMM, 0x51, 7), INS(IPX_CALL, 0, SLOT_DELAY),
    INS(IPX_RET, 0, 0),
  };
  ipx_file_t f;
  memset(&f, 0, sizeof f);
  ipx_func_t fn = { .h = { .type = IPX_B_FUNCTION, .id = 0, .name = "__inpa_startup__" },
                    .code = code, .n = (uint16_t)(sizeof code / sizeof code[0]) };
  f.functions = &fn, f.n_functions = 1;
  f.constants = consts, f.n_constants = 4;

  ipx_vm_t *vm = ipx_vm_new(&f, &ipx_sys_inpa, &HOST, NULL);
  assert(vm);

  /* startup runs delay(50): the host answers PENDING, the VM parks and run() reports it */
  assert(ipx_vm_run(vm) == IPX_PENDING);
  assert(ipx_vm_parked(vm) && T.wait_calls == 1 && T.last_ms == 50);

  /* a tick before the host has the answer repeats the call, which parks again */
  assert(ipx_vm_tick(vm) == 1);
  assert(ipx_vm_parked(vm) && T.wait_calls == 2 && T.job_calls == 0);

  /* the wait is over: the next tick finishes delay(50) and runs on into the job, which parks */
  answered_wait = 1;
  assert(ipx_vm_tick(vm) == 1);
  assert(ipx_vm_parked(vm) && T.wait_calls == 3 && T.job_calls == 1 && T.job_args_ok);

  /* the job is answered: it finishes (with its arguments intact) and delay(7) parks */
  answered_job = 1;
  assert(ipx_vm_tick(vm) == 1);
  assert(T.job_calls == 2 && T.job_args_ok);
  assert(ipx_vm_parked(vm) && T.last_ms == 7);

  /* ... and the last delay finishes the script */
  answered_wait = 1;
  assert(ipx_vm_tick(vm) == 1);
  assert(!ipx_vm_parked(vm) && ipx_vm_running(vm));
  assert(ipx_vm_error(vm)[0] == 0);

  /* stopping while parked frees the parked call */
  answered_wait = 0;
  assert(ipx_vm_run(vm) == IPX_PENDING);
  ipx_vm_stop(vm);
  assert(!ipx_vm_parked(vm));
  ipx_vm_free(vm);
  printf("  PASS: test_park\n");
  return 0;
}
