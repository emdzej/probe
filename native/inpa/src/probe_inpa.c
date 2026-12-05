#include <stdlib.h>
#include <string.h>
#include "probe/inpa.h"
#include "probe/results.h"

enum { REQ_NONE = 0, REQ_JOB, REQ_DIALOG, REQ_TIME };

struct probe_inpa {
    ipx_inpa_t *in;
    probe_inpa_host_t host;

    uint8_t req;          /* the parked request */
    uint8_t answered;     /* the host's reply to it is in; the repeated call consumes it */

    char     ecu[64], job[64], para[512], results[256];
    int      job_err;
    char     job_error[128];
    uint8_t *blob; size_t blob_len;       /* the last job's result sets (probe/results.h) */
    int      n_sets;                      /* data sets (the blob's sets minus the system set) */

    ipx_dialog_t dlg;     /* the request; the answer fields hold the reply */
    int      dlg_ok;
    uint32_t ms;
};

static void cpy(char *dst, size_t n, const char *s) {
    size_t l = s ? strlen(s) : 0;
    if (l >= n) l = n - 1;
    if (l) memcpy(dst, s, l);
    dst[l] = '\0';
}

/* ── the async ops the IPO VM sees (initialised data, no function addresses taken in code) ── */

#define P(in) ((probe_inpa_t *)ipx_inpa_user(in))

static int can_park(ipx_inpa_t *in) { return ipx_vm_can_park(ipx_inpa_vm(in)); }

static int o_job(ipx_inpa_t *in, const char *ecu, const char *job, const char *para, const char *results) {
    probe_inpa_t *p = P(in);
    if (p->answered == REQ_JOB) { p->answered = REQ_NONE; p->req = REQ_NONE; return p->job_err; }
    if (!can_park(in)) { cpy(p->job_error, sizeof p->job_error, "job outside a menu item or state machine"); return -1; }
    cpy(p->ecu, sizeof p->ecu, ecu), cpy(p->job, sizeof p->job, job);
    cpy(p->para, sizeof p->para, para), cpy(p->results, sizeof p->results, results);
    p->req = REQ_JOB;
    return IPX_PENDING;
}
static const char *o_job_error(ipx_inpa_t *in) { return P(in)->job_error; }
static int o_sets(ipx_inpa_t *in) { return P(in)->n_sets; }

static uint16_t rd16(const uint8_t *b) { return (uint16_t)(b[0] | b[1] << 8); }
static uint32_t rd32(const uint8_t *b) { return (uint32_t)b[0] | (uint32_t)b[1] << 8 | (uint32_t)b[2] << 16 | (uint32_t)b[3] << 24; }
static double rdf64(const uint8_t *b) {
    uint64_t u = 0; double d; int i;
    for (i = 7; i >= 0; i--) u = u << 8 | b[i];
    memcpy(&d, &u, 8);
    return d;
}

/* Walks the blob to entry `name` of set `set`. The blob came from our own exporter; bounds are still checked. */
static int o_result(ipx_inpa_t *in, const char *name, int set, ipx_result_t *r) {
    probe_inpa_t *p = P(in);
    const uint8_t *b = p->blob, *end = p->blob + p->blob_len;
    size_t nl = strlen(name);
    if (!b || p->blob_len < 2) return 0;
    unsigned nsets = rd16(b);
    b += 2;
    if (set < 0 || (unsigned)set >= nsets) return 0;
    for (unsigned s = 0; s < nsets; s++) {
        if (b + 2 > end) return 0;
        unsigned ne = rd16(b);
        b += 2;
        for (unsigned i = 0; i < ne; i++) {
            if (b + 2 > end) return 0;
            uint8_t kind = b[0], l = b[1];
            const uint8_t *nm = b + 2, *val = nm + l;
            size_t vlen;
            if (val > end) return 0;
            if (kind == PROBE_RESULT_INT || kind == PROBE_RESULT_REAL) vlen = 8;
            else {
                if (val + 4 > end) return 0;
                vlen = 4 + rd32(val);
            }
            if (val + vlen > end) return 0;
            if ((unsigned)set == s && l == nl && !memcmp(nm, name, nl)) {
                memset(r, 0, sizeof *r);
                if (kind == PROBE_RESULT_INT) r->kind = IPX_R_INT, r->n = rdf64(val);
                else if (kind == PROBE_RESULT_REAL) r->kind = IPX_R_REAL, r->n = rdf64(val);
                else r->kind = kind == PROBE_RESULT_TEXT ? IPX_R_TEXT : IPX_R_BINARY,
                     r->bytes = (const char *)val + 4, r->len = vlen - 4;
                return 1;
            }
            b = val + vlen;
        }
    }
    return 0;
}

