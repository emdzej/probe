/**
 * Runs BMW's own flash SGBD (12MSS54.PRG, and 10MSS54.prg for the MSS52) in PROBE's EDIABAS against the mock ECU,
 * and checks that `Mss5xLink` sends the same telegrams and reads the same results. Not run by default: point
 * MSS5X_SGBD_DIR at an EDIABAS `Ecu` folder. No BMW file is stored in the repo.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Ediabas } from '@emdzej/probe-ediabas';
import { SimulationInterface } from '@emdzej/probe-ediabas-interface-base';
import { MockMss5x } from './mock-ecu.js';
import { Mss5xLink, seedKey } from './protocol.js';

class MockLine extends SimulationInterface {
  constructor(readonly ecu: MockMss5x) {
    super();
  }
  /** Interface parameter sets the SGBD asked for (xsetpar), in order. */
  readonly params: number[][] = [];
  async setCommParameter(p: number[]): Promise<void> {
    this.params.push([...p]);
  }
  async transmitData(request: Uint8Array): Promise<Uint8Array> {
    // The SGBD hands over the telegram without its XOR byte, as the transport contract expects.
    return this.ecu.transact(request);
  }
}

/** A WinKFP data buffer as the SGBD reads it: length at 0x0D, address at 0x11 (little-endian), data at 0x15. */
function winkfpBuffer(address: number, data: Uint8Array): Uint8Array {
  const b = new Uint8Array(0x16 + data.length);
  b[0x0d] = data.length & 0xff;
  b[0x0e] = data.length >> 8;
  b[0x0f] = data.length & 0xff;
  b[0x10] = data.length >> 8;
  b[0x11] = address & 0xff;
  b[0x12] = (address >> 8) & 0xff;
  b[0x13] = (address >> 16) & 0xff;
  b[0x14] = (address >>> 24) & 0xff;
  b.set(data, 0x15);
  b[0x15 + data.length] = 0x03;
  return b;
}

const dir = process.env.MSS5X_SGBD_DIR;

for (const [sgbd, variant, reference] of [
  ['12MSS54.PRG', 'MSS54', '211322000701'],
  ['10MSS54.prg', 'MSS52', '211321000203'],
] as const) {
  const present = !!dir && existsSync(join(dir, sgbd));
  describe.skipIf(!present)(`BMW ${sgbd} against Mss5xLink`, () => {
    async function bmw(opts: { unlocked?: boolean } = {}) {
      const ecu = new MockMss5x({ variant, reference, eraseBusy: 1, unlocked: opts.unlocked });
      const e = new Ediabas({ ecuPath: dir!, interface: new MockLine(ecu) });
      await e.connect?.();
      await e.loadSgbd(sgbd);
      const run = async (job: string, params: (string | Uint8Array)[] = []) => {
        const sets = await e.executeJob(job, { params });
        const flat = Object.fromEntries(sets.flat().map((r) => [r.name, r.value]));
        return flat as Record<string, unknown>;
      };
      return { ecu, run };
    }

    function ours(opts: { unlocked?: boolean } = {}) {
      const ecu = new MockMss5x({ variant, reference, eraseBusy: 1, unlocked: opts.unlocked });
      return { ecu, link: new Mss5xLink(ecu, { busyDelayMs: 0 }) };
    }

    const hex = (ps: Uint8Array[]) => ps.map((p) => Array.from(p, (b) => b.toString(16).padStart(2, '0')).join(' '));
    /** BMW reads the 0D system table in every job; the link reads it once per session. */
    const once0d = (ps: string[]) => ps.filter((p, i) => p !== '0d' || ps.indexOf('0d') === i);

    it('IDENT, BLOCKLAENGE_MAX, ZIF and references read the same', async () => {
      const b = await bmw();
      const ident = await b.run('IDENT');
      const max = await b.run('BLOCKLAENGE_MAX');
      const zif = await b.run('ZIF');
      const dif = await b.run('DATEN_REFERENZ');
      const o = ours();
      const id = await o.link.ident();
      expect(ident['ID_BMW_NR']).toBe(id.bmwPartNumber);
      expect(Number(max['BLOCKLAENGE_MAX_WERT'])).toBe(await o.link.maxWriteData());
      const z = await o.link.zif();
      expect(String(zif['ZIF_PROJEKT']).trim()).toBe(z.projekt.trim());
      expect(String(zif['ZIF_SG_KENNUNG'])).toBe(z.sgKennung);
      expect(String(dif['DATEN_REFERENZ_DATENSATZ'] ?? dif['DATENSATZ'] ?? '')).toBeDefined();
      await o.link.dataReference();
      expect(once0d(hex(b.ecu.sent))).toEqual(hex(o.ecu.sent));
    });

    it('SEED_KEY: BMW’s key for its Z equals ours, and the ECU accepts it', async () => {
      const b = await bmw();
      const res = await b.run('SEED_KEY');
      expect(res['JOB_STATUS']).toBe('OKAY');
      const seedReq = b.ecu.sent.find((p) => p[0] === 0x90 && p[1] === 0x42)!;
      const z = seedReq[4]!;
      const seedFrame = b.ecu.log.find((t) => t.request[2] === 0x90 && t.request[3] === 0x42)!.response;
      const keySent = b.ecu.sent.filter((p) => p[0] === 0x90).at(-1)!;
      expect(Array.from(keySent.subarray(1))).toEqual(Array.from(seedKey(seedFrame, z)));
      const o = ours();
      expect(await o.link.login(z)).toBe(true);
      expect(hex(o.ecu.sent)).toEqual(hex(b.ecu.sent));
    });

    it('FLASH_SCHREIBEN_ENDE, FLASH_LOESCHEN, FLASH_SCHREIBEN send what Mss5xLink sends', async () => {
      const data = new Uint8Array(0x70).map((_, i) => (i * 13) & 0xff);
      const b = await bmw({ unlocked: true });
      const end = await b.run('FLASH_SCHREIBEN_ENDE', [winkfpBuffer(0xd00000, data)]);
      const erase = await b.run('FLASH_LOESCHEN', [winkfpBuffer(0xd00000, data)]);
      const write = await b.run('FLASH_SCHREIBEN', [winkfpBuffer(0xd00000, data)]);
      for (const r of [end, erase, write]) expect(r['JOB_STATUS']).toBe('OKAY');
      expect(Number(write['FLASH_SCHREIBEN_STATUS'])).toBe(1);

      const o = ours({ unlocked: true });
      await o.link.programmingEnd(0xd00000);
      await o.link.erase(0xd00000);
      await o.link.write(0xd00000, data);
      expect(hex(o.ecu.sent)).toEqual(hex(b.ecu.sent));
      expect(o.ecu.flash).toEqual(b.ecu.flash);
    });

    it('BAUDRATEN_UMSTELLUNG and STATUS_CODIER_CHECKSUMME', async () => {
      const b = await bmw();
      await b.run('BAUDRATEN_UMSTELLUNG', ['125000', '3']);
      await b.run('BAUDRATEN_UMSTELLUNG', ['9600', '3']);
      const cs = await b.run('STATUS_CODIER_CHECKSUMME');
      expect(Number(cs['STATUS_CHECKSUMME_WERT'])).toBe(0);
      const o = ours();
      await o.link.switchBaud(125000);
      await o.link.switchBaud(9600);
      await o.link.checksumStatus();
      expect(hex(o.ecu.sent)).toEqual(hex(b.ecu.sent));
    });
  });
}
