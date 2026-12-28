import { proposalsFor, applyDetected } from './library/readDetails';
import { detectArxivId, detectDoi, detectMetadata, type Embedded } from './pdfmeta';
import { buildPageText, type PageTextMap } from './pdftext';
import type { Work } from './types';

type Line = [text: string, size: number, y: number, x?: number];
const run = ([str, size, y, x = 72]: Line) => ({ str, dir: 'ltr', transform: [size, 0, 0, size, x, y], width: str.length * size * 0.5, height: size, hasEOL: true });
const page = (n: number, lines: Line[]) => buildPageText(n, [0, 0, 612, 792], 0, lines.map(run));
const paper = (...pages: Line[][]): PageTextMap => ({ schema: 1, rule: 'rb-text-1', extractor: { library: 'pdfjs-dist', version: 't' }, pageCount: pages.length, pages: pages.map((l, i) => page(i + 1, l)) }) as PageTextMap;
/** The body of a page, so that a size of print is the ordinary one. */
const BODY: Line[] = [['Abstract', 11, 600], ...Array.from({ length: 24 }, (_, i): Line => ['We study how caches behave when the load changes over the day and week.', 10, 584 - i * 12])];
const read = (info: Embedded, ...pages: Line[][]) => detectMetadata(info, paper(...pages));
const names = (m: { authors: { given: string; family: string }[] }) => m.authors.map((a) => `${a.given} ${a.family}`.trim());

describe('identifiers in text', () => {
  it('finds a DOI and trims sentence punctuation and unbalanced brackets', () => {
    expect(detectDoi('See https://doi.org/10.5555/abc.123-4. Next')).toBe('10.5555/abc.123-4');
    expect(detectDoi('(doi: 10.5555/xyz(2020)01)')).toBe('10.5555/xyz(2020)01');
    expect(detectDoi('DOI 10.5555/ABC;')).toBe('10.5555/abc');
    expect(detectDoi('no identifier 10.12/short')).toBeNull();
  });
  it('finds an arXiv identifier with or without a version', () => {
    expect(detectArxivId('arXiv:2507.01234v2 [cs.DC] 3 Jul 2025')).toBe('2507.01234');
    expect(detectArxivId('arXiv: 2101.0001')).toBe('2101.0001');
    expect(detectArxivId('arXiv 2101')).toBeNull();
  });
});

