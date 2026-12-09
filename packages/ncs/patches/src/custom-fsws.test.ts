import { describe, expect, it } from 'vitest';
import { parsePatch } from './parse.js';
import { serializePatch } from './serialize.js';
import { mergeModulePatch } from './build.js';
import {
  extractCustomOverlay,
  fromBlockEntry,
  fromFswEntry,
  overlaySize,
} from './custom-psws.js';
import type { ModulePatch } from './schema.js';

const YAML = `
schema: ncsx-patch/v1
title: NavX options
chassis: E39
modules:
  - module: TV
    custom_blocks:
      - address: 0x120
        length: 15
        description: NavX options
    custom_fsws:
      - keyword: NAVX_MAGIC
        address: 0x120
        psws:
          - { keyword: wert_4e01, data: "4E 01" }
      - keyword: NAVX_CAMERA
        address: "0x122"
        length: 1
        mask: "FF"
        description: Reversing camera
        psws:
          - { keyword: stock, data: "00" }
          - { keyword: off, data: "01", description: Never switch to the camera }
    edits:
      NAVX_MAGIC: wert_4e01
      NAVX_CAMERA: off
`;

describe('custom_blocks / custom_fsws', () => {
  it('parses integer and "0x…" addresses', () => {
    const patch = parsePatch(YAML);
    const mod = patch.modules[0]!;
    expect(mod.custom_blocks).toEqual([{ address: 0x120, length: 15, description: 'NavX options' }]);
    expect(mod.custom_fsws!.map((f) => f.address)).toEqual([0x120, 0x122]);
  });

  it('extracts the overlay in builder shape, defaulting length and mask', () => {
    const o = extractCustomOverlay(parsePatch(YAML)).get('TV')!;
    expect(overlaySize(o)).toBe(3);
    expect(o.customBlocks).toEqual([{ address: 0x120, length: 15, description: 'NavX options' }]);
    const [magic, camera] = o.customFsws;
    expect(magic).toMatchObject({ keyword: 'NAVX_MAGIC', address: 0x120, length: 2 });
    expect(magic!.mask).toBeUndefined();
    expect([...magic!.parameters[0]!.data]).toEqual([0x4e, 0x01]);
    expect(camera).toMatchObject({ keyword: 'NAVX_CAMERA', length: 1, description: 'Reversing camera' });
    expect([...camera!.mask!]).toEqual([0xff]);
    expect(camera!.parameters[1]).toMatchObject({ keyword: 'off', description: 'Never switch to the camera' });
  });

  it('rejects a bad address and an FSW without PSWs', () => {
    expect(() => parsePatch(YAML.replace('address: "0x122"', 'address: "122h"'))).toThrow(/address/);
    expect(() =>
      parsePatch(YAML.replace(/psws:\n {10}- \{ keyword: wert_4e01, data: "4E 01" \}/, 'psws: []')),
    ).toThrow(/custom_fsws/);
  });

  it('rejects unquoted numeric PSW data', () => {
    expect(() => parsePatch(YAML.replace('data: "00"', 'data: 00'))).toThrow(/data/);
  });

  it('round-trips through serializePatch with hex addresses', () => {
    const text = serializePatch(parsePatch(YAML));
    expect(text).toContain('address: 0x120');
    expect(text).toContain('address: 0x122');
    expect(text).toMatch(/- \{ keyword: stock, data: "00" \}/);
    expect(parsePatch(text)).toEqual(parsePatch(YAML));
  });

  it('keeps custom definitions when merging module blocks', () => {
    const patch = parsePatch(YAML);
    const next: ModulePatch = {
      module: 'TV',
      custom_fsws: [{ keyword: 'NAVX_AUDIO', address: 0x123, psws: [{ keyword: 'stock', data: '00' }] }],
      edits: { NAVX_AUDIO: 'stock' },
    };
    const merged = mergeModulePatch(patch, next, 'merge').modules[0]!;
    expect(merged.custom_blocks).toHaveLength(1);
    expect(merged.custom_fsws!.map((f) => f.keyword)).toEqual(['NAVX_MAGIC', 'NAVX_CAMERA', 'NAVX_AUDIO']);
    expect(Object.keys(merged.edits)).toEqual(['NAVX_MAGIC', 'NAVX_CAMERA', 'NAVX_AUDIO']);
    expect(merged.custom_psws).toBeUndefined();
  });

  it('lets the new block win on the same FSW keyword', () => {
    const patch = parsePatch(YAML);
    const next: ModulePatch = {
      module: 'TV',
      custom_fsws: [{ keyword: 'NAVX_CAMERA', address: 0x122, psws: [{ keyword: 'stock', data: '00' }] }],
      edits: { NAVX_CAMERA: 'stock' },
    };
    const merged = mergeModulePatch(patch, next, 'merge').modules[0]!;
    const camera = merged.custom_fsws!.find((f) => f.keyword === 'NAVX_CAMERA')!;
    expect(camera.psws).toHaveLength(1);
  });

  it('converts builder entries back to the schema shape', () => {
    const patch = parsePatch(YAML);
    const o = extractCustomOverlay(patch).get('TV')!;
    expect(o.customBlocks.map(fromBlockEntry)).toEqual(patch.modules[0]!.custom_blocks);
    const [magic, camera] = o.customFsws.map(fromFswEntry);
    expect(magic).toEqual(patch.modules[0]!.custom_fsws![0]);
    // length and an all-FF mask are defaults, so they're dropped on the way back.
    expect(camera).toEqual({
      keyword: 'NAVX_CAMERA',
      address: 0x122,
      description: 'Reversing camera',
      psws: [
        { keyword: 'stock', data: '00' },
        { keyword: 'off', data: '01', description: 'Never switch to the camera' },
      ],
    });
  });
});
