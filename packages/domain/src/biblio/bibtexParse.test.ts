import type { Work } from '../types';
import { exportBib } from './bibtex';
import { parseBibtex, parseNames, texToText } from './bibtexParse';

describe('parseBibtex (REQ-LIB-02, TC-LIB-03)', () => {
  it('imports valid entries with @string, concatenation, month macros, quotes and parentheses', () => {
    const r = parseBibtex(String.raw`
This text outside entries is a comment, and so is an @ sign in it.
@string{jsl = "Journal of Synthetic Learning"}
@comment{ @article{ignored, title={Not imported}} }
@preamble{ "\newcommand{\noop}[1]{}" }
@article{ruiz2023graph,
  author = {Ruiz, Ana and van der Berg, Jan},
  title = {Spectral Methods for {DNA}},
  journal = jsl # " (Series B)",
  year = 2023, month = mar,
  volume = "12", pages = {1--20},
  doi = {https://doi.org/10.1234/ABC.def},
  keywords = {graphs; spectral methods},
}
@inproceedings(lee2022, title = "Second {"}Paper{"}", author = {Lee, K.}, booktitle = {Proc. of Synthetic Conf.}, year = {2022})
`);
    expect(r.errors).toEqual([]);
    expect(r.records).toHaveLength(2);
    const [a, b] = r.records;
    expect(a).toMatchObject({
      entryType: 'article', citationKey: 'ruiz2023graph', title: 'Spectral Methods for DNA', venue: 'Journal of Synthetic Learning (Series B)',
      year: 2023, volume: '12', pages: '1–20', doi: '10.1234/ABC.def', tags: ['graphs', 'spectral methods'], status: 'unknown',
      authors: [{ given: 'Ana', family: 'Ruiz' }, { given: 'Jan', family: 'van der Berg' }],
    });
    // Case is never changed: the proceedings title keeps its capitals.
    expect(b).toMatchObject({ entryType: 'inproceedings', citationKey: 'lee2022', title: 'Second "Paper"', venue: 'Proc. of Synthetic Conf.', year: 2022 });
  });

  it('skips a malformed entry, names it, and imports the entries after it', () => {
    const r = parseBibtex([
      '@article{good1, title={First}, year=2020}',
      '@misc{broken2024,',
      '  title = {Unclosed brace,',
      '  year = 2024',
      '}',
      '@inproceedings{good2, title={Second}, year={2022}}',
      '@article{nocomma title={x}}',
      '@article{badfield, title={x}, = {y}}',
      '@article{undefined, journal = nosuchmacro, title={x}}',
      '@article{good3, title={Third}, year=2023}',
    ].join('\n'));
    expect(r.records.map((x) => x.citationKey)).toEqual(['good1', 'good2', 'undefined', 'good3']);
    expect(r.errors.map((e) => [e.key, e.line])).toEqual([['broken2024', 2], ['nocomma', 7], ['badfield', 8]]);
    expect(r.errors[0]!.message).toMatch(/not closed before the next entry/);
  });

  it('reads an undefined abbreviation as empty, as BibTeX does, and names it in a warning (review M5-04)', () => {
    const r = parseBibtex('@string{pre = "Proc. " # nosuch}\n@article{a, journal = IEEE_J_PAMI, title = {T} # sfx, year = 2020, doi = {10.1/x}}\n@article{b, journal = pre # {Conf}, title={U}}');
    expect(r.errors).toEqual([]);
    expect(r.records.map((x) => [x.citationKey, x.venue, x.title, x.doi ?? ''])).toEqual([['a', '', 'T', '10.1/x'], ['b', 'Proc. Conf', 'U', '']]);
    expect(r.warnings).toContain('Entry “a” uses “IEEE_J_PAMI”, “sfx”, which are not defined in the file; they were left out. Add the @string definitions, or correct the details after importing.');
    expect(r.warnings.some((w) => w.includes('@string “pre” on line 1') && w.includes('“nosuch”'))).toBe(true);
  });

  it('never takes a value from Object.prototype for entry types, states or commands (review M5-01)', () => {
    const r = parseBibtex([
      '@constructor{c1, title={One}}',
      '@__proto__{c2, title={Two}}',
      '@toString{c3, title={Three}}',
      '@article{p1, title={Four}, pubstate={__proto__}}',
      '@article{p2, title={Five}, pubstate={constructor}}',
      String.raw`@article{t1, title={\constructor \toString \valueOf \hasOwnProperty x}}`,
      '@article{ok, title={Valid}, year=2021}',
    ].join('\n'));
    expect(r.errors).toEqual([]);
    expect(r.records.map((x) => [x.citationKey, x.entryType, x.status])).toEqual([['c1', 'misc', 'unknown'], ['c2', 'misc', 'unknown'], ['c3', 'misc', 'unknown'], ['p1', 'article', 'unknown'], ['p2', 'article', 'unknown'], ['t1', 'article', 'unknown'], ['ok', 'article', 'unknown']]);
    for (const x of r.records) for (const v of Object.values(x)) if (typeof v !== 'string') expect(typeof v === 'number' || v === null || Array.isArray(v)).toBe(true);
    expect(r.records[5]!.title).toBe(String.raw`\constructor\toString\valueOf\hasOwnProperty x`);
    expect(r.records[5]!.title).not.toMatch(/function|native code|\[object/);
  });

  it('bounds expanded values, nesting and the work per name (review M5-03)', () => {
    // Twelve doublings of 1,000 characters: 4 MB, refused with a named error, beside an entry that still imports.
    let chain = '@string{s0 = "' + 'x'.repeat(1000) + '"}\n';
    for (let k = 1; k <= 12; k++) chain += `@string{s${k} = s${k - 1} # s${k - 1}}\n`;
    const exploded = parseBibtex(`${chain}@article{big, title = s12}\n@article{fine, title={Fine}}`);
    expect(exploded.records.map((x) => x.citationKey)).toEqual(['fine']);
    expect(exploded.errors.some((e) => /longer than 1 MB/.test(e.message))).toBe(true);

    const t0 = Date.now();
    const deep = parseBibtex(`@article{deep, title={${'\\emph{'.repeat(50_000)}core${'}'.repeat(50_000)}}}`);
    expect(deep.errors).toEqual([]);
    expect(deep.records[0]!.title).toBe('core');
    const spaces = parseBibtex(`@article{sp, title={S}, author={Ruiz, Ana${' '.repeat(900_000)}and Berg, Jan}}`);
    expect(spaces.records[0]!.authors.map((a) => a.family)).toEqual(['Ruiz', 'Berg']);
    expect(parseBibtex(`@article{huge, title={${'x'.repeat(2 * 2 ** 20)}}}`).errors).toEqual([{ key: 'huge', line: 1, message: 'a value is longer than 1 MB (abbreviations expanded)' }]);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });


  it('reports the end of the file inside an entry, a duplicate key and a repeated field', () => {
    const r = parseBibtex('@article{a, title={One}, title={Two}, year=2020}\n@article{a, title={Again}}\n@article{z, title={Unfinished');
    expect(r.records).toHaveLength(1);
    expect(r.records[0]!.title).toBe('One');
    expect(r.warnings.some((w) => w.includes('“a”') && w.includes('“title” twice'))).toBe(true);
    expect(r.errors).toEqual([
      { key: 'z', line: 3, message: 'a brace is not closed before the end of the file' },
      { key: 'a', line: 2, message: 'the key is also used by the entry on line 1; only the first was imported' },
    ]);
  });

  it('maps entry types, those it has no type for to miscellaneous with a warning, and reads venues per type', () => {
    const r = parseBibtex(String.raw`
@book{b1, title={A Book}, publisher={Synthetic Press}, author={Doe, J.}, year=2001}
@phdthesis{t1, title={A Thesis}, school={Example University}, author={Roe, R.}, year=2010}
@techreport{r1, title={A Report}, institution={Example Lab}, author={Poe, P.}, year=2011}
@patent{p1, title={A Patent}, year=2002}
@online{o1, title={A Page}, url={https://example.org/a_b%20c~d}, date={2024-05-01}}`);
    expect(r.records.map((x) => [x.entryType, x.venue, x.year])).toEqual([['book', '', 2001], ['phdthesis', 'Example University', 2010], ['techreport', 'Example Lab', 2011], ['misc', '', 2002], ['misc', '', 2024]]);
    expect(r.records[0]!.publisher).toBe('Synthetic Press');
    expect(r.records[4]!.url).toBe('https://example.org/a_b%20c~d');
    expect(r.warnings).toEqual(['Entry “p1” is a @patent; it was imported as a miscellaneous entry.']);
  });

  it('reads arXiv identifiers and the status ResearchBase writes, and never invents one', () => {
    const r = parseBibtex(String.raw`
@article{p1, title={P}, eprint={2301.01234}, archivePrefix={arXiv}, year=2023}
@article{p2, title={P}, eprint={2301.05555}, eprinttype={arxiv}, pubstate={prepublished}}
@article{p3, title={P}, doi={10.48550/arXiv.2302.00001}, note={To appear}}
@article{p4, title={P}, note={Under review}}
@unpublished{p5, title={P}, note={Unpublished manuscript}}
@article{p6, title={P}, pubstate={forthcoming}}
@article{p7, title={P}, journal={J}, year=2020, note={Some other note}}`);
    expect(r.records.map((x) => [x.arxiv ?? null, x.status])).toEqual([
      ['2301.01234', 'unknown'], ['2301.05555', 'preprint'], ['2302.00001', 'accepted'], [null, 'under-review'], [null, 'unpublished'], [null, 'accepted'], [null, 'unknown'],
    ]);
    expect(r.records[2]!.doi).toBe('10.48550/arXiv.2302.00001');
    expect(r.records[6]!.year).toBe(2020);
  });

  it('keeps a key BibTeX cannot use exactly as written, with a warning', () => {
    const r = parseBibtex('@article{Müller:2020#1, title={X}}');
    expect(r.records[0]!.citationKey).toBe('Müller:2020#1');
    expect(r.warnings[0]).toMatch(/cannot use; it was kept as written/);
  });

  it('round-trips what ResearchBase exports, in both dialects', () => {
    const works = [
      { id: 'w1', entryType: 'article', title: 'Spectral {DNA} & Graphs: 50% of $x_1$ ~ costs', authors: [{ given: 'Seán', family: "O'Brien" }, { given: 'Jan', family: 'van der Berg' }, { given: '', family: 'Acme Research Group', corporate: true }], year: 2023, venue: 'Journal of Synthetic Learning', volume: '12', pages: '1-20', doi: '10.1234/x_y', arxiv: '2301.01234', abstract: '', citationKey: 'obrien2023spectral', keyAliases: [], status: 'preprint', tags: [] },
      { id: 'w2', entryType: 'inproceedings', title: 'Müller’s Théorie — über Æther', authors: [{ given: 'Hans', family: 'Müller' }, { given: 'Ayşe', family: 'Çelik' }], year: 2021, venue: 'Proc. of Synthetic Conf.', abstract: '', citationKey: 'muller2021', keyAliases: [], status: 'accepted', tags: [] },
    ] as unknown as Work[];
    for (const dialect of ['bibtex', 'biblatex'] as const) {
      const r = parseBibtex(exportBib(works, dialect).text);
      expect(r.errors).toEqual([]);
      const byKey = new Map(r.records.map((x) => [x.citationKey, x]));
      const a = byKey.get('obrien2023spectral')!;
      expect(a.title).toBe('Spectral {DNA} & Graphs: 50% of $x_1$ ~ costs');
      expect(a.authors).toEqual(works[0]!.authors);
      expect([a.venue, a.year, a.volume, a.pages, a.doi, a.arxiv, a.status]).toEqual(['Journal of Synthetic Learning', 2023, '12', '1–20', '10.1234/x_y', '2301.01234', 'preprint']);
      const b = byKey.get('muller2021')!;
      expect([b.title, b.venue, b.status]).toEqual(['Müller’s Théorie — über Æther', 'Proc. of Synthetic Conf.', 'accepted']);
      expect(b.authors).toEqual(works[1]!.authors);
    }
  });

  it('treats hostile content as text: no command is run, nothing is read, the output is plain text', () => {
    const r = parseBibtex(String.raw`@article{h, title={\input{/etc/passwd} <script>alert(1)</script> \write18{rm -rf /} \csname x\endcsname}, abstract={\def\x{y}\x}}`);
    expect(r.records[0]!.title).toBe('\\input /etc/passwd <script>alert(1)</script> \\write18rm -rf / \\csname x\\endcsname');
    expect(r.warnings.some((w) => w.includes('\\input') && w.includes('\\write'))).toBe(true);
  });

  it('never throws on malformed or random input, and refuses a file over the size limit', () => {
    const inputs = ['@', '@article{', '@article{x, title={' + '{'.repeat(50_000), '}'.repeat(10_000), '\u0000\uffff@book{y,title="a"b"}', '@string{a=a#a#a}@article{z,title=a}', '@article{x,title=' + '"'.repeat(1001) + '}',
      String.fromCharCode(...Array.from({ length: 5000 }, (_, i) => ((i * 7919) % 65000) + 1))];
    for (const s of inputs) expect(() => parseBibtex(s)).not.toThrow();
    expect(parseBibtex('@article{a,title={x}}'.padEnd(50 * 2 ** 20 + 1, ' ')).errors[0]!.message).toMatch(/larger than 50 MB/);
  });

  it('reads 5,000 entries in time that grows linearly with the file', () => {
    const file = (n: number) => {
      let big = '';
      for (let i = 0; i < n; i++) big += `@article{k${i}, title={Paper {${i}} on Th\\'eorie of Graphs}, author={Author${i % 300}, A. and Second, B.}, journal={Journal ${i % 40}}, year=${1990 + (i % 35)}, doi={10.1/${i}}, abstract={${'word '.repeat(150)}}}\n`;
      return big;
    };
    // The fastest of three runs, so a busy machine does not decide the result (review M5-09).
    const time = (text: string) => Math.min(...[0, 1, 2].map(() => { const t0 = Date.now(); parseBibtex(text); return Date.now() - t0; }));
    const small = file(1000);
    const big = file(5000);
    const r = parseBibtex(big);
    expect(r.records).toHaveLength(5000);
    expect(r.records[4999]!.title).toBe('Paper 4999 on Théorie of Graphs');
    const [ts, tb] = [time(small), time(big)];
    // Five times the entries: linear is about 5×; quadratic would be about 25×.
    expect(tb).toBeLessThan(Math.max(12 * ts, 50));
    expect(tb).toBeLessThan(5000);
  });
});

describe('the expansion budget of a file (review M6-02)', () => {
  it('stops a small file whose abbreviations would expand to gigabytes, quickly and with a named error', () => {
    // s10 is 1,024,000 characters, just under the cap on one value; each entry uses it in four fields.
    const chain = ['@string{s0 = "' + 'x'.repeat(1000) + '"}'];
    for (let k = 1; k <= 10; k++) chain.push(`@string{s${k} = s${k - 1} # s${k - 1}}`);
    const entries = Array.from({ length: 2000 }, (_, k) => `@article{k${k}, title = s10, abstract = s10, journal = s10, keywords = s10, year = 2020}`);
    const file = [...chain, ...entries].join('\n');
    expect(file.length).toBeLessThan(200_000);
    const t0 = Date.now();
    const r = parseBibtex(file);
    expect(Date.now() - t0).toBeLessThan(10_000);
    // About 2 MB for the chain, 4 MB for each entry: three entries fit in 16 MB, the rest are refused by name.
    expect(r.records.length).toBe(3);
    expect(r.errors).toHaveLength(1997);
    expect(r.errors[0]!.message).toMatch(/abbreviations expand the file past 16 MB/);
    // An entry without abbreviations after the budget is spent still comes in.
    const later = parseBibtex(file + '\n@misc{plain, title = {Plain}, year = 2021}');
    expect(later.records.map((x) => x.citationKey)).toContain('plain');
  });
});

describe('texToText', () => {
  it('puts an accent over \\i and \\j on the dotted letter, so the text is the composed character (review M5-02)', () => {
    const cps = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16));
    expect(texToText(String.raw`Garc{\'\i}a`)).toBe('García');
    expect(cps(texToText(String.raw`Garc{\'\i}a`))).toEqual(cps('Garc\u00eda'));
    expect(texToText(String.raw`Mart{\'{\i}}n na{\"\i}ve \^{\j} \`\i \^\i`)).toBe('Martín naïve ĵ ì î');
    expect(texToText(String.raw`\i\j`)).toBe('ıȷ');
  });

  it('keeps a star after a symbol and drops it after a starred command (review M5-10)', () => {
    expect(texToText(String.raw`$\alpha * \beta$ and $\alpha*\beta$`)).toBe('α* β and α*β');
    expect(texToText(String.raw`\emph*{x}`)).toBe('x');
  });

  it('turns accents, special letters, symbols and dashes into Unicode, and never changes case', () => {
    expect(texToText(String.raw`M{\"u}ller \"Ober \'{e}tude {\'E}cole \c{C}elik Ay{\c s}e \v{S}koda \H{o} \k{a} \r{A} {\aa} \o \L \ss{} \ae \OE \i\j`)).toBe('Müller Öber étude École Çelik Ayşe Škoda ő ą Å å øŁß æŒıȷ');
    // As in TeX, a control word takes the space after it; an empty group keeps one.
    expect(texToText(String.raw`\o{} \L{} \ss{} x`)).toBe('ø Ł ß x');
    expect(texToText('a--b---c ``quoted\'\' \\& \\% \\$ \\# \\_ \\{x\\} \\textbackslash{} 50~\\%')).toBe('a–b—c “quoted” & % $ # _ {x} \\ 50 %');
    expect(texToText(String.raw`{DNA} and {iPhone} in {\em emphasis} \emph{Fast} \textbf{bold} {\sc Small Caps}`)).toBe('DNA and iPhone in emphasis Fast bold Small Caps');
  });

  it('reads simple mathematics as text', () => {
    expect(texToText(String.raw`$O(n^2)$ and $x_{10}$ and $\alpha \leq \beta$ and $n^{k+1}$ and $\frac{1}{2}$`)).toBe('O(n²) and x₁₀ and α≤β and n^(k+1) and 1/2');
  });

  it('keeps URLs and hrefs as written', () => {
    expect(texToText(String.raw`See \url{https://x.org/a_b%20c} or \href{https://y.org}{the page}`)).toBe('See https://x.org/a_b%20c or the page');
  });

  it('keeps unknown commands as text and reports them', () => {
    const unknown = new Set<string>();
    expect(texToText(String.raw`\mysterious{arg} text \foo`, unknown)).toBe('\\mysterious arg text \\foo');
    expect([...unknown].sort()).toEqual(['\\foo', '\\mysterious']);
  });
});

