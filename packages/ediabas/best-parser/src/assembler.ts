/**
 * BEST/2 assembler: the inverse of `disassemble()`. It exists to build synthetic SGBD code for tests (the C VM vs
 * TS interpreter differential suite), so it accepts exactly the operand syntax the disassembler prints, plus labels.
 *
 *   ; comment
 *   start:                      label (jump targets; `__0000001A` absolute offsets also work)
 *   move     S0,"text"          string immediate (NUL-terminated, as BEST/2 compilers emit them)
 *   move     S1,{$01.B,$02.B}   raw byte string (no NUL)
 *   move     B0,#$7F.B          immediates: .B / .I / .L suffix, hex `$` or decimal, `#'c'` for a char
 *   move     B1,S0[#$1]         indexed: R[#imm]  R[Rx]  R[Rx,#inc]  R[#imm]#len  R[#imm]Rl  R[Rx]#len  R[Rx]Rl
 *   jz       start
 *   eoj
 *
 * Register operands use the addressing mode of their class (S/F: REG_S, A/B: REG_AB, I: REG_I, L: REG_L); both VMs
 * take the register type from the register code, so this matches compiler output for every class that matters.
 * Operand counts are not checked per opcode (the opcode table carries no arity); a wrong count fails at run time.
 */
import { OPCODES, OpAddrModes, REGISTER_NAMES } from "./disassembler.js";

export class AssemblerError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`line ${line}: ${message}`);
    this.name = "AssemblerError";
  }
}

const MNEMONICS = new Map<string, { opcode: number; near: boolean }>();
for (const [opcode, def] of OPCODES) MNEMONICS.set(def.mnemonic, { opcode, near: def.arg0IsNearAddress === true });

const REGISTERS = new Map<string, number>();
for (const [code, name] of REGISTER_NAMES) REGISTERS.set(name, code);

type Operand = { mode: number; bytes: number[] } | { mode: number; label: string };

function regMode(name: string): number {
  switch (name[0]) {
    case "A":
    case "B":
      return OpAddrModes.REG_AB;
    case "I":
      return OpAddrModes.REG_I;
    case "L":
      return OpAddrModes.REG_L;
    default:
      return OpAddrModes.REG_S;
  }
}

const le16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const le32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

/** `$1F`, `$-1`, `31`, `-1` → number. */
function parseNumber(text: string, line: number): number {
  const hex = /^\$(-?)([0-9a-fA-F]+)$/.exec(text);
  if (hex) return (hex[1] ? -1 : 1) * parseInt(hex[2], 16);
  if (/^-?\d+$/.test(text)) return parseInt(text, 10);
  throw new AssemblerError(`bad number "${text}"`, line);
}

function encodeCp1252(text: string, line: number): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c > 0xff) throw new AssemblerError(`character "${ch}" is outside cp1252/latin-1`, line);
    out.push(c);
  }
  return out;
}

