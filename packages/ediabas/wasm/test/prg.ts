/** Synthetic legacy-format SGBD (no BMW data): a PRG with the given jobs, each a raw BEST/2 code block. */
export interface SyntheticJob {
  name: string;
  code: number[];
}

export function buildPrg(jobs: SyntheticJob[], opts: { grp?: boolean } = {}): Uint8Array {
  const enc = new TextEncoder();
  const strings: number[] = [];
  const nameOff: number[] = [];
  for (const j of jobs) {
    nameOff.push(strings.length);
    strings.push(...enc.encode(j.name), 0);
  }
  const code: number[] = [];
  const codeOff: number[] = [];
  for (const j of jobs) {
    codeOff.push(code.length);
    code.push(...j.code);
  }
  const headerLen = 32;
  const stringOff = headerLen;
  const jobOff = stringOff + strings.length;
  const codeStart = jobOff + jobs.length * 12;
  const out = new Uint8Array(codeStart + code.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x00475250, true); // "PRG\0"
  v.setUint32(4, opts.grp ? 0 : 1, true);
  v.setUint32(8, stringOff, true);
  v.setUint32(12, strings.length, true);
  v.setUint32(16, jobOff, true);
  v.setUint32(20, jobs.length, true);
  v.setUint32(24, codeStart, true);
  v.setUint32(28, code.length, true);
  out.set(strings, stringOff);
  jobs.forEach((_, i) => {
    v.setUint32(jobOff + i * 12, nameOff[i], true);
    v.setUint32(jobOff + i * 12 + 4, codeOff[i], true);
  });
  out.set(code, codeStart);
  return out;
}

// Opcodes used by the fixtures (the encoding matches native/ediabas/test/test_probe.c).
const EOJ = [0x1d, 0x00];
export const xsend = (req: number[]) => [0x2a, 0x18, 0x1c, req.length & 0xff, req.length >> 8, ...req]; // xsend S0, "<req>"
export const ergb = (name: string, v: number) => [0x34, 0x85, name.length, 0, ...[...name].map((c) => c.charCodeAt(0)), v];
export const ergs = (name: string, v: string) => [
  0x39, 0x88, name.length, 0, ...[...name].map((c) => c.charCodeAt(0)), v.length, 0, ...[...v].map((c) => c.charCodeAt(0)),
];
export const eoj = () => EOJ;
export const xconnect = () => [0x26, 0x00];
