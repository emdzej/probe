/**
 * INPA IPO constant editing and patches: read an IPO's constants and headers (`walkIpo`), see what each constant is
 * used for (`analyseUsage`: on-screen text, EDIABAS API, fixed), apply `.patch.yaml` files (`applyPatches`), write a
 * patch from edits (`initPatch`, `patchFromEdits`), and encode values back (`encodeConstantPayload`). Isomorphic:
 * no Node APIs, so the `probe` CLI and the web app share it. Patches never touch bytecode, only constant values.
 */
export * from './walker.js';
export * from './encode.js';
export * from './format.js';
export * from './codepage.js';
export * from './checksum.js';
export * from './types.js';
export * from './value-type.js';
export * from './usage.js';
export * from './apply.js';
export * from './init.js';
export * from './from-edits.js';
export * from './serialize.js';