describe('parseNames', () => {
  it('reads the three BibTeX forms, von parts, Jr parts, corporate names and "others"', () => {
    const r = parseNames(String.raw`Ana Ruiz and van der Berg, Jan and Smith, Jr., John and Ludwig van Beethoven and {Acme Research Group} and {\"O}zt{\"u}rk, Ay{\c s}e and Plato and Charles Louis Xavier Joseph de la Vall{\'e}e Poussin and others`);
    expect(r.others).toBe(true);
    expect(r.authors).toEqual([
      { given: 'Ana', family: 'Ruiz' },
      { given: 'Jan', family: 'van der Berg' },
      { given: 'John', family: 'Smith Jr.' },
      { given: 'Ludwig', family: 'van Beethoven' },
      { given: '', family: 'Acme Research Group', corporate: true },
      { given: 'Ayşe', family: 'Öztürk' },
      { given: '', family: 'Plato' },
      { given: 'Charles Louis Xavier Joseph', family: 'de la Vallée Poussin' },
    ]);
  });

  it('splits on "and" only outside braces and as a whole word', () => {
    expect(parseNames('{Barnes and Noble} and Anderson, Sandy').authors).toEqual([{ given: '', family: 'Barnes and Noble', corporate: true }, { given: 'Sandy', family: 'Anderson' }]);
    expect(parseNames('Brandon, Andy').authors).toEqual([{ given: 'Andy', family: 'Brandon' }]);
  });
});
