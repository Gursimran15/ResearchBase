import fs from 'node:fs';
import { storageSelfCheck } from './selfcheck';
import { tempDir } from '../testing';

describe('storageSelfCheck', () => {
  it('passes every check in this runtime and leaves nothing behind', async () => {
    const t = tempDir();
    try {
      const r = await storageSelfCheck(t.dir);
      expect(r.checks).toEqual({
        fts5: { ok: true }, wal: { ok: true }, unicodeSearch: { ok: true }, transactions: { ok: true }, migration: { ok: true }, backup: { ok: true },
      });
      expect(r.ok).toBe(true);
      expect(r.sqlite).toMatch(/^3\.\d+/);
      expect(fs.readdirSync(t.dir)).toEqual([]);
    } finally { t.cleanup(); }
  });
});
