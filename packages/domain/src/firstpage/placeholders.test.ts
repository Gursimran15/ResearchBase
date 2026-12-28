import { isPlaceholder, placeholderReason, templateYears, usableVolume } from './placeholders';

describe('template placeholders are never values (Run 4 W1.1)', () => {
  it.each([
    ['volume', 'YYYY'], ['year', 'YYYY'], ['volume', 'X'], ['number', 'X'], ['year', '20XX'], ['volume', 'YYYY(X)'],
    ['doi', '10.1145/XXXXXXX.XXXXXXX'], ['doi', 'XXXXXXX.XXXXXXX'], ['doi', '10.1145/nnnnnnn.nnnnnnn'], ['doi', '10.1145/0000000.0000000'],
    ['isbn', '978-1-4503-XXXX-X'], ['venue', "Conference acronym 'XX"], ['venue', "Conference acronym ’XX, June 03–05, 2018, Woodstock, NY"],
    ['venue', "Woodstock '18: ACM Symposium on Neural Gaze Detection"], ['venue', 'Proceedings of Make sure to enter the correct conference title from your rights confirmation email (Conference acronym ’XX)'],
    ['venue', 'June 03–05, 2018'], ['authors', 'Anonymous Author(s)'], ['authors', 'Submission Id: 123'], ['authors', 'Paper #42'], ['authors', 'First Author'], ['authors', '1st Given Name Surname'],
    ['title', 'Title Suppressed Due to Excessive Length'], ['venue', 'TBD'], ['pages', 'XX'],
  ] as const)('%s “%s”', (field, value) => {
    expect(placeholderReason(field, value)).toBeTruthy();
  });

  it.each([
    ['volume', '12'], ['volume', 'XII'], ['year', '2026'], ['doi', '10.1145/3847290.3859934'], ['venue', 'The 25th ACM Workshop on Hot Topics in Networks (HotNets ’26)'],
    ['venue', 'Proceedings on Privacy Enhancing Technologies'], ['title', 'Finding TODO Comments in Large Code Bases'], ['title', 'XXL: Extra Large Caches'], ['authors', 'Ana Ruiz'],
    ['venue', 'Woodstock Journal of Music'],
    // Review R4-1-12: real values that the earlier rules took for masks.
    ['title', 'No X-ray Emission from Quiet Stars'], ['venue', 'Conference on Caches, June 3–5, 2018, Lyon'], ['number', 'XX'], ['volume', 'XXX'],
  ] as const)('keeps the real value %s “%s”', (field, value) => {
    expect(isPlaceholder(field, value)).toBe(false);
  });

  it('accepts volumes as journals print them, and never a mask or the template default of a proceedings paper', () => {
    // XX and XXX are roman numerals (20, 30) that journals print as volumes (review R4-1-12); a lone X is the PoPETs mask.
    for (const v of ['1', '12', '209', 'XII', 'IV', 'XX', 'XXX', '4A', 'S1', 'Suppl 2', '3-4']) expect(usableVolume(v)).toBe(v);
    for (const v of ['YYYY', 'X', 'XXXX', 'YYYY(X)', 'Volume one', '', 'a long free text']) expect(usableVolume(v)).toBeNull();
    expect(usableVolume('1', 'inproceedings')).toBeNull();
    expect(usableVolume('1', 'article')).toBe('1');
  });

  it.each([
    ['doi', '10.1145/1122445.1122456'], ['doi', '10.475/123_4'], ['isbn', '978-1-4503-9999-9/18/06'], ['venue', 'WOODSTOCK’97, El Paso, Texas USA'],
    ['volume', 'Vol. X'], ['pages', 'XXX–XXX'], ['year', 'XX'],
  ] as const)('takes the older acmart sample or mask %s “%s” for a placeholder (review R4-1-08)', (field, value) => {
    expect(isPlaceholder(field, value)).toBe(true);
  });

  it('knows the year of the acmart samples only where the page carries them', () => {
    expect([...templateYears('WOODSTOCK’97, El Paso, Texas USA')]).toEqual([1997]);
    expect([...templateYears('https://doi.org/10.1145/1122445.1122456')]).toEqual([2018]);
    expect([...templateYears('Conference acronym ’XX, June 03–05, 2018, Woodstock, NY')]).toEqual([2018]);
    expect([...templateYears('Proceedings of the 2018 Conference on Caches')]).toEqual([]);
  });
});

describe('review R4-1b-06', () => {
  it('takes the volume and issue mask also in capitals, and still not a word beginning with X', () => {
    expect(placeholderReason('any', 'VOL. X, NO. X')).toMatch(/volume or issue/);
    expect(placeholderReason('any', 'Vol. X, No. X')).toMatch(/volume or issue/);
    expect(placeholderReason('any', 'NO. X-RAY IMAGING')).toBeNull();
  });
  it('takes "Double Blind" in the place of the authors as an anonymous submission, and a person named Blind as a person', () => {
    expect(placeholderReason('authors', 'Double Blind')).toBe('an anonymous submission');
    expect(placeholderReason('authors', 'Double-blind review')).toBe('an anonymous submission');
    expect(placeholderReason('authors', 'Anna Blind')).toBeNull();
    expect(placeholderReason('venue', 'Double Blind')).toBeNull();
  });
});