function unescape(text: string): string {
  return text.replace(/\\([tnr"\\])/g, (_, c: string) => ({ t: "\t", n: "\n", r: "\r" })[c] ?? c);
}

function reg(text: string, line: number): number {
  const code = REGISTERS.get(text.toUpperCase());
  if (code === undefined) throw new AssemblerError(`unknown register "${text}"`, line);
  return code;
}

/** `#$10` (no suffix: index/length immediates are 16-bit) → int16 bytes. */
function idxImm(text: string, line: number): number[] {
  if (!text.startsWith("#")) throw new AssemblerError(`expected #immediate, got "${text}"`, line);
  const v = parseNumber(text.slice(1), line);
  if (v < -0x8000 || v > 0xffff) throw new AssemblerError(`${text} does not fit in 16 bits`, line);
  return le16(v);
}

const isReg = (t: string) => REGISTERS.has(t.toUpperCase());

function parseOperand(raw: string, near: boolean, line: number): Operand {
  const t = raw.trim();
  if (t.startsWith('"')) {
    if (!t.endsWith('"') || t.length < 2) throw new AssemblerError(`unterminated string ${t}`, line);
    const bytes = [...encodeCp1252(unescape(t.slice(1, -1)), line), 0];
    return { mode: OpAddrModes.IMM_STR, bytes: [...le16(bytes.length), ...bytes] };
  }
  if (t.startsWith("{")) {
    if (!t.endsWith("}")) throw new AssemblerError(`unterminated byte list ${t}`, line);
    const inner = t.slice(1, -1).trim();
    const bytes = inner
      ? inner.split(",").map((b) => {
          const v = parseNumber(b.trim().replace(/\.B$/i, ""), line);
          if (v < -0x80 || v > 0xff) throw new AssemblerError(`byte ${b.trim()} out of range`, line);
          return v & 0xff;
        })
      : [];
    return { mode: OpAddrModes.IMM_STR, bytes: [...le16(bytes.length), ...bytes] };
  }
  if (t.startsWith("#'")) {
    const ch = unescape(t.slice(2, -1));
    if (!t.endsWith("'") || ch.length !== 1) throw new AssemblerError(`bad char immediate ${t}`, line);
    return { mode: OpAddrModes.IMM8, bytes: encodeCp1252(ch, line) };
  }
  if (t.startsWith("#")) {
    const m = /^#(.+?)\.([BIL])$/i.exec(t);
    if (!m) throw new AssemblerError(`immediate needs a .B/.I/.L size suffix: ${t}`, line);
    const v = parseNumber(m[1], line);
    const size = m[2].toUpperCase();
    const bits = size === "B" ? 8 : size === "I" ? 16 : 32;
    if (v < -(2 ** (bits - 1)) || v >= 2 ** bits) throw new AssemblerError(`${t} does not fit in ${bits} bits`, line);
    if (size === "B") return { mode: OpAddrModes.IMM8, bytes: [v & 0xff] };
    if (size === "I") return { mode: OpAddrModes.IMM16, bytes: le16(v) };
    return { mode: OpAddrModes.IMM32, bytes: le32(v) };
  }
  const idx = /^([A-Za-z][0-9A-Fa-f])\[([^\]]+)\](.*)$/.exec(t);
  if (idx) {
    const base = reg(idx[1], line);
    const inside = idx[2].split(",").map((s) => s.trim());
    const len = idx[3].trim();
    const first = inside[0];
    if (inside.length === 2) {
      if (len) throw new AssemblerError(`R[Rx,#inc] takes no length: ${t}`, line);
      return { mode: OpAddrModes.IDX_REG_IMM, bytes: [base, reg(first, line), ...idxImm(inside[1], line)] };
    }
    if (inside.length !== 1) throw new AssemblerError(`bad index ${t}`, line);
    if (isReg(first)) {
      const r = reg(first, line);
      if (!len) return { mode: OpAddrModes.IDX_REG, bytes: [base, r] };
      if (isReg(len)) return { mode: OpAddrModes.IDX_REG_LEN_REG, bytes: [base, r, reg(len, line)] };
      return { mode: OpAddrModes.IDX_REG_LEN_IMM, bytes: [base, r, ...idxImm(len, line)] };
    }
    const i = idxImm(first, line);
    if (!len) return { mode: OpAddrModes.IDX_IMM, bytes: [base, ...i] };
    if (isReg(len)) return { mode: OpAddrModes.IDX_IMM_LEN_REG, bytes: [base, ...i, reg(len, line)] };
    return { mode: OpAddrModes.IDX_IMM_LEN_IMM, bytes: [base, ...i, ...idxImm(len, line)] };
  }
  if (isReg(t)) return { mode: regMode(t.toUpperCase()), bytes: [reg(t, line)] };
  if (near && /^[A-Za-z_.][\w.]*$/.test(t)) return { mode: OpAddrModes.IMM32, label: t };
  throw new AssemblerError(`cannot parse operand "${t}"`, line);
}

/** Split on commas that are not inside "..." / {...} / [...]. */
function splitOperands(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      cur += c;
      if (c === "\\") cur += text[++i] ?? "";
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') quote = true;
    else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** Strip a `;` comment that is not inside a string or char literal. */
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || (c === "'" && line[i - 1] === "#")) quote = c;
    else if (c === ";") return line.slice(0, i);
  }
  return line;
}

interface Pending {
  line: number;
  offset: number;
  opcode: number;
  ops: Operand[];
  size: number;
}

/** Assemble BEST/2 source into job code (unencoded; set `xor` for the 0xF7-scrambled form real PRG files use). */
export function assemble(source: string, opts: { xor?: boolean } = {}): Uint8Array {
  const labels = new Map<string, number>();
  const instrs: Pending[] = [];
  let offset = 0;
  source.split(/\r?\n/).forEach((rawLine, i) => {
    const line = i + 1;
    let text = stripComment(rawLine).trim();
    // Disassembly listings start with "[0000001A]"; accept them so a listing re-assembles.
    text = text.replace(/^\[[0-9A-Fa-f]+\]\s*/, "");
    const label = /^([A-Za-z_.][\w.]*):\s*(.*)$/.exec(text);
    if (label) {
      if (labels.has(label[1])) throw new AssemblerError(`duplicate label "${label[1]}"`, line);
      labels.set(label[1], offset);
      text = label[2].trim();
    }
    if (!text) return;
    const sp = text.search(/\s/);
    const mnemonic = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
    const rest = sp < 0 ? "" : text.slice(sp + 1).trim();
    const raw = /^op_([0-9a-f]{2})$/.exec(mnemonic);
    const def = raw ? { opcode: parseInt(raw[1], 16), near: false } : MNEMONICS.get(mnemonic);
    if (!def) throw new AssemblerError(`unknown mnemonic "${mnemonic}"`, line);
    const ops = splitOperands(rest).map((o, n) => parseOperand(o, def.near && n === 0, line));
    if (ops.length > 2) throw new AssemblerError(`at most two operands, got ${ops.length}`, line);
    const size = 2 + ops.reduce((s, o) => s + ("label" in o ? 4 : o.bytes.length), 0);
    instrs.push({ line, offset, opcode: def.opcode, ops, size });
    offset += size;
  });

  const out: number[] = [];
  for (const ins of instrs) {
    const end = ins.offset + ins.size;
    const am = ((ins.ops[0]?.mode ?? 0) << 4) | (ins.ops[1]?.mode ?? 0);
    out.push(ins.opcode, am);
    for (const op of ins.ops) {
      if (!("label" in op)) {
        out.push(...op.bytes);
        continue;
      }
      const abs = /^__([0-9A-Fa-f]{8})$/.exec(op.label);
      const target = abs ? parseInt(abs[1], 16) : labels.get(op.label);
      if (target === undefined) throw new AssemblerError(`unknown label "${op.label}"`, ins.line);
      out.push(...le32(target - end)); // relative to the next instruction, as the VMs and disassembler read it
    }
  }
  const code = Uint8Array.from(out);
  if (opts.xor) for (let i = 0; i < code.length; i++) code[i] ^= 0xf7;
  return code;
}