describe('the causes of wrong and missing details that the audit found (U-02, U-03, U-04, U-10, U-27)', () => {
  const HEAD: Line[] = [['Learning Admission Policies', 18, 720], ['for Edge Caches', 18, 698], ['Ana Ruiz, Jan van den Berg and Mei-Ling Zhou', 12, 670], ['Example University, Utrecht, The Netherlands', 10, 655]];

  it('reads title, authors, venue, year and type from the page when the file says nothing', () => {
    const m = read({}, [...HEAD, ...BODY, ['In Proceedings of the 12th Conference on Synthetic Caches (CSC 2024), pages 11–20, June 2024.', 8, 60]]);
    expect(m).toMatchObject({ title: 'Learning Admission Policies for Edge Caches', titleSource: 'page', authorsSource: 'page', year: 2024, entryType: 'inproceedings', unsure: {} });
    expect(names(m)).toEqual(['Ana Ruiz', 'Jan van den Berg', 'Mei-Ling Zhou']);
    expect(m.venue).toBe('Proceedings of the 12th Conference on Synthetic Caches (CSC 2024)');
    expect(m.authors[1]).toEqual({ given: 'Jan', family: 'van den Berg' });
  });

  it.each(['Ana Ruiz, Jan van den Berg, Mei-Ling Zhou', 'Ana Ruiz; Jan van den Berg; Mei-Ling Zhou', 'Ruiz, Ana; van den Berg, Jan; Zhou, Mei-Ling'])('takes the file’s list “%s” as three people', (Author) => {
    expect(names(read({ Author }, [...HEAD, ...BODY]))).toEqual(['Ana Ruiz', 'Jan van den Berg', 'Mei-Ling Zhou']);
  });

  it('never takes the name of a computer’s user, and keeps a DOI in the foot of the page', () => {
    const m = read({ Author: 'Windows User' }, [['Learning Admission Policies', 18, 720], ...BODY, ['https://doi.org/10.1234/caches.7', 8, 40]]);
    expect(m).toMatchObject({ authors: [], doi: '10.1234/caches.7' });
    // A name that reads like one, but that no page shows, is only offered.
    const other = read({ Author: 'Petra Kowalska' }, [['Learning Admission Policies', 18, 720], ...BODY]);
    expect(other).toMatchObject({ authors: [], unsure: { authors: [{ given: 'Petra', family: 'Kowalska' }] } });
  });

  it('reads the stamp of arXiv, also in its old form, and not the identifier of a paper named in a sentence', () => {
    expect(read({}, [...HEAD, ...BODY, ['arXiv:2403.01234v2 [cs.DC] 5 Mar 2024', 20, 30]])).toMatchObject({ arxivId: '2403.01234', year: 2024, entryType: 'misc', status: 'preprint' });
    expect(read({}, [...HEAD, ...BODY, ['arXiv:hep-th/9901001v3 4 Jan 1999', 10, 30]])).toMatchObject({ arxivId: 'hep-th/9901001', year: 1999 });
    expect(read({}, [...HEAD, ...BODY, ['We extend the method of Lee et al. (arXiv:2301.00001) to caches of any size.', 10, 200]]).arxivId).toBeNull();
  });

  it('does not take a masthead for the title, nor a dataset’s DOI for the paper’s', () => {
    const m = read({}, [['Journal of Synthetic Caches', 24, 750], ...HEAD, ...BODY, ['The data are available at https://doi.org/10.5281/zenodo.1234567.', 10, 220], ['Data were deposited under', 10, 200], ['https://doi.org/10.9999/set.1', 10, 188]]);
    expect(m).toMatchObject({ title: 'Learning Admission Policies for Edge Caches', doi: null });
    // A title about data does not turn the DOI below it into that of a dataset.
    expect(read({}, [['A Data Set of Edge Caches', 18, 720], ['doi:10.1234/data', 9, 690], ...BODY]).doi).toBe('10.1234/data');
  });

  it('joins a DOI that a line break cut, and one set with gaps', () => {
    expect(read({}, [...HEAD, ...BODY, ['https://doi.org/10.1234/', 8, 52], ['caches.2024.07', 8, 42]]).doi).toBe('10.1234/caches.2024.07');
    expect(read({}, [...HEAD, ...BODY, ['https://doi.org/10.1234/s12991‑023‑00447‑0', 8, 40]]).doi).toBe('10.1234/s12991-023-00447-0');
    expect(read({}, [...HEAD, ...BODY, ['https://doi.org/10.1234/s41598-019-1www.example.org/reports', 8, 40]]).doi).toBe('10.1234/s41598-019-1');
    expect(read({}, [...HEAD, ...BODY, ['Ruiz et al. eLife 2024;13:RP101163. DOI: https:// doi. org/ 10. 7554/ eLife. 101163', 8, 40]])).toMatchObject({ doi: '10.7554/elife.101163', venue: 'eLife', entryType: 'article', year: 2024 });
  });

  it('proposes nothing for a scan, and only offers what its file says (M52-01)', () => {
    expect(read({}, [])).toEqual({ title: null, titleSource: null, authors: [], authorsSource: null, doi: null, arxivId: null, year: null, venue: null, volume: null, number: null, pages: null, entryType: null, status: null, unsure: {} });
    expect(read({ Title: 'An Old Scan of Caches' }, [])).toMatchObject({ title: null, unsure: { title: 'An Old Scan of Caches' } });
    for (const Title of ['untitled', 'paper.pdf', 'Microsoft Word - draft7.docx', 'abc', '10.1234/x', 'acl_template_2024']) expect([Title, read({ Title }, []).title, read({ Title }, []).unsure.title]).toEqual([Title, null, undefined]);
  });

  it('takes a short title of the file where it is a line of the page, and not where it is only a word of it', () => {
    expect(read({ Title: 'Sieves' }, [['Sieves', 10, 720], ['Body.', 10, 700]])).toMatchObject({ title: 'Sieves', titleSource: 'info' });
    expect(read({ Title: 'Sieves' }, [['We study sieves of sand here', 10, 720], ['Body.', 10, 700]])).toMatchObject({ title: null, unsure: { title: 'Sieves' } });
  });

  it('takes a DOI of the file only where a page shows it, and otherwise offers it (M52-01)', () => {
    const xmp = (doi: string) => ({ xmp: { 'prism:doi': doi } });
    const printed: Line = ['https://doi.org/10.1234/caches.7', 8, 40];
    expect(read(xmp('10.1234/caches.7'), [...HEAD, ...BODY, printed])).toMatchObject({ doi: '10.1234/caches.7', unsure: {} });
    // The file came from a template, or was cut out of a volume: the page wins.
    expect(read(xmp('10.1234/other.paper'), [...HEAD, ...BODY, printed])).toMatchObject({ doi: '10.1234/caches.7', unsure: {} });
    expect(read(xmp('10.1234/caches'), [...HEAD, ...BODY, printed]).doi).toBe('10.1234/caches.7');
    for (const lines of [[], [...HEAD, ...BODY]]) expect(read(xmp('10.1234/other.paper'), lines as Line[])).toMatchObject({ doi: null, unsure: { doi: '10.1234/other.paper' } });
    // Cut by a line break it is shown all the same; as the beginning of a longer number it is not.
    expect(read(xmp('10.1234/caches.2024.07'), [...HEAD, ...BODY, ['https://doi.org/10.1234/', 8, 52], ['caches.2024.07', 8, 42]]).doi).toBe('10.1234/caches.2024.07');
    expect(read(xmp('10.1234/caches.1'), [...HEAD, ...BODY, ['see 10.1234/caches.12 for the data of an earlier study', 8, 40]]).doi).not.toBe('10.1234/caches.1');
  });

  it('offers a journal that only the file names, and takes neither its volume nor its year', () => {
    const xmp = { 'prism:publicationname': 'Journal of Synthetic Caches', 'prism:volume': '12', 'prism:coverdate': '2021-03-01' };
    expect(read({ xmp }, [...HEAD, ...BODY])).toMatchObject({ venue: null, volume: null, year: null, unsure: { venue: 'Journal of Synthetic Caches' } });
    expect(read({ xmp }, [['Journal of Synthetic Caches, volume 12, March 2021', 8, 770], ...HEAD, ...BODY])).toMatchObject({ venue: 'Journal of Synthetic Caches', volume: '12', year: 2021, unsure: {} });
    // The file and the page name different years: nobody can say which is right.
    expect(read({ xmp }, [...HEAD, ...BODY, ['© 2019 The Authors. Published online 4 May 2019', 8, 40]]).year).toBeNull();
  });

  it('offers a title that the file names and the page does not show, and does not take it', () => {
    const m = read({ Title: 'Something Else Entirely' }, BODY);
    expect(m).toMatchObject({ title: null, unsure: { title: 'Something Else Entirely' } });
  });

  it('takes the file’s title where the page shows it, whatever stands above, and completes a title in two sizes', () => {
    const top: Line[] = [['Journal of Synthetic Caches', 10, 770], ['Research Article', 10, 750]];
    expect(read({ Title: 'Learning Admission Policies for Edge Caches' }, [...top, ['LEARNING ADMISSION POLICIES', 18, 720], ['FOR EDGE CACHES', 14, 698], ...BODY])).toMatchObject({ title: 'Learning Admission Policies for Edge Caches', titleSource: 'info' });
    expect(read({}, [['On Caches at the Edge:', 18, 720], ['admission, eviction and load', 15, 698], ...BODY]).title).toBe('On Caches at the Edge: admission, eviction and load');
    expect(read({}, [['OPEN Learning Admission Policies', 18, 720, 40], ['for Edge Caches', 18, 698, 100], ...BODY]).title).toBe('Learning Admission Policies for Edge Caches');
  });

  it('takes the file’s title where the print lost a word of it, and not where the page says another', () => {
    const printed: Line[] = [['One-year changes in admission differ early cache stages of', 18, 720], ['the edge servers', 18, 698]];
    expect(read({ Title: 'One-year changes in admission differentiate early cache stages of the edge servers' }, [...printed, ...BODY])).toMatchObject({ title: 'One-year changes in admission differentiate early cache stages of the edge servers', titleSource: 'info' });
    expect(read({ Title: 'An earlier draft with quite another title on queues' }, [...printed, ...BODY]).title).toMatch(/^One-year changes/);
  });

  it('reads a manuscript of a word processor, in print of one size', () => {
    const m = read({}, [['Learning Admission Policies for Edge Caches', 10, 740], ['Ana Ruiz', 10, 718], ['1', 6, 722, 113], [', Jan Berg', 10, 718, 118], ['2', 6, 722, 170], ...BODY]);
    expect(m.title ?? m.unsure.title).toBe('Learning Admission Policies for Edge Caches');
  });

  it('passes over a sheet that says the paper was withdrawn and names its successor', () => {
    const sheet: Line[] = [['Withdrawn White Paper', 24, 700], ['The attached white paper has been withdrawn.', 12, 600], ['It has been superseded by the document identified below.', 12, 585], ['DOI https://doi.org/10.1234/newer.2', 12, 400]];
    expect(read({}, sheet, [...HEAD, ...BODY, ['https://doi.org/10.1234/older.1', 8, 40]])).toMatchObject({ title: 'Learning Admission Policies for Edge Caches', doi: '10.1234/older.1' });
  });

  it('begins on the second page after a sheet of an archive, and reads the journal of a deposited manuscript', () => {
    const sheet: Line[] = [['Since January 2020 we have created a resource centre with free information', 14, 600], ['and the publisher hereby grants permission to make all its COVID-19-related research available', 14, 580]];
    const more = Array.from({ length: 6 }, (_, i): Line => [`and ${BODY[1]![0]}`, 10, 200 - i * 12]);
    expect(read({}, sheet, [...HEAD, ...BODY, ...more]).title).toBe('Learning Admission Policies for Edge Caches');
    expect(read({}, [['Cache Technol (Berl). Author manuscript; available in PMC 2026 April 03.', 8, 760], ...HEAD, ...BODY])).toMatchObject({ venue: 'Cache Technol (Berl)', entryType: 'article' });
  });

  it('takes the DOI of the paper and not of a part of it, nor one that is cut off', () => {
    expect(read({}, [...HEAD, ...BODY, ['DOI: 10.7554/eLife.03197.001', 8, 40]]).doi).toBe('10.7554/elife.03197');
    expect(detectDoi('doi:10.1136/jech-')).toBeNull();
    expect(detectDoi('doi:10.1016/j.caches.2025.11.013.Author manuscript')).toBe('10.1016/j.caches.2025.11.013');
    expect(read({}, [...HEAD, ...BODY, ['Keywords and phrases database search, random vectors', 9, 120], ['Digital Object Identifier 10.4230/LIPIcs.ESA.2017.65', 9, 108]]).doi).toBe('10.4230/lipics.esa.2017.65');
  });

  it('reads a DOI beside the number of the page, and one at the end of a long citation', () => {
    expect(read({}, [...HEAD, ...BODY, ['doi:10.1234/caches-xl-2-179-2014', 8, 40], ['179', 8, 40, 500]]).doi).toBe('10.1234/caches-xl-2-179-2014');
    const long: Line[] = [['Citation: Ruiz A, Berg J, Zhou M, Novak P, Lind A, Moser K, Okafor C (2012) Learning Admission Policies', 8, 120], ['for Edge Caches with a Title that goes on over the whole of the line and further still, as they do. PLoS', 8, 110], ['ONE 7(11): e51062. doi:10.1371/journal.pone.0051062', 8, 100]];
    expect(read({}, [...HEAD, ...BODY, ...long])).toMatchObject({ doi: '10.1371/journal.pone.0051062', venue: 'PLOS ONE', year: 2012 });
  });

  it('never takes the day the file was made for the year', () => {
    expect(read({ CreationDate: 'D:20240102030405Z', ModDate: 'D:20250102030405Z' }, [...HEAD, ...BODY]).year).toBeNull();
  });
});

