/**
 * Bridge from `.ncsxpatch.yaml`'s `custom_psws:` blocks to the
 * `customPsws` option `@emdzej/probe-ncs-function-list`'s `buildFunctionList`
 * accepts.
 *
 * Patches are module-scoped, the function-list builder runs once per
 * module. Callers ask for "the custom PSWs for module X" — the
 * function returns the entries flattened across every modules-block
 * with `module: X` (a single patch usually has one but the schema
 * permits multiple).
 *
 * Hex parsing is forgiving: `"5A 3C"`, `"5a3c"`, `"5A:3C"` all yield
 * `Uint8Array([0x5a, 0x3c])`. The schema's regex already constrained
 * the input to `[0-9A-Fa-f\s]+`; the parser here strips whitespace +
 * pairs the hex digits.
 */

import type {
  CustomBlockOverlayEntry,
  CustomFswOverlayEntry,
  CustomPswOverlayEntry,
} from '@emdzej/probe-ncs-function-list';
import type { CustomBlock, CustomFsw, CustomPsw, PatchFile } from './schema.js';

/**
 * Extract every module's `custom_psws` block, indexed by module short
 * name. Returns an empty `Map` if no module declares any.
 *
 * Use the result by indexing with the loaded module's short name and
 * passing the array to `buildFunctionList({ customPsws: … })`.
 */
export function extractCustomPsws(patch: PatchFile): Map<string, CustomPswOverlayEntry[]> {
  const out = new Map<string, CustomPswOverlayEntry[]>();
  for (const mod of patch.modules) {
    if (!mod.custom_psws || mod.custom_psws.length === 0) continue;
    const entries = mod.custom_psws.map(toOverlayEntry);
    const existing = out.get(mod.module);
    if (existing) {
      existing.push(...entries);
    } else {
      out.set(mod.module, entries);
    }
  }
  return out;
}

/** Everything a module block adds to the FunctionList, in builder-option shape. */
export interface CustomOverlay {
  customBlocks: CustomBlockOverlayEntry[];
  customFsws: CustomFswOverlayEntry[];
  customPsws: CustomPswOverlayEntry[];
}

/**
 * Extract every module's custom blocks, FSWs and PSWs, keyed by module short
 * name (blocks with the same `module:` are concatenated). Pass the entry for
 * the loaded module straight into `buildFunctionList`'s options.
 */
export function extractCustomOverlay(patch: PatchFile): Map<string, CustomOverlay> {
  const out = new Map<string, CustomOverlay>();
  for (const mod of patch.modules) {
    const blocks = mod.custom_blocks ?? [];
    const fsws = mod.custom_fsws ?? [];
    const psws = mod.custom_psws ?? [];
    if (blocks.length + fsws.length + psws.length === 0) continue;
    let o = out.get(mod.module);
    if (!o) {
      o = { customBlocks: [], customFsws: [], customPsws: [] };
      out.set(mod.module, o);
    }
    o.customBlocks.push(...blocks.map(toBlockEntry));
    o.customFsws.push(...fsws.map(toFswEntry));
    o.customPsws.push(...psws.map(toOverlayEntry));
  }
  return out;
}

/** Total number of custom definitions in an overlay (for UI messages). */
export function overlaySize(o: CustomOverlay | undefined): number {
  return o ? o.customBlocks.length + o.customFsws.length + o.customPsws.length : 0;
}

export function toBlockEntry(b: CustomBlock): CustomBlockOverlayEntry {
  return { address: b.address, length: b.length, description: b.description };
}

/** Convert a schema `CustomFsw` (hex strings) to the builder's binary shape. */
export function toFswEntry(f: CustomFsw): CustomFswOverlayEntry {
  const parameters = f.psws.map((p) => ({
    keyword: p.keyword,
    data: parseHexBytes(p.data),
    ...(p.description ? { description: p.description } : {}),
  }));
  const length = f.length ?? parameters[0]!.data.length;
  return {
    keyword: f.keyword,
    address: f.address,
    length,
    ...(f.mask ? { mask: parseHexBytes(f.mask) } : {}),
    parameters,
    ...(f.description ? { description: f.description } : {}),
  };
}

const toHex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

/** Builder shape → schema shape, for writing a patch from a built FunctionList. */
export function fromBlockEntry(b: CustomBlockOverlayEntry): CustomBlock {
  return { address: b.address, length: b.length, description: b.description };
}

/** Builder shape → schema shape. Omits `length`/`mask` when they're the defaults. */
export function fromFswEntry(f: CustomFswOverlayEntry): CustomFsw {
  const fullMask = !f.mask || f.mask.every((m) => m === 0xff);
  const firstLen = f.parameters[0]?.data.length;
  return {
    keyword: f.keyword,
    address: f.address,
    ...(firstLen === f.length ? {} : { length: f.length }),
    ...(fullMask ? {} : { mask: toHex(f.mask!) }),
    ...(f.description ? { description: f.description } : {}),
    psws: f.parameters.map((p) => ({
      keyword: p.keyword,
      data: toHex(p.data),
      ...(p.description ? { description: p.description } : {}),
    })),
  };
}

/**
 * Convert a single `CustomPsw` (the schema shape, with hex `data`
 * string) to the binary `CustomPswOverlayEntry` shape the function-
 * list builder expects.
 */
export function toOverlayEntry(psw: CustomPsw): CustomPswOverlayEntry {
  return {
    fswKeyword: psw.fsw,
    pswKeyword: psw.keyword,
    data: parseHexBytes(psw.data),
  };
}

/** Permissive hex-string → byte array. Whitespace and `:` separators dropped. */
export function parseHexBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[\s:]+/g, '');
  if (clean.length % 2 !== 0) {
    throw new Error(`hex string has an odd digit count: "${hex}"`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = clean.slice(i * 2, i * 2 + 2);
    const parsed = Number.parseInt(byte, 16);
    if (!Number.isFinite(parsed)) {
      throw new Error(`bad hex byte "${byte}" in "${hex}"`);
    }
    out[i] = parsed;
  }
  return out;
}
