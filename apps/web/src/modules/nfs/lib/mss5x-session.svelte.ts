/**
 * MSS52 / MSS54 / MSS54HP over direct DS2, on the line the Direct DS2 view borrows from the header cable.
 */
import {
  Mss5xLink,
  backupFile,
  identifyMss5x,
  readMss5xBlocks,
  readMss5xFull,
  type Mss5xFullImage,
  writeMss5x,
  type IdentFields,
  type Mss5xBlock,
  type Mss5xProgress,
  type Mss5xVariant,
  type Mss5xWriteResult,
  type Mss5xWriteSet,
  type ReferenceFields,
} from "@emdzej/probe-nfs-mss5x";
import { dm, withDirectLine } from "./directmode-session.svelte";

export interface Mss5xEcuInfo {
  variant: Mss5xVariant;
  csl: boolean;
  reference: string;
  ident: IdentFields;
  zif: ReferenceFields;
  data: ReferenceFields;
  maxWriteData: number;
  bauds: number[];
  checksumStatus: number;
}

interface Mss5xState {
  busy: boolean;
  progress: Mss5xProgress | null;
  error: string | null;
  ecu: Mss5xEcuInfo | null;
  /** Telegram log of the last operation (hex), for reports from testers. */
  log: string[];
}

export const mss: Mss5xState = $state({ busy: false, progress: null, error: null, ecu: null, log: [] });

const LOG_LIMIT = 4000;

function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

async function run<T>(op: (link: Mss5xLink) => Promise<T>): Promise<T | null> {
  mss.busy = true;
  mss.error = null;
  mss.progress = null;
  mss.log = [];
  const log: string[] = [];
  try {
    return await withDirectLine((t) =>
      op(
        new Mss5xLink(t, {
          trace: (dir, f) => {
            if (log.length < LOG_LIMIT) log.push(`${dir} ${hex(f)}`);
          },
        }),
      ),
    );
  } catch (err) {
    mss.error = (err as Error).message;
    return null;
  } finally {
    mss.log = log;
    mss.busy = false;
  }
}

function progress(p: Mss5xProgress): void {
  mss.progress = { ...p };
}

/** Whether another direct-DS2 operation holds the line. */
export function lineBusy(): boolean {
  return dm.busy || mss.busy;
}

export async function identify(): Promise<Mss5xEcuInfo | null> {
  const info = await run(async (link) => {
    progress({ stage: "ident", message: "reading ident and references" });
    const ecu = await identifyMss5x(link);
    return {
      ...ecu,
      ident: await link.ident(),
      zif: await link.zif(),
      data: await link.dataReference(),
      maxWriteData: await link.maxWriteData(),
      bauds: await link.supportedBauds(),
      checksumStatus: await link.checksumStatus(),
    };
  });
  if (info) mss.ecu = info;
  return info;
}

export async function backup(kind: Mss5xBlock, dataBlocks?: number): Promise<Uint8Array | null> {
  return run(async (link) => {
    const images = await readMss5xBlocks(link, kind, { dataBlocks, onProgress: progress });
    return backupFile(images);
  });
}

export async function program(
  set: Mss5xWriteSet,
  opts: { fastBaud: number | null; verify: boolean },
): Promise<Mss5xWriteResult | null> {
  return run((link) => writeMss5x(link, set, { ...opts, onProgress: progress }));
}

/** Experimental whole-flash read of both processors (read-only). */
export async function fullRead(): Promise<Mss5xFullImage | null> {
  return run((link) => readMss5xFull(link, { variant: mss.ecu?.variant, onProgress: progress }));
}
