# @emdzej/probe-ncs-patches

YAML patch format + reader/writer for shareable NCS coding changes
(`.ncsxpatch.yaml`).

A patch is the rich-format cousin of `FSW_PSW.MAN`: same FSW/PSW
edits, wrapped in metadata (title, description, author, keywords,
chassis, optional CI pin, optional `require_current` assertions)
and capable of carrying multiple module blocks in a single file.

A patch can also carry **custom definitions**: PSWs, FSWs and whole coding
blocks the factory CABD doesn't have. They're registered into the module's
FunctionList when the patch is applied, so they read, write and show up like
factory ones. See [Custom definitions](#custom-definitions).

## Usage

```ts
import {
  buildPatchFromCurrent,  // (in apps/web only — pulls in FunctionList)
  parsePatch,
  serializePatch,
  resolveModulePatch,
  modulesForCurrent,
  type PatchFile,
} from '@emdzej/probe-ncs-patches';

// Read a patch file
const patch: PatchFile = parsePatch(readFileSync('feature.ncsxpatch.yaml', 'utf-8'));

// Resolve against a loaded FunctionList
const { resolved, warnings } = resolveModulePatch(patch.modules[0], functionList);
// `resolved.targets` is a Record<fsw_id, psw_id> ready to merge into the
// FunctionTree's staged-edits state.

// Round-trip
writeFileSync('out.ncsxpatch.yaml', serializePatch(patch));
```

## Custom definitions

Three optional lists per module block, merged in this order:

| Field | Adds | Rules |
|---|---|---|
| `custom_blocks` | a coding block (`CODIERDATENBLOCK`): `address`, `length`, `description` | Must not overlap a factory block. Byte-organised SGs only. |
| `custom_fsws` | an FSW: `keyword`, `address`, optional `length` (default: the first PSW's data length), optional `mask` (default: all `FF`), `description`, and `psws` (`keyword`, `data`, `description`) | Must sit inside a coding block, factory or custom; its masked bits must not overlap another FSW; every PSW's `data` must match the length. Byte-organised SGs only. |
| `custom_psws` | a PSW under an existing FSW, factory or custom: `fsw`, `keyword`, `data` | `data` must match the FSW's length; the keyword must be new. |

Addresses are netto byte addresses: a YAML integer (`0x120`) or a `"0x120"`
string. `data` and `mask` are hex strings and must be quoted (`"00"`, `"4E 01"`),
since YAML reads an unquoted `00` as a number. Custom FSWs and PSWs get synthetic
ids from `0xF000`; the builder refuses a CABD whose factory ids reach that range.

```yaml
modules:
  - module: TV1
    custom_blocks:
      - { address: 0x120, length: 15, description: NavX options }
    custom_fsws:
      - keyword: NAVX_CAMERA
        address: 0x122
        description: Reversing camera
        psws:
          - { keyword: stock, data: "00" }
          - { keyword: off, data: "01", description: Never switch to the camera }
    edits:
      NAVX_CAMERA: off
```

The custom blocks and FSWs stay with the FunctionList (`list.customBlocks`,
`list.customFsws`), so **Save as patch** writes them back out and adding a
session PSW keeps them. NCS Expert only knows the factory keywords: a `.MAN`
made from such a patch names FSWs it can't resolve, and `probe ncs patch to-man`
warns about it.

## Exports

| Export | Purpose |
|---|---|
| `parsePatch(text)` | YAML → `PatchFile` with zod validation. Throws `PatchSchemaError` on invalid input. |
| `serializePatch(patch)` | `PatchFile` → YAML. Block-literal `description`, flow-style `keywords`/`coding_indexes`. |
| `resolveModulePatch(modulePatch, list, currentCi?)` | Translate keyword edits → numeric `targets`. Returns warnings for unresolved entries + soft CI mismatch. |
| `checkRequireCurrent(modulePatch, list, netto, decodeCurrentPsw)` | Evaluate `require_current` against a netto buffer. |
| `modulesForCurrent(patch, moduleName)` | Pick the patch entries that apply to a given SG (case-insensitive). |
| `targetsToEdits(list, targets)` | Inverse of `resolveModulePatch` — Record<fsw_id, psw_id> → Record<FSW_KW, PSW_KW>. |
| `mergeModulePatch(patch, next, mode)` | Splice or replace a module block in an existing patch. `merge` keeps both blocks' custom definitions (the new one wins on the same key). |
| `extractCustomOverlay(patch)` | Per module: `{ customBlocks, customFsws, customPsws }`, ready for `buildFunctionList`'s options. |
| `extractCustomPsws(patch)` | Per module: just the custom PSWs. |
| `fromBlockEntry`, `fromFswEntry` | Builder shape → schema shape, for writing a built FunctionList's custom definitions back into a patch. |

## License

[GNU AGPL-3.0](LICENSE), with the attribution terms in [NOTICE.md](NOTICE.md). A commercial licence is available for use the AGPL does not suit (closed source, hosted without publishing source): see [COMMERCIAL.md](https://github.com/emdzej/probe/blob/main/COMMERCIAL.md).
