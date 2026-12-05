/** Synthetic IPO files (no BMW data): a v5 IPO with globals, constants and functions, built from instruction tuples. */
export type Insn = [op: number, a1: number, a2: number];
export const Op = { LOAD: 1, PUSHREF: 2, RET: 14, FRAME: 15, CALL: 12, PUSHIMM: 17 } as const;
export const Scope = { GLOBAL: 0, CONST: 1 } as const;
export const Type = { BOOL: 1, INT: 3, REAL: 5, STRING: 6 } as const;
export const Sys = { settitle: 0x03, delay: 0x1b, inputnum: 0x40, messagebox: 0x52, INPAapiJob: 0x62, INPAapiResultText: 0x63 } as const;

export interface IpoSpec {
  globals?: number[];
  constants?: string[];
  functions: { id: number; name: string; code: Insn[] }[];
}

export function buildIpo(spec: IpoSpec): Uint8Array {
  const out: number[] = [];
  const str = (s: string) => out.push(...[...s].map((c) => c.charCodeAt(0)), 0x0a);
  const u8 = (n: number) => out.push(n & 255);
  const u16 = (n: number) => out.push(n & 255, (n >> 8) & 255);
  const u32 = (n: number) => out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
  const header = (type: number, name: string, id: number, size: number) => {
    u8(type), str(name), u16(id), u16(0), str(""), str(""), u8(0), u16(size);
  };
  u8(5), u8(0), str("TEST-Infotext");
  if (spec.globals?.length) {
    header(0x11, "globals", 0, spec.globals.length);
    spec.globals.forEach(u8);
  }
  if (spec.constants?.length) {
    header(0x12, "constants", 0, spec.constants.length);
    for (const c of spec.constants) u8(Type.STRING), str(c);
  }
  for (const f of spec.functions) {
    header(0x05, f.name, f.id, f.code.length);
    for (const [op, a1, a2] of f.code) u32((op | (a1 << 8) | (a2 << 16)) >>> 0);
  }
  return Uint8Array.from(out);
}