describe('citations as publishers print them', () => {
  const T: Line[] = [['Learning Admission Policies', 18, 700], ['Ana Ruiz and Jan Berg', 12, 676], ...BODY];
  it.each<[string, object]>([
    ['Archives of Caches (2026) 209:112', { venue: 'Archives of Caches', year: 2026, volume: '209', pages: '112' }],
    ['Biomolecular Caches Letters (2025) 19:267–273', { venue: 'Biomolecular Caches Letters', year: 2025, volume: '19', pages: '267-273' }],
    ['Molecular Caches (2019) 112(4), 1235–1252', { venue: 'Molecular Caches', year: 2019, volume: '112', number: '4', pages: '1235-1252' }],
    ['Sensors 2020, 20, 1', { venue: 'Sensors', year: 2020, volume: '20', pages: '1' }],
    ['Atmos. Chem. Phys., 20, 1–20, 2020', { venue: 'Atmos. Chem. Phys', year: 2020, volume: '20', pages: '1-20' }],
    ['Journal of Public Caches | Vol. 48, No. 3, pp. 644–651 | https://doi.org/10.1234/x | June 16, 2026', { venue: 'Journal of Public Caches', year: 2026, volume: '48', number: '3', pages: '644-651' }],
    ['Journal of Heredity, 2021, 174–183', { venue: 'Journal of Heredity', year: 2021, pages: '174-183' }],
    ['© 2019 The Authors. Mind, Cache, and Education published by Example Society', { venue: 'Mind, Cache, and Education', year: 2019 }],
  ])('%s', (line, want) => {
    expect(read({}, [[line, 8, 760], ...T])).toMatchObject({ ...want, entryType: 'article' });
  });

  it('is not fooled by other numbers, and a paper under review has no venue', () => {
    expect(read({}, [['Department of Caches, 2021, 174–183', 8, 760], ...T]).venue).toBeNull();
    expect(read({}, [['Under review as a conference paper at ICLR 2025', 8, 760], ...T])).toMatchObject({ venue: null, entryType: 'misc', status: 'under-review' });
  });
});