static uint8_t *o_read_file(ipx_inpa_t *in, const char *path, size_t *len) {
    probe_inpa_t *p = P(in);
    return p->host.read_file ? p->host.read_file(p->host.ctx, path, len) : NULL;
}
static int o_exists(ipx_inpa_t *in, const char *path) {
    probe_inpa_t *p = P(in);
    if (p->host.exists) return p->host.exists(p->host.ctx, path);
    size_t n; uint8_t *d = o_read_file(in, path, &n);
    free(d);
    return d != NULL;
}
static int o_dialog(ipx_inpa_t *in, ipx_dialog_t *d) {
    probe_inpa_t *p = P(in);
    if (p->answered == REQ_DIALOG) {
        p->answered = REQ_NONE, p->req = REQ_NONE;
        memcpy(d->s1, p->dlg.s1, sizeof d->s1), memcpy(d->s2, p->dlg.s2, sizeof d->s2);
        d->n1 = p->dlg.n1, d->n2 = p->dlg.n2, d->b = p->dlg.b;
        return p->dlg_ok;
    }
    if (!can_park(in)) return 0;               /* cancelled: nobody to ask */
    p->dlg = *d;
    p->req = REQ_DIALOG;
    return IPX_PENDING;
}
static void o_changed(ipx_inpa_t *in) { probe_inpa_t *p = P(in); if (p->host.changed) p->host.changed(p->host.ctx); }
static uint32_t o_now(ipx_inpa_t *in) { probe_inpa_t *p = P(in); return p->host.now_ms ? p->host.now_ms(p->host.ctx) : 0; }
static void o_clock(ipx_inpa_t *in, int tm[6]) { probe_inpa_t *p = P(in); if (p->host.clock) p->host.clock(p->host.ctx, tm); }
static void o_log(ipx_inpa_t *in, const char *m) { probe_inpa_t *p = P(in); if (p->host.log) p->host.log(p->host.ctx, m); }
static int o_wait(ipx_inpa_t *in, uint32_t ms) {
    probe_inpa_t *p = P(in);
    if (p->answered == REQ_TIME) { p->answered = REQ_NONE, p->req = REQ_NONE; return 0; }
    if (!can_park(in)) return 0;               /* a screen function: no time passes */
    p->ms = ms, p->req = REQ_TIME;
    return IPX_PENDING;
}

static const ipx_inpa_ops_t OPS = {
    .job = o_job, .job_error = o_job_error, .sets = o_sets, .result = o_result,
    .read_file = o_read_file, .exists = o_exists, .dialog = o_dialog, .changed = o_changed,
    .now_ms = o_now, .clock = o_clock, .log = o_log, .wait_ms = o_wait,
};

/* ── handle ── */

probe_inpa_t *probe_inpa_new(const probe_inpa_host_t *host, const ipx_inpa_config_t *cfg) {
    probe_inpa_t *p = (probe_inpa_t *)calloc(1, sizeof *p);
    if (!p) return NULL;
    if (host) p->host = *host;
    p->in = ipx_inpa_new(&OPS, cfg, p);
    if (!p->in) { free(p); return NULL; }
    return p;
}
void probe_inpa_free(probe_inpa_t *p) {
    if (!p) return;
    ipx_inpa_free(p->in);
    free(p->blob);
    free(p);
}
ipx_inpa_t *probe_inpa_core(probe_inpa_t *p) { return p->in; }

static probe_status_t status(probe_inpa_t *p) {
    if (!ipx_inpa_parked(p->in)) return PROBE_DONE;
    switch (p->req) {
    case REQ_JOB: return PROBE_WAIT_JOB;
    case REQ_DIALOG: return PROBE_WAIT_UI;
    case REQ_TIME: return PROBE_WAIT_TIME;
    default: return PROBE_ERROR;
    }
}

probe_status_t probe_inpa_start(probe_inpa_t *p, const uint8_t *ipo, size_t len) {
    p->req = p->answered = REQ_NONE;
    if (ipx_inpa_start(p->in, ipo, len)) return PROBE_ERROR;
    return status(p);
}
probe_status_t probe_inpa_start_file(probe_inpa_t *p, const ipx_file_t *f) {
    p->req = p->answered = REQ_NONE;
    if (ipx_inpa_start_file(p->in, f)) return PROBE_ERROR;
    return status(p);
}
probe_status_t probe_inpa_tick(probe_inpa_t *p) {
    ipx_inpa_tick(p->in);
    return status(p);
}
int probe_inpa_running(const probe_inpa_t *p) {
    const ipx_vm_t *vm = p->in ? ipx_inpa_vm(p->in) : NULL;
    return vm && ipx_vm_running(vm);
}

const char *probe_inpa_job_ecu(const probe_inpa_t *p) { return p->ecu; }
const char *probe_inpa_job_name(const probe_inpa_t *p) { return p->job; }
const char *probe_inpa_job_params(const probe_inpa_t *p) { return p->para; }
const char *probe_inpa_job_results(const probe_inpa_t *p) { return p->results; }

void probe_inpa_reply_job(probe_inpa_t *p, int err, const char *text, const uint8_t *results, size_t len) {
    if (p->req != REQ_JOB) return;
    p->job_err = err ? -1 : 0;
    cpy(p->job_error, sizeof p->job_error, err ? text : "");
    free(p->blob);
    p->blob = NULL, p->blob_len = 0, p->n_sets = 0;
    if (!err && results && len >= 2) {
        p->blob = (uint8_t *)malloc(len);
        if (p->blob) {
            memcpy(p->blob, results, len);
            p->blob_len = len;
            p->n_sets = rd16(results) > 0 ? rd16(results) - 1 : 0;
        }
    }
    p->answered = REQ_JOB;
}

const ipx_dialog_t *probe_inpa_dialog(const probe_inpa_t *p) { return &p->dlg; }
void probe_inpa_reply_dialog(probe_inpa_t *p, int ok, const ipx_dialog_t *a) {
    if (p->req != REQ_DIALOG) return;
    p->dlg_ok = ok;
    if (a) {
        memcpy(p->dlg.s1, a->s1, sizeof p->dlg.s1), memcpy(p->dlg.s2, a->s2, sizeof p->dlg.s2);
        p->dlg.n1 = a->n1, p->dlg.n2 = a->n2, p->dlg.b = a->b;
    }
    p->answered = REQ_DIALOG;
}

uint32_t probe_inpa_req_ms(const probe_inpa_t *p) { return p->ms; }
void probe_inpa_reply_time(probe_inpa_t *p) { if (p->req == REQ_TIME) p->answered = REQ_TIME; }
