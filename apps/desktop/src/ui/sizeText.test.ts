import { describe, expect, it } from 'vitest';
import { sizeText } from './format';

// Run 5 audit UX-05: sizes in the unit that reads best, never "0.0 MB" for a small file or millions of MB for a disk.
describe('sizeText', () => {
  it('chooses the unit', () => {
    expect([0, 0.0004, 0.048, 0.9994, 1, 12.345, 999.9, 1000, 1234.5, 1_000_954, 2_500_000].map(sizeText)).toEqual([
      '0 kB', '1 kB', '48 kB', '999 kB', '1.0 MB', '12.3 MB', '999.9 MB', '1.0 GB', '1.2 GB', '1.0 TB', '2.5 TB',
    ]);
  });
});
