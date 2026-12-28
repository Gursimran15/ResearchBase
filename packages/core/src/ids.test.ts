import { uuidv7, UUID_V7 } from './ids';

describe('uuidv7', () => {
  it('has the version 7 layout and the variant bits', () => {
    for (let i = 0; i < 200; i++) expect(uuidv7()).toMatch(UUID_V7);
  });
  it('encodes the timestamp in the first 48 bits', () => {
    const t = Date.UTC(2026, 11, 18, 12, 0, 0);
    expect(parseInt(uuidv7(t).replace(/-/g, '').slice(0, 12), 16)).toBe(t);
  });
  it('sorts by creation order within the same millisecond and across milliseconds', () => {
    const t = Date.now();
    const same = Array.from({ length: 50 }, () => uuidv7(t));
    expect([...same].sort()).toEqual(same);
    expect(new Set(same).size).toBe(50);
    expect(uuidv7(t + 1) > same[same.length - 1]!).toBe(true);
  });
});
