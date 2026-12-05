/* The two VMs behind one lane, driven only through the probe_* API: the IPO script calls
 * INPAapiJob, the host (this test) runs the job on the single probe_ediabas_t (which itself parks
 * on the wire), hands the results back, and the script reads them. Both programs are built in
 * memory; no BMW data. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#undef NDEBUG
#include <assert.h>
#include "probe/ediabas.h"
#include "probe/inpa.h"
#include "ediabasx/prg.h"
#include "../inpa/src/vm_internal.h"

/* SGBD job RES: xsend S0,"\x09" ; ergb NUM,42 ; eoj */
static const uint8_t SGBD_CODE[] = {
    0x2A, 0x18, 0x1C, 0x01, 0x00, 0x09,
    0x34, 0x85, 0x03, 0x00, 'N', 'U', 'M', 42,
    0x1D, 0x00,
};
static edxn_error_t sgbd_loader(void *ctx, const char *name, edxn_prg_t **out_prg, uint8_t **out_bytes) {
    (void)ctx; (void)name;
    uint8_t *code = (uint8_t *)malloc(sizeof SGBD_CODE);
    memcpy(code, SGBD_CODE, sizeof SGBD_CODE);
    edxn_prg_t *prg = (edxn_prg_t *)calloc(1, sizeof *prg);
    prg->header.version = 1;
    prg->code = code, prg->code_len = sizeof SGBD_CODE;
    prg->job_count = 1;
    prg->jobs = (edxn_prg_job_t *)calloc(1, sizeof(edxn_prg_job_t));
    strcpy(prg->jobs[0].name, "RES");
    *out_prg = prg, *out_bytes = code;
    return EDXN_OK;
}

enum { SLOT_JOB = 0x62, SLOT_RESULT_INT = 0x64 };
#define INS(o, x, y) { (uint8_t)(o), (uint8_t)(x), (uint16_t)(y), 0 }

static int exchanges, dialogs;

/* The host's job runner: the whole point of WAIT_JOB. */
static void run_job(probe_inpa_t *ip, probe_ediabas_t *eb, int *loaded) {
    assert(strcmp(probe_inpa_job_ecu(ip), "ECU") == 0);
    assert(strcmp(probe_inpa_job_name(ip), "RES") == 0);
    if (!*loaded) {
        assert(probe_ediabas_load_sgbd(eb, probe_inpa_job_ecu(ip)) == PROBE_DONE);
        *loaded = 1;
    }
    probe_status_t st = probe_ediabas_exec(eb, probe_inpa_job_name(ip), probe_inpa_job_params(ip), NULL, 0);
    while (st == PROBE_WAIT_EXCHANGE) {                    /* the single lane's wire */
        assert(probe_ediabas_req_op(eb) == PROBE_OP_SEND);
        exchanges++;
        probe_ediabas_reply(eb, 0, 0, (const uint8_t *)"\x55", 1);
        st = probe_ediabas_resume(eb);
    }
    assert(st == PROBE_DONE);
    uint8_t blob[512];
    size_t n = probe_ediabas_export_results(eb, blob, sizeof blob);
    assert(n > 0 && n <= sizeof blob);
    probe_inpa_reply_job(ip, 0, "", blob, n);
}

int main(void) {
    probe_ediabas_host_t eh = {0};
    eh.async = 1, eh.sgbd_loader = sgbd_loader;
    probe_ediabas_t *eb = probe_ediabas_new(&eh);
    probe_inpa_t *ip = probe_inpa_new(NULL, NULL);
    assert(eb && ip);

    ipx_value_t consts[5] = {
        { IPX_STRING, { .s = "ECU" } }, { IPX_STRING, { .s = "RES" } }, { IPX_STRING, { .s = "" } },
        { IPX_STRING, { .s = "" } },    { IPX_STRING, { .s = "NUM" } },
    };
    uint8_t globals[1] = { IPX_INT };
    ipx_insn_t code[] = {
        INS(IPX_FRAME, 0, 0),
        INS(IPX_LOAD, IPX_SCOPE_CONST, 0), INS(IPX_LOAD, IPX_SCOPE_CONST, 1),
        INS(IPX_LOAD, IPX_SCOPE_CONST, 2), INS(IPX_LOAD, IPX_SCOPE_CONST, 3),
        INS(IPX_CALL, 0, SLOT_JOB),
        INS(IPX_FRAME, 0, 0),
        INS(IPX_PUSHREF, IPX_SCOPE_GLOBAL, 0), INS(IPX_LOAD, IPX_SCOPE_CONST, 4), INS(IPX_PUSHIMM, 0x51, 1),
        INS(IPX_CALL, 0, SLOT_RESULT_INT),
        INS(IPX_RET, 0, 0),
    };
    ipx_file_t f;
    memset(&f, 0, sizeof f);
    ipx_func_t fn = { .h = { .type = IPX_B_FUNCTION, .id = 0, .name = "__inpa_startup__" },
                      .code = code, .n = (uint16_t)(sizeof code / sizeof code[0]) };
    f.functions = &fn, f.n_functions = 1;
    f.constants = consts, f.n_constants = 5;
    f.globals = globals, f.n_globals = 1;

    /* startup calls the job: the script parks on WAIT_JOB, the request is readable */
    assert(probe_inpa_start_file(ip, &f) == PROBE_WAIT_JOB);
    assert(strcmp(probe_inpa_job_ecu(ip), "ECU") == 0);

    /* ticking without an answer keeps asking (and does not run the job twice) */
    assert(probe_inpa_tick(ip) == PROBE_WAIT_JOB);

    int loaded = 0;
    run_job(ip, eb, &loaded);
    assert(exchanges == 1);

    /* the answer is in: the next tick finishes INPAapiJob and the script reads the result */
    assert(probe_inpa_tick(ip) == PROBE_DONE);
    ipx_vm_t *vm = ipx_inpa_vm(probe_inpa_core(ip));
    assert(vm->globals[0].kind == IPX_K_NUM && vm->globals[0].n == 42);

    /* a job error reaches the script as a failed job, not a hang */
    probe_inpa_free(ip);
    ip = probe_inpa_new(NULL, NULL);
    assert(probe_inpa_start_file(ip, &f) == PROBE_WAIT_JOB);
    probe_inpa_reply_job(ip, 1, "no interface", NULL, 0);
    assert(probe_inpa_tick(ip) == PROBE_DONE);
    vm = ipx_inpa_vm(probe_inpa_core(ip));
    assert(vm->globals[0].n == 0);                          /* no result: the script kept its default */

    probe_inpa_free(ip);
    probe_ediabas_free(eb);
    (void)dialogs;
    printf("  PASS: test_probe_inpa\n");
    return 0;
}
