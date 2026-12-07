# @emdzej/probe-inpa-patch

Edit an INPA script's (`.IPO`) constants and header strings, and apply community patches (`.patch.yaml`, see
[ipo-community-patches](https://github.com/emdzej/ipo-community-patches)). Patches change values only, never
bytecode.

- `walkIpo(bytes)`: the constants, menu item labels and LINE names, with their byte ranges.
- `analyseUsage(parseIpo(bytes))`: what each constant is used for: on-screen text, EDIABAS API, fixed.
- `applyPatches(walk, { patches })`: the patched bytes, after checking each patch's checksum, types and codepage.
- `initPatch`, `patchFromEdits`: write a patch (everything of a type, or just what changed).
- `patchFromYaml`, `patchToYaml`: the file format.

Isomorphic (no Node APIs): the `probe` CLI (`probe inpa edit`, `probe inpa patch`) and the web app's INPA script
patcher share it. Codepages come from `TextDecoder`, the checksum from a built-in SHA-256.

---

Designed and built in Poland by [Michał Jaskólski](https://emdzej.pl)