describe('names', () => {
  const by = (line: string, o: Embedded = {}) => names(read(o, [['Learning Admission Policies', 18, 700], [line, 12, 676], ...BODY]));
  it.each([
    ['Ana Ruiz1, Jan Berg2,* and Li Wei1,2', ['Ana Ruiz', 'Jan Berg', 'Li Wei']],
    ['Van Giap Vu, PhD, Thi Linh Tran, MMed and Dao Quang Do, BPT', ['Van Giap Vu', 'Thi Linh Tran', 'Dao Quang Do']],
    ['José Ñúñez-García & Łukasz Żółć', ['José Ñúñez-García', 'Łukasz Żółć']],
    ['Anja Reinst€adler and Juan de la Cruz Jr.', ['Anja Reinstädler', 'Juan de la Cruz Jr.']],
    ['Renata Beltr~ao, M\u0013arcia Pinto and Joseph Ben‑Sheetrit', ['Renata Beltrão', 'Márcia Pinto', 'Joseph Ben-Sheetrit']],
    ['KaoriYunoki1,YasushiTamura2 and Toshiya Endo1,2', ['Kaori Yunoki', 'Yasushi Tamura', 'Toshiya Endo']],
    ['Ziyang Ma, Md Hossain and Jun MA', ['Ziyang Ma', 'Md Hossain', 'Jun MA']],
    ['Wei DaiID1, Lin ZhouID2', ['Wei Dai', 'Lin Zhou']],
    ['Anne- Marie Lind1, JanBerg2, Je-YeonYun3 and Ana Ruiz1', ['Anne-Marie Lind', 'Jan Berg', 'Je-Yeon Yun', 'Ana Ruiz']],
    ['Ana Ruiz, Member, IEEE, Jan Berg, Senior Member, IEEE', ['Ana Ruiz', 'Jan Berg']],
    ['Ana Ruiz and Jan Berg for the Synthetic Caches Group', ['Ana Ruiz', 'Jan Berg']],
    ['Ana Ruiz PhD, Professor1 | Jan Berg MSc, Research Coordinator2 | Mei Zhou Patient Partner3', ['Ana Ruiz', 'Jan Berg', 'Mei Zhou']],
    ['Ana Ruiz, PhD candidate', ['Ana Ruiz']],
    ['C. RUIZ AND J. S. BERG', ['C. Ruiz', 'J. S. Berg']],
    ['Jonas Mu¨ller, Ana Ve´lez and Petr Novacˇek', ['Jonas Müller', 'Ana Vélez', 'Petr Novaček']],
    ['J. K. O’Neill, D’Arcy Smith', ['J. K. O’Neill', 'D’Arcy Smith']],
  ])('%s', (line, want) => { expect(by(line)).toEqual(want); });

  it('only offers a list that is cut off or that it cannot read whole', () => {
    expect(read({}, [['Learning Admission Policies', 18, 700], ['Ana Ruiz, Jan Berg,', 12, 676], ...BODY])).toMatchObject({ authors: [], unsure: { authors: [{ family: 'Ruiz' }, { family: 'Berg' }] } });
  });

  it('does not take part of an institution for a person, and finds people below the institution of the first', () => {
    const m = read({}, [['Learning Admission Policies', 18, 700], ['Ana Ruiz, Jan Berg', 12, 676], ['Research Center for Social Computing and Information Retrieval', 12, 662], ['Mei Zhou, Petr Novak', 12, 640], ...BODY]);
    expect(names(m)).toEqual(['Ana Ruiz', 'Jan Berg', 'Mei Zhou', 'Petr Novak']);
  });

  it('reads names at the margin with their addresses beside them, and one below the other', () => {
    const title: Line = ['Learning Policies', 18, 700, 220];
    const beside = read({}, [title, ['Ana Ruiz', 10, 660], ['ana@example.org', 10, 660, 400], ['Jan E. Berg', 10.9, 645], ['jan@example.org', 10, 645, 400], ['Department of Statistics', 10, 630], ...BODY]);
    expect(names({ authors: beside.authors.length ? beside.authors : (beside.unsure.authors ?? []) })).toEqual(['Ana Ruiz', 'Jan E. Berg']);
    expect(names(read({}, [['Learning Admission Policies', 18, 700], ['Ana Ruiz', 12, 676], ['Jan Berg', 12, 660], ['Mei Zhou', 12, 644], ['Petr Novak', 12, 628], ...BODY]))).toEqual(['Ana Ruiz', 'Jan Berg', 'Mei Zhou', 'Petr Novak']);
  });

  it('ends a list at an institution after a comma, joins an initial to its name in the next line, and divides nobody it cannot', () => {
    const below = (...rows: Line[]) => read({}, [['Learning Admission Policies', 18, 700], ...rows, ...BODY]);
    expect(names(below(['Ana Ruiz, Jan Berg, Mei Zhou,', 12, 676], ['Example Translation Service Center, Utrecht', 12, 662]))).toEqual(['Ana Ruiz', 'Jan Berg', 'Mei Zhou']);
    expect(names(below(['Ana Ruiz, Jan Berg, W.', 12, 676], ['Zhou and Petr Novak', 12, 662]))).toEqual(['Ana Ruiz', 'Jan Berg', 'W. Zhou', 'Petr Novak']);
    expect(below(['Cristina Example-Bonet Roman Sample Kowalski, Jan Berg', 12, 676]).authors).toEqual([]);
  });

  it('takes a second row of people for people, and a short title above a certain list of them', () => {
    const rows: Line[] = [['Cache 7B', 17, 700], ['Ana Ruiz, Jan Berg, Mei Zhou,', 10, 660], ['Petr Novak', 10, 649]];
    expect(read({}, [...rows, ...BODY])).toMatchObject({ title: 'Cache 7B' });
    const beside = (names: string[], y: number): Line[] => names.map((n, i) => [n, 10, y, 80 + i * 110]);
    const two = read({}, [['Learning Admission Policies', 18, 700], ...beside(['Ana Ruiz', 'Jan Berg', 'Mei Zhou'], 660), ...beside(['Petr Novak', 'Ida Holm', 'Lea Marchetti'], 642), ['Example Research, Brain Team', 10, 624, 190], ...BODY]);
    expect(names(two)).toEqual(['Ana Ruiz', 'Jan Berg', 'Mei Zhou', 'Petr Novak', 'Ida Holm', 'Lea Marchetti']);
    expect(read({}, [['Cache 7B', 17, 700], ...BODY])).toMatchObject({ title: null, unsure: { title: 'Cache 7B' } });
  });

  it('goes on below a row of addresses, and offers only what a page with people left out shows', () => {
    const people = [['Ana Ruiz', 12, 676, 72], ['Jan Berg', 12, 676, 250], ['Mei Zhou', 12, 676, 430], ['ana.ruiz@mail.example.org', 10, 662, 72], ['jan.berg@mail.example.org', 10, 662, 250], ['mei.zhou@mail.example.org', 10, 662, 430], ['Petr Novak', 12, 640, 72]] as Line[];
    expect(names(read({}, [['Learning Admission Policies', 18, 700], ...people, ...BODY]))).toEqual(['Ana Ruiz', 'Jan Berg', 'Mei Zhou', 'Petr Novak']);
    expect(read({}, [['Learning Admission Policies', 18, 700], ['Ana Ruiz, Jan Berg, ..., Mei Zhou, Petr Novak', 12, 676], ...BODY]).authors).toEqual([]);
  });

  it('does not take institutions, places or headings for people', () => {
    for (const line of ['Example University', 'Department of Computer Science', 'Utrecht, The Netherlands', 'Research Article', 'Open Access']) expect([line, by(line)]).toEqual([line, []]);
  });
});

