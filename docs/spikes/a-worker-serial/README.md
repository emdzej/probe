# Spike A: Web Serial and File System Access inside a Worker

**Question.** PROBE wants the VMs (and the one EDIABAS lane) in a Worker so the UI never stalls and one
`ConnectionBroker` owns the cable. That only works if a Worker can use Web Serial and read files through
File System Access handles. `docs/merge-analysis.md` lists this as the risk to retire first.

**Run.**

```sh
cd docs/spikes/a-worker-serial
python3 -m http.server 8080      # localhost is a secure context
# open http://localhost:8080 in Chrome or Edge
```

Press 1, then 2 (pick a port), 3, 4 (a USB-serial adapter with TX tied to RX echoes), then 5 (pick any folder).

**What each result means.**

| Check | Pass means |
|---|---|
| 1: `navigator.serial` in a dedicated worker | the VMs and the lane can live in a Worker |
| 1: in a SharedWorker | one connection could be shared across tabs (expected: no) |
| 3: `getPorts()` + `open()` in the worker | the page grants once, the worker owns the port |
| 4: echo | the data path works end to end from the worker |
| 5: handle read in the worker | the INPA/SGBD file trees can be read off-thread |

**Record the outcome here** (browser, version, OS) before building `ConnectionBroker`:

| Date | Browser | dedicated | shared | open | echo | FSA handle |
|---|---|---|---|---|---|---|
| 2026-12-05 | Chrome 158 (macOS), headless | `serial` present | `serial` absent | not run (needs port) | not run (needs cable) | not run (needs picker) |

Capability check only (headless, no hardware): `navigator.serial` exists in a dedicated Worker, not in a SharedWorker;
`showDirectoryPicker` is absent in Workers (handles must come from the page, as designed); `WebAssembly` is available,
`SharedArrayBuffer` is not (no cross-origin isolation, not needed: the VMs are suspendable). Consequence: a broker per tab in
a dedicated Worker is viable on the API level; cross-tab sharing is not (use the page that owns the cable). Checks 3 to 5
(open, echo, FSA read) still need a real run with a cable.
