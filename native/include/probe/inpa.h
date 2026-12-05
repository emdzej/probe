#ifndef PROBE_INPA_H
#define PROBE_INPA_H

/*
 * PROBE host ABI for the IPO VM (docs/native-abi.md section 5).
 *
 * The IPO VM never blocks: an EDIABAS job, a dialog or a delay parks it and probe_inpa_tick()
 * returns the matching PROBE_WAIT_* status. The host does the work and answers, then ticks again:
 *   PROBE_WAIT_JOB  probe_inpa_job_*()   run ecu/job/params on the ONE shared EDIABAS lane
 *                   (probe_ediabas_*: load the SGBD, exec, service its own WAIT_* requests), then
 *                   probe_inpa_reply_job(err, error text, results blob from probe_ediabas_export_results)
 *   PROBE_WAIT_UI   probe_inpa_dialog()  ask the user, then probe_inpa_reply_dialog()
 *   PROBE_WAIT_TIME probe_inpa_req_ms()  sleep, then probe_inpa_reply_time()
 * Files (IPO, INI, data) are served synchronously by host.read_file / host.exists; on the web the
 * host prefetches them into a virtual file system first.
 */

#include <stddef.h>
#include <stdint.h>
#include "probe/status.h"
#include "inpax/inpa.h"

typedef struct probe_inpa probe_inpa_t;

typedef struct {
    void *ctx;
    uint8_t *(*read_file)(void *ctx, const char *path, size_t *len); /* malloc'd; NULL if none */
    int      (*exists)(void *ctx, const char *path);
    uint32_t (*now_ms)(void *ctx);
    void     (*clock)(void *ctx, int tm[6]);
    void     (*log)(void *ctx, const char *msg);
    void     (*changed)(void *ctx);                                  /* the screen state changed */
} probe_inpa_host_t;

probe_inpa_t *probe_inpa_new(const probe_inpa_host_t *host, const ipx_inpa_config_t *cfg);
void          probe_inpa_free(probe_inpa_t *);
ipx_inpa_t   *probe_inpa_core(probe_inpa_t *);       /* the UI state (ipx_inpa_ui), keys, error text */

/* Load and start a script. PROBE_DONE, PROBE_ERROR, or a WAIT status if its startup parked. */
probe_status_t probe_inpa_start(probe_inpa_t *, const uint8_t *ipo, size_t len);
probe_status_t probe_inpa_start_file(probe_inpa_t *, const ipx_file_t *); /* tests */
/* One round (~16 ms apart). PROBE_DONE: nothing is waiting (the script may have stopped: see running). */
probe_status_t probe_inpa_tick(probe_inpa_t *);
int            probe_inpa_running(const probe_inpa_t *);

/* PROBE_WAIT_JOB */
const char *probe_inpa_job_ecu(const probe_inpa_t *);
const char *probe_inpa_job_name(const probe_inpa_t *);
const char *probe_inpa_job_params(const probe_inpa_t *);
const char *probe_inpa_job_results(const probe_inpa_t *);   /* the result filter the script asked for */
/* err 0: ok; results = probe/results.h blob (copied). err != 0: text is the error shown to the script. */
void probe_inpa_reply_job(probe_inpa_t *, int err, const char *text, const uint8_t *results, size_t len);

/* PROBE_WAIT_UI: the request is the ipx_dialog_t the VM built; the reply fills its answer fields. */
const ipx_dialog_t *probe_inpa_dialog(const probe_inpa_t *);
void probe_inpa_reply_dialog(probe_inpa_t *, int ok, const ipx_dialog_t *answer);

/* PROBE_WAIT_TIME */
uint32_t probe_inpa_req_ms(const probe_inpa_t *);
void     probe_inpa_reply_time(probe_inpa_t *);

#endif
