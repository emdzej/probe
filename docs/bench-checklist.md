# Bench checklist (owner, needs a cable and Chrome)

The migration is code-complete; these checks need hardware and cannot run in CI. Record results here (date, browser, cable).

## Spike A (`docs/spikes/a-worker-serial`)
- [ ] 3: `getPorts()` + `open()` from the Worker
- [ ] 4: echo from the Worker (TX tied to RX)
- [ ] 5: read a file through a folder handle in the Worker
Capability check (headless Chrome 158) is already recorded in the spike README.

## Shared cable (`apps/web`, header "Connect cable")
- [ ] INPA: connect, run a script, disconnect
- [ ] NCS: connect, read identity, disconnect
- [ ] NFS: connect, SGBD job, disconnect
- [ ] Bimmerz Connect relay: prompt appears, connects
- [ ] Connect in one module, switch module: the others show connected and use the same cable

## Bootmode (MS42 bench)
- [ ] `connectBootmode()` takes the raw lease: an open diagnostic session is dropped first, the port opens, probe/read works
- [ ] Release returns the lane; reconnecting diagnostics works afterwards
- [ ] No regression against the pre-merge nfsx bootmode result
