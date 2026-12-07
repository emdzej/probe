# @emdzej/probe-data-bundle

Merge BMW installs (EDIABAS, INPA, NCS Expert, WinKFP) and SP-Daten sets into one minimal data folder for PROBE:
what PROBE reads, once.

- `planBundle(sources)`: route every file, sort IPOs by their header (v1 to NCSEXPER/SGDAT, v2–5 to
  EC-APPS/INPA/SGDAT), keep the newest `Translations.csv`, fold duplicates (size, then SHA-256), and list what's left
  out and why, with conflicts and a default choice. Nothing is written.
- `writeBundle(plan, sources, out)`: write it to a new folder, with `csfs-manifest.json` so it can be served over
  HTTP as it is.
- `inPlaceChanges` / `cleanupInPlace`: the same result on the base folder itself (writes first, then deletes).

SP-Daten sets stay one folder per car; a set's `ecu/` merges into `EDIABAS/Ecu` and its `daten/` into
`NCSEXPER/DATEN/<chassis>`. Sources are csfs directories (folders, zips, OPFS), so the `probe data bundle` command
and the web app's Data bundle builder share this.

---

Designed and built in Poland by [Michał Jaskólski](https://emdzej.pl)
