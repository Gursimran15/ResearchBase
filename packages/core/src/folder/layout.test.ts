import { describe, expect, it } from 'vitest';
import { conflictName } from './testing/standIn';
import { isName, pathOf, placeByExtension, placeOf } from './layout';

const NAME = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrst';

describe('the folder layout (ADR 0062 §9)', () => {
  it('places each kind of file, packs and PDFs spread by their first two characters, every path under 120 characters', () => {
    expect(isName(NAME)).toBe(true);
    expect(pathOf('charter', NAME)).toBe(`charter/${NAME}.rbc`);
    expect(pathOf('ops', NAME)).toBe(`ops/ab/${NAME}.rbpack`);
    expect(pathOf('files', NAME)).toBe(`files/ab/${NAME}.rbf`);
    for (const p of ['charter', 'keys', 'requests', 'ops', 'files'] as const) {
      expect(pathOf(p, NAME).length).toBeLessThan(120);
      expect(placeOf(pathOf(p, NAME))).toEqual({ place: p, name: NAME });
    }
    expect(() => pathOf('charter', 'Short')).toThrow();
    expect(() => pathOf('charter', '../' + NAME.slice(3))).toThrow();
  });

  it('anything else is not a name: wrong folder, wrong spread, wrong case, temporary files, conflict copies', () => {
    for (const rel of [`ops/${NAME}.rbpack`, `ops/zz/${NAME}.rbpack`, `charter/${NAME.toUpperCase()}.rbc`, `charter/x/${NAME}.rbc`, `keys/${NAME}.rbc`, `charter/~rb-12ab.tmp`, 'researchbase-group.json', 'desktop.ini', `charter/${NAME}.rbc.tmp`]) expect(placeOf(rel), rel).toBeNull();
    for (const style of ['onedrive', 'drive', 'dropbox'] as const) {
      const copy = conflictName(`charter/${NAME}.rbc`, 'LAPTOP', style, () => false);
      expect(placeOf(copy), copy).toBeNull();
      expect(placeByExtension(copy), copy).toBe('charter');
    }
    expect(placeByExtension('desktop.ini')).toBeNull();
  });
});
