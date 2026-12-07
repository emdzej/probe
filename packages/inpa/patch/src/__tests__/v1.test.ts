/**
 * v1 IPOs (NCS Expert's, NCSEXPER/SGDAT) number constant types their own way (STRING 0x04, LONG 0x05, REAL 0x03,
 * INT 0x02): the walker translates them, and the encoder writes the v1 byte back so the file stays v1. On a script
 * compiled here for the NCS target: no BMW file needed.
 */

import { describe, it, expect } from 'vitest';
import { ValueType } from '@emdzej/probe-inpa-core';
import { compileSource } from '@emdzej/probe-inpa-compiler-core';
import { parseIpo } from '@emdzej/probe-inpa-parser';
import { walkIpo } from '../walker.js';
import { applyPatches } from '../apply.js';
import { patchFromEdits } from '../from-edits.js';

/** Minimal CABI.H stand-in (the calls below). */
const CABI_H = `
extern CDHSetReturnVal( in: int Wert );
extern CDHGetCabdPar( in: string Bezeichner, out: string Wert, out: int RetVal );
`;

const SRC = `#include "cabi.h"

cabimain()
{
  string Wert;
  int Status = 0;
  long Zahl = 123456;
  real Faktor = 1.5;
  CDHGetCabdPar("JOBNAME", Wert, Status);
  CDHSetReturnVal(Status);
}

cabiexit()
{
}
`;

function compileV1(): Uint8Array {
  const r = compileSource(SRC, {
    filePath: '/work/A_TEST.ips',
    includePaths: ['/ncs/SGDAT'],
    target: 'ncs',
    fileReader: (p: string) => (p.toUpperCase() === '/NCS/SGDAT/CABI.H' ? CABI_H : undefined),
    listDir: (dir: string) => (dir.toUpperCase() === '/NCS/SGDAT' ? ['CABI.H'] : []),
  });
  if (!r.bytes) throw new Error(r.diagnostics.map((d) => d.message).join('\n'));
  return r.bytes;
}

describe('v1 IPOs', () => {
  const bytes = compileV1();

  it('walks a v1 file: version 1, canonical types, raw bytes kept', () => {
    expect(bytes[0]).toBe(1);
    const w = walkIpo(bytes);
    expect(w.version).toBe(1);
    const job = w.constants.find((c) => c.value === 'JOBNAME');
    expect(job?.type).toBe(ValueType.String);
    expect(job?.rawType).toBe(0x04);
    // Every constant agrees with the parser, which has its own v1 table.
    const parsed = parseIpo(bytes);
    expect(w.constants.map((c) => c.value)).toEqual(parsed.constants.values.map((c) => c.value));
  });

  it('a patched v1 file keeps v1 type bytes and reads back with the new value', () => {
    const w = walkIpo(bytes);
    const job = w.constants.find((c) => c.value === 'JOBNAME')!;
    const doc = patchFromEdits(w, new Map([[job.index, 'JOBNAME2']]), {
      name: 'A_TEST.IPO',
      location: 'ncs',
      targetEncoding: 'cp1252',
    });
    const out = applyPatches(w, { patches: [doc] }).bytes;

    const again = walkIpo(out);
    expect(again.version).toBe(1);
    expect(again.constants.map((c) => c.rawType ?? c.type)).toEqual(w.constants.map((c) => c.rawType ?? c.type));
    expect(parseIpo(out).constants.values.map((c) => c.value)).toEqual(
      parseIpo(bytes).constants.values.map((c) => (c.value === 'JOBNAME' ? 'JOBNAME2' : c.value)),
    );
  });

  it('unchanged, re-encoding a v1 file reproduces it byte for byte', () => {
    const w = walkIpo(bytes);
    const doc = patchFromEdits(w, new Map(), { name: 'A_TEST.IPO', location: 'ncs', targetEncoding: 'cp1252' });
    expect(applyPatches(w, { patches: [doc] }).bytes).toEqual(bytes);
  });
});
