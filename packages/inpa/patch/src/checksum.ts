/**
 * SHA-256 checksum of arbitrary IPO bytes — used to verify a patch
 * was generated against the same IPO it's being applied to.
 *
 * The hash is the package's own synchronous SHA-256 (./sha256.ts), so this works in the browser as well as in
 * Node; the patch code thinks in terms of `Checksum` documents rather than hash-API minutiae.
 */

import { sha256Hex } from './sha256.js';
import type { Checksum } from './types.js';

export { sha256Hex };

export function computeChecksum(bytes: Uint8Array): Checksum {
  return { algorithm: 'sha256', value: sha256Hex(bytes) };
}

export function checksumEquals(a: Checksum, b: Checksum): boolean {
  return a.algorithm === b.algorithm && a.value === b.value;
}
