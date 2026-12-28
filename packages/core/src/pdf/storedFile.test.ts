import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../testing';
import { readStoredFile } from './storedFile';

describe('readStoredFile (the extractor reads the store itself)', () => {
  it('reads a stored file whose content matches its hash, and refuses anything else', () => {
    const t = tempDir();
    try {
      const bytes = Buffer.from('%PDF-1.7 synthetic');
      const hash = createHash('sha256').update(bytes).digest('hex');
      const file = path.join(t.dir, hash);
      fs.writeFileSync(file, bytes);
      expect(Buffer.from(readStoredFile({ path: file, hash })!)).toEqual(bytes);
      // Changed after import, missing, named otherwise, relative, or not a hash.
      fs.writeFileSync(file, 'changed');
      expect(readStoredFile({ path: file, hash })).toBeNull();
      expect(readStoredFile({ path: path.join(t.dir, 'f'.repeat(64)), hash: 'f'.repeat(64) })).toBeNull();
      const other = path.join(t.dir, 'other.pdf');
      fs.writeFileSync(other, bytes);
      expect(readStoredFile({ path: other, hash })).toBeNull();
      expect(readStoredFile({ path: hash, hash })).toBeNull();
      expect(readStoredFile({ path: path.join(t.dir, '..', 'x'), hash: '../x' })).toBeNull();
    } finally {
      t.cleanup();
    }
  });
});