describe('putting what was read on a paper', () => {
  const w = (o: Partial<Work> = {}) => ({ id: 'w1', title: 'scan 0001', authors: [], venue: '', year: null, entryType: 'misc', status: 'unknown', citationKey: '', tags: [], importedFrom: 'pdf', metadataReview: 'file-name', ...o }) as unknown as Work;
  const m = read({}, [['Journal of Synthetic Caches (2024) 12:34–56', 8, 760], ['Learning Admission Policies', 18, 700], ['Ana Ruiz and Jan Berg', 12, 676], ...BODY, ['https://doi.org/10.1234/caches.7', 8, 40]]);

  it('fills in an unchecked paper, as read from the PDF, and only suggests the status', () => {
    const next = applyDetected(w(), m, '');
    expect(next).toMatchObject({ title: 'Learning Admission Policies', year: 2024, venue: 'Journal of Synthetic Caches', volume: '12', pages: '34-56', entryType: 'article', doi: '10.1234/caches.7', metadataReview: 'pdf', citationKey: '' });
    expect(next).toMatchObject({ status: 'published' });
    expect(next.statusConfirmed).toBeUndefined();
  });

  it('never changes a checked paper, for which it makes proposals', () => {
    const mine = w({ metadataReview: undefined, title: 'My own title', year: 2023, authors: [{ given: 'Ana', family: 'Ruiz' }, { given: 'Jan', family: 'Berg' }] });
    expect(applyDetected(mine, m, '')).toBe(mine);
    const p = proposalsFor(mine, m);
    expect(p.map((x) => [x.field, x.fills])).toEqual([['title', false], ['year', false], ['venue', true], ['volume', true], ['pages', true], ['doi', true], ['entryType', true]]);
    expect(proposalsFor({ ...mine, title: 'LEARNING admission policies', year: 2024, venue: m.venue!, volume: '12', pages: '34–56', doi: m.doi!, entryType: 'article' }, m)).toEqual([]);
  });

  it('removes an identifier that an earlier version took from the page and that is not the paper’s own (M52-06)', () => {
    const none = read({}, [['Learning Admission Policies', 18, 700], ...BODY]);
    const front = 'Our data are at Zenodo, 10.5281/zenodo.77. See arXiv:2301.00001 for an earlier study.';
    const old = (o: Partial<Work>) => applyDetected(w({ metadataReview: 'pdf', ...o }), none, front);
    expect(old({ doi: '10.5281/zenodo.77', arxiv: '2301.00001' })).not.toHaveProperty('doi');
    expect(old({ arxiv: '2301.00001' })).not.toHaveProperty('arxiv');
    // One from a bibliography, or of a paper that did not come from a PDF, stays.
    expect(old({ doi: '10.1234/caches.7' }).doi).toBe('10.1234/caches.7');
    expect(old({ doi: '10.5281/zenodo.77', importedFrom: 'bibtex' }).doi).toBe('10.5281/zenodo.77');
  });

  it('offers what only the file says, as unsure', () => {
    const only = read({ xmp: { 'prism:doi': '10.1234/caches.7', 'prism:publicationname': 'Journal of Synthetic Caches' } }, []);
    expect(proposalsFor(w({ metadataReview: undefined, entryType: 'article' }), only).map((x) => [x.field, x.value, x.sure])).toEqual([['venue', 'Journal of Synthetic Caches', false], ['doi', '10.1234/caches.7', false]]);
  });

  it('removes an author of an earlier version that no page shows, and keeps one that a page shows', () => {
    const none = read({}, [['Learning Admission Policies', 18, 700], ...BODY]);
    const old = (given: string, family: string) => w({ metadataReview: 'pdf', authors: [{ given, family }] });
    expect(applyDetected(old('Windows', 'User'), none, 'Learning Admission Policies').authors).toEqual([]);
    expect(applyDetected(old('Ana', 'Ruiz'), none, 'Learning Admission Policies by Ana Ruiz').authors).toHaveLength(1);
    expect(applyDetected({ ...old('Windows', 'User'), importedFrom: 'zotero' } as Work, none, 'Learning').authors).toHaveLength(1);
  });
});

