import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyIdOf, readSealed, sealedKeyId, SealedWriter, type EntrySink, type SealedKind } from './sealedFile';

const GROUP: SealedKind = { magic: 'RBGB1\n', label: 'researchbase-group-backup', foreign: 'foreign' };
const OTHER: SealedKind = { magic: 'RBPB1\n', label: 'researchbase-personal-backup', foreign: 'foreign' };
const KEY = Buffer.alloc(32, 7);
/** A group server's backup written by the code before it moved here (commit 5a7339d), with the key above. */
const BEFORE = 'UkJHQjEKhPjm3Z1pISghL947p+xp7VnVTTbepdqGiKfrT/jIFYzJTW0jNZaMrQAAAC2oRIUfhvGzW1inzn6peTvC0/urCWmIervNoTtREMsYgFhy8+U6+yPp7CdR+/QAAAAWt1Bcvw9+xbM62HMCHWLStrNJG7OoeQAAADl1oK2/0MSBVJVsVVlmZ5i6RkCQaMJp9/4YJkrzBT67v9eFRkTEB4+7ONK2VCwjs4EQI/ZB9p6yZzkAAABmLkxVDadhkQXUPzcXSONSm900TG7mMRpR49QnH77ITHWJxn144ylFDA4vNp28kwXjWhEsVWxtJfkV/tE4Rw63FDNtkHzzupylacg9TzwuicX+5Tp3KBwMOZ/glcupVRp54E9/XXFV';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-sealed-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const at = (n: string) => path.join(dir, n);
const collect = async (file: string, key: Uint8Array = KEY, kind = GROUP) => {
  const got: [object, string][] = [];
  const about = await readSealed<{ size: number }>(file, key, kind, (e): EntrySink => { let t = ''; return { piece: (p) => { t += Buffer.from(p).toString(); }, end: () => { got.push([e, t]); } }; });
  return { got, about };
};

describe('an encrypted file', () => {
  it('opens what was written before its code moved (ADR 0022)', async () => {
    fs.writeFileSync(at('old'), Buffer.from(BEFORE, 'base64'));
    expect(await collect(at('old'))).toEqual({
      got: [[{ name: 'database', size: 5 }, 'hello'], [{ name: 'object', key: 'v/abc', size: 0 }, '']],
      about: { format: 'researchbase-group-backup/1', at: '2026-12-19T00:00:00.000Z', missing: [] },
    });
  });

  it('holds entries written in steps, and refuses one that is longer or shorter than it said', async () => {
    const w = new SealedWriter<{ n: number; size: number }>(at('a'), KEY, OTHER);
    w.begin({ n: 1, size: 4 });
    w.piece(Buffer.from('ab'));
    expect(() => w.end()).toThrow('changed while');
    w.piece(Buffer.from('cd'));
    w.end();
    w.finish({ ok: true }, false);
    expect(await collect(at('a'), KEY, OTHER)).toEqual({ got: [[{ n: 1, size: 4 }, 'abcd']], about: { ok: true } });
    const x = new SealedWriter<{ size: number }>(at('b'), KEY, OTHER);
    x.begin({ size: 1 });
    expect(() => x.piece(Buffer.from('ab'))).toThrow('changed while');
    x.abandon();
  });

  it('is told apart by kind and key, and a changed or shortened one is refused', async () => {
    const w = new SealedWriter<{ size: number }>(at('a'), KEY, OTHER);
    w.entry({ size: 3 }, [Buffer.from('abc')]);
    w.finish({});
    expect(keyIdOf(at('a'), OTHER)).toEqual(sealedKeyId(OTHER, KEY));
    expect(keyIdOf(at('a'), GROUP)).toBeNull();
    await expect(collect(at('a'))).rejects.toThrow('foreign');
    await expect(collect(at('a'), Buffer.alloc(32, 8), OTHER)).rejects.toThrow('another backup key');
    const whole = fs.readFileSync(at('a'));
    expect(whole.includes('abc')).toBe(false);
    fs.writeFileSync(at('cut'), whole.subarray(0, -30));
    await expect(collect(at('cut'), KEY, OTHER)).rejects.toThrow('damaged');
    for (const i of [20, whole.length - 5, 60]) {
      const b = Buffer.from(whole);
      b[i]! ^= 1;
      fs.writeFileSync(at('bad'), b);
      await expect(collect(at('bad'), KEY, OTHER), String(i)).rejects.toThrow('damaged');
    }
    fs.writeFileSync(at('tiny'), 'RB');
    expect(keyIdOf(at('tiny'), OTHER)).toBeNull();
  });
});
