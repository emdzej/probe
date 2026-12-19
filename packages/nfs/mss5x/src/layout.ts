/**
 * Memory layout of the BMW MSS52 / MSS54 / MSS54HP engine control units, as seen over DS2.
 *
 * These DMEs carry two processors, a master and a slave, each with its own program and data flash. A DS2
 * address picks the processor and the memory block in its top nibble:
 *
 *   address = ((cpu * 8 + block) << 20) | offset        cpu 0 = master, 1 = slave
 *
 * so the master's program block starts at 0x500000 and the slave's at 0xD00000; the data blocks at 0x200000 and
 * 0xA00000. This is how BMW's own program (`.0PA`) and data (`.0DA`) files address the two processors.
 *
 * Program offset 0 is processor address 0x10000: the program image starts with a 68k-style vector table whose
 * handlers point into 0x10000 and up.
 *
 * BMW's files write every block whole. The last 16 bytes of each block come as a BMW-specific Intel HEX record of
 * type 0x10 (block-end code on program blocks, the data CRC on data blocks); a reader that keeps only type 0x00
 * records loses them.
 */

export type Mss5xVariant = 'MSS52' | 'MSS54' | 'MSS54HP';
export type Mss5xCpu = 'master' | 'slave';

/** DS2 memory block numbers (top nibble of the address, before adding 8 for the slave). */
export const MSS5X_BLOCK = {
  data: 2,
  program: 5,
} as const;
export type Mss5xBlock = keyof typeof MSS5X_BLOCK;

/** Size of one program flash block. */
export const PROGRAM_BLOCK_SIZE = 0x10000;
/** Size of one data flash block. */
export const DATA_BLOCK_SIZE = 0x4000;
/** Size of the block-end record (Intel HEX type 0x10) that closes every block in BMW's files. */
export const BLOCK_END_RECORD_SIZE = 16;

export interface Mss5xVariantInfo {
  variant: Mss5xVariant;
  /** Engines and cars the variant was used in (for display). */
  usedIn: string;
  /** Number of 64 KB program blocks per processor. */
  programBlocks: number;
  /** Maximum number of 16 KB data blocks per processor (some US MSS54HP data sets use only one). */
  dataBlocks: number;
}

export const MSS5X_VARIANTS: Readonly<Record<Mss5xVariant, Mss5xVariantInfo>> = {
  MSS52: { variant: 'MSS52', usedIn: 'S62 (E39 M5, E52 Z8)', programBlocks: 3, dataBlocks: 1 },
  MSS54: { variant: 'MSS54', usedIn: 'S54 (E46 M3, E36/7 M Roadster/Coupé)', programBlocks: 3, dataBlocks: 1 },
  MSS54HP: { variant: 'MSS54HP', usedIn: 'S54 (later E46 M3, M3 CSL)', programBlocks: 4, dataBlocks: 2 },
};

export function ds2Address(cpu: Mss5xCpu, block: Mss5xBlock, offset: number): number {
  if (!Number.isInteger(offset) || offset < 0 || offset > 0xfffff) {
    throw new RangeError(`block offset must fit in 20 bits (got ${offset})`);
  }
  const nibble = MSS5X_BLOCK[block] + (cpu === 'slave' ? 8 : 0);
  return (nibble << 20) | offset;
}

/** Split a DS2 address back into processor, block and offset; null for blocks this package doesn't model. */
export function splitDs2Address(
  address: number,
): { cpu: Mss5xCpu; block: Mss5xBlock; offset: number } | null {
  const nibble = (address >>> 20) & 0xf;
  const cpu: Mss5xCpu = nibble & 8 ? 'slave' : 'master';
  const blockNo = nibble & 7;
  const block = (Object.keys(MSS5X_BLOCK) as Mss5xBlock[]).find((k) => MSS5X_BLOCK[k] === blockNo);
  if (!block) return null;
  return { cpu, block, offset: address & 0xfffff };
}

/** One contiguous range a writer may program, in DS2 addresses (inclusive end). */
export interface Mss5xWindow {
  cpu: Mss5xCpu;
  block: Mss5xBlock;
  /** Index of the 64 KB program block or 16 KB data block within the processor. */
  index: number;
  start: number;
  end: number;
}

/** Writable windows of one kind for one processor, in BMW file order within the processor. */
export function writableWindows(
  variant: Mss5xVariant,
  block: Mss5xBlock,
  cpu: Mss5xCpu,
  dataBlocks: number = MSS5X_VARIANTS[variant].dataBlocks,
): Mss5xWindow[] {
  const info = MSS5X_VARIANTS[variant];
  const count = block === 'program' ? info.programBlocks : Math.min(dataBlocks, info.dataBlocks);
  const size = block === 'program' ? PROGRAM_BLOCK_SIZE : DATA_BLOCK_SIZE;
  const out: Mss5xWindow[] = [];
  for (let i = 0; i < count; i++) {
    const start = ds2Address(cpu, block, i * size);
    out.push({ cpu, block, index: i, start, end: start + size - 1 });
  }
  return out;
}

/**
 * All windows of one kind in the order BMW's files write them: slave before master, and within a processor the
 * program blocks upwards, but a 32 KB MSS54HP data set upper 16 KB first (A04000, A00000, 204000, 200000).
 * The first window's start is where BMW's flow sends its single erase and its first end/status telegram.
 */
export function bmwWriteOrder(
  variant: Mss5xVariant,
  block: Mss5xBlock,
  dataBlocks: number = MSS5X_VARIANTS[variant].dataBlocks,
): Mss5xWindow[] {
  return (['slave', 'master'] as const).flatMap((cpu) => {
    const w = writableWindows(variant, block, cpu, dataBlocks);
    return block === 'data' ? w.reverse() : w;
  });
}

/**
 * Variant from the first characters of the ZIF / programming reference (`ZL_REFERENZ` in BMW's files):
 * 211321 MSS52, 211322 MSS54, 211323 MSS54HP, 211325 MSS54HP for the M3 CSL (project S54B32S).
 */
export function variantFromReference(
  reference: string,
): { variant: Mss5xVariant; csl: boolean } | null {
  const ref = reference.trim();
  if (ref.startsWith('211321')) return { variant: 'MSS52', csl: false };
  if (ref.startsWith('211322')) return { variant: 'MSS54', csl: false };
  if (ref.startsWith('211323')) return { variant: 'MSS54HP', csl: false };
  if (ref.startsWith('211325')) return { variant: 'MSS54HP', csl: true };
  return null;
}