describe('templates, drafts, labels and workshops (Run 4 W1)', () => {
  const TITLE: Line[] = [['Learning Admission Policies for Edge Caches', 18, 720], ['Ana Ruiz, Jan Berg and Mei Zhou', 12, 690], ['Example University', 10, 676]];
  const ACM_FOOT: Line[] = [['Conference acronym ’XX, June 03–05, 2018, Woodstock, NY', 7, 70], ['© 2018 Copyright held by the owner/author(s). Publication rights licensed to ACM.', 7, 60], ['ACM ISBN 978-1-4503-XXXX-X/18/06', 7, 50], ['https://doi.org/XXXXXXX.XXXXXXX', 7, 40]];

  it('takes no sample author of the IEEE template, alone or in a block of two, and says why (review R4-1b-02)', () => {
    for (const block of [[['1st Given Name Surname', 11, 690]], [['1st Given Name Surname', 11, 690], ['2nd Given Name Surname', 11, 676]]] as Line[][]) {
      const m = read({}, [['Learning Admission Policies for Edge Caches', 18, 720], ...block, ['dept. name of organization (of Aff.)', 9, 662], ...BODY]);
      expect(names(m).join('; ')).not.toMatch(/given name|surname/i);
      expect((m.unsure.authors ?? []).map((a) => `${a.given} ${a.family}`).join('; ')).not.toMatch(/given name|surname/i);
      expect(m.title).toBe('Learning Admission Policies for Edge Caches');
    }
    const m = read({ info: { Author: 'First Author', Title: 'Paper Title (use style: paper title)' } }, [['Learning Admission Policies for Edge Caches', 18, 720], ['Ana Ruiz', 11, 690], ...BODY]);
    expect(names(m).join('; ')).not.toMatch(/first author/i);
  });

  it('takes no sample title of the IEEE template as the title, and says why', () => {
    const m = read({}, [['Paper Title (use style: paper title)', 18, 720], ['Ana Ruiz, Jan Berg and Mei Zhou', 12, 690], ...BODY]);
    expect(m.title ?? '').not.toMatch(/use style/);
    expect(m.unsure.title ?? '').not.toMatch(/use style/);
    expect(m.placeholders?.find((p) => p.field === 'title')?.reason).toMatch(/IEEE template’s sample title/);
  });

  it('takes no year 2018, no Woodstock venue and no masked DOI from an acmart page that kept the samples', () => {
    const m = read({}, [...TITLE, ...BODY, ...ACM_FOOT]);
    expect(m.year).toBeNull();
    expect(m.doi).toBeNull();
    expect(m.venue ?? '').not.toMatch(/Woodstock|acronym/i);
    expect(m.placeholders?.map((p) => p.reason).join(' ')).toMatch(/acmart/);
  });

  it('lists each left-out sample line under what it stands for: a DOI line as the DOI, an ISBN line as the ISBN (review R4-1b-06)', () => {
    const m = read({}, [...TITLE, ...BODY, ...ACM_FOOT]);
    const under = (text: RegExp) => m.placeholders?.find((p) => text.test(p.value))?.field;
    expect(under(/doi\.org\/XXXX/)).toBe('doi');
    expect(under(/ISBN 978-1-4503-XXXX/)).toBe('isbn');
    expect(under(/Woodstock/)).toBe('venue');
  });

  it('never takes a volume YYYY or X from the file or the page (PoPETs template)', () => {
    const m = read({ xmp: { 'prism:volume': 'YYYY', 'prism:number': 'X', 'prism:publicationname': 'Proceedings on Privacy Enhancing Technologies' } },
      [['Proceedings on Privacy Enhancing Technologies YYYY(X), 1–18', 8, 770], ...TITLE, ...BODY]);
    expect(m.volume).toBeNull();
    expect(m.number).toBeNull();
    expect(m.placeholders?.some((p) => p.value === 'YYYY')).toBe(true);
  });

  it('marks a published paper as under review only from its frame, never from a sentence of its text', () => {
    const body: Line[] = BODY.map(([t, ...r], i): Line => [i === 4 ? 'The earlier design was submitted to the standards body in 2019 and adopted.' : t, ...r]);
    const m = read({}, [...TITLE, ...body, ['Journal of Synthetic Caches 12 (2024) 100–120', 8, 40], ['https://doi.org/10.1234/caches.7', 8, 30]]);
    expect(m.status).toBe('published');
    // The same phrase in the frame (the foot of the first page) still makes a draft.
    expect(read({}, [...TITLE, ...BODY, ['Submitted to the Journal of Synthetic Caches. Do not distribute.', 8, 40]]).status).toBe('under-review');
  });

  it('keeps an acmart review copy that still carries the template DOI and venue under review', () => {
    const m = read({}, [['Learning Admission Policies for Edge Caches', 18, 720], ['Anonymous Author(s)', 12, 690], ['Submission Id: 123', 10, 676], ...BODY, ...ACM_FOOT]);
    expect(m.status).toBe('under-review');
    expect(m.authors).toEqual([]);
    expect(m.unsure.authors ?? []).toEqual([]);
  });

  it('keeps a review copy with a real venue line and the older acmart sample DOI under review (review R4-1-08)', () => {
    const m = read({}, [['Learning Admission Policies for Edge Caches', 18, 720], ['Anonymous Author(s)', 12, 690], ...BODY,
      ['SIGCOMM ’26, August 2026, Example City', 7, 70], ['ACM ISBN 978-1-4503-9999-9/18/06', 7, 50], ['https://doi.org/10.1145/1122445.1122456', 7, 40]]);
    expect(m.doi).toBeNull();
    expect(m.status).toBe('under-review');
    expect(m.year).not.toBe(2018);
  });

  it('reads the year of the ACM Reference Format also after an author’s initial (review R4-1-12)', () => {
    const m = read({}, [...TITLE, ...BODY.slice(0, 10),
      ['ACM Reference Format:', 9, 400], ['Ana B. Ruiz, Jan Berg, and Mei Zhou. 2025. Learning Admission Policies for Edge Caches. In Proceedings of the', 9, 388],
      ['Conference on Synthetic Caches (SynC ’25). ACM, New York, NY, USA, 8 pages.', 9, 376]]);
    expect(m.year).toBe(2025);
  });

  it('types a journal named “Proceedings of …” as a journal article where its file says journal (review R4-1-12)', () => {
    const m = read({ xmp: { 'prism:publicationname': 'Proceedings of the Synthetic Society A', 'prism:aggregationtype': 'journal', 'prism:volume': '1' } }, [...TITLE, ...BODY]);
    expect(m.entryType).toBe('article');
  });

  it.each(['Submission Id: 123', 'Paper #42', 'Anonymous Author(s)'])('never takes the label “%s” for an author', (label) => {
    const m = read({}, [['Learning Admission Policies for Edge Caches', 18, 720], [label, 12, 690], ...BODY]);
    expect([...m.authors, ...(m.unsure.authors ?? [])].map((a) => `${a.given} ${a.family}`).join(';')).not.toMatch(/Submission|Paper|Anonymous|Id\b/);
  });

  it('reads the venue of the ACM Reference Format wherever “In” stands, and a workshop is a conference paper', () => {
    const m = read({}, [...TITLE, ...BODY.slice(0, 10),
      ['ACM Reference Format:', 9, 400], ['Ana Ruiz, Jan Berg, and Mei Zhou. 2026. Learning Admission Policies for Edge Caches. In The 25th ACM', 9, 388],
      ['Workshop on Hot Topics in Networks (HotNets ’26), November 17–18, 2026, Example City, Country. ACM, New York, NY, USA, 8 pages.', 9, 376],
      ['https://doi.org/10.5555/3847290.1', 9, 364]]);
    expect(m).toMatchObject({ venue: 'The 25th ACM Workshop on Hot Topics in Networks (HotNets ’26)', entryType: 'inproceedings', volume: null, year: 2026, status: 'published' });
  });

  it('types a workshop named in the file’s metadata as a conference paper, not a journal article', () => {
    const m = read({ xmp: { 'prism:publicationname': 'Workshop on Synthetic Caches', 'prism:aggregationtype': 'book', 'prism:volume': '1' } }, [...TITLE, ...BODY, ['Workshop on Synthetic Caches, 2026', 8, 40]]);
    expect(m.entryType).toBe('inproceedings');
    expect(m.volume).toBeNull();
  });
});
