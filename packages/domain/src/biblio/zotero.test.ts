import { arxivOf, keyFromExtra, noteText, withDescendants, zoteroItemToRecord, zoteroTree, type ZoteroItemData } from './zotero';

// Synthetic items in the shape of Zotero's Web API v3 `data` objects.
const article: ZoteroItemData = {
  key: 'AB12CD34', version: 41, itemType: 'journalArticle', title: ' Graph methods ', date: '2023-05-04', publicationTitle: 'Journal of Synthetic Results',
  creators: [{ creatorType: 'author', firstName: 'Ana', lastName: 'Ruiz' }, { creatorType: 'author', name: 'Synthetic Working Group' }, { creatorType: 'editor', firstName: 'E', lastName: 'Ditor' }],
  volume: '12', pages: '101-118', DOI: 'https://doi.org/10.1234/SYN.1', url: 'https://example.org/1', abstractNote: 'Abstract.', citationKey: 'ruiz2023graph',
  extra: 'Citation Key: ruiz2023graph\nother: x', tags: [{ tag: 'graphs' }, { tag: 'graphs' }, { tag: ' ' }], collections: ['COLL0001'],
};

describe('zoteroItemToRecord', () => {
  it('maps a journal article: authors, editors apart, venue, identifiers, tags once, the native key', () => {
    expect(zoteroItemToRecord(article)).toEqual({
      entryType: 'article', title: 'Graph methods', authors: [{ given: 'Ana', family: 'Ruiz' }, { given: '', family: 'Synthetic Working Group', corporate: true }], editors: [{ given: 'E', family: 'Ditor' }],
      year: 2023, venue: 'Journal of Synthetic Results', volume: '12', pages: '101-118', doi: '10.1234/SYN.1', url: 'https://example.org/1', abstract: 'Abstract.',
      citationKey: 'ruiz2023graph', status: 'published', tags: ['graphs'], keySource: 'zotero-native', keyConflict: null, zoteroKey: 'AB12CD34', zoteroVersion: 41, collections: ['COLL0001'], ownTags: [],
    });
  });

  it('keeps existing citation keys: native first, then Extra; a disagreement is reported, not resolved (REQ-ZOT-05)', () => {
    expect(zoteroItemToRecord({ ...article, citationKey: undefined })).toMatchObject({ citationKey: 'ruiz2023graph', keySource: 'extra-field', keyConflict: null });
    expect(zoteroItemToRecord({ ...article, citationKey: 'other2023' })).toMatchObject({ citationKey: 'other2023', keySource: 'zotero-native', keyConflict: { native: 'other2023', extra: 'ruiz2023graph' } });
    expect(zoteroItemToRecord({ ...article, citationKey: '', extra: '' })).toMatchObject({ citationKey: '', keySource: null });
  });

  it('takes status only from the item type, and never invents a year', () => {
    const s = (d: Partial<ZoteroItemData>) => { const r = zoteroItemToRecord({ ...article, ...d })!; return [r.status, r.year, r.entryType]; };
    expect(s({ itemType: 'preprint', date: '2024' })).toEqual(['preprint', 2024, 'misc']);
    expect(s({ itemType: 'manuscript', date: '' })).toEqual(['unpublished', null, 'misc']);
    expect(s({ itemType: 'journalArticle', date: '' })).toEqual(['unknown', null, 'article']);
    expect(s({ itemType: 'conferencePaper', date: 'Spring 2019' })).toEqual(['published', 2019, 'inproceedings']);
    expect(s({ itemType: 'thesis', date: '2020' })).toEqual(['unknown', 2020, 'phdthesis']);
    expect(s({ itemType: 'report', date: '0999' })).toEqual(['unknown', null, 'techreport']);
  });

  it('keeps the editors of a book apart from authors', () => {
    const r = zoteroItemToRecord({ ...article, itemType: 'book', creators: [{ creatorType: 'editor', firstName: 'E', lastName: 'Ditor' }] })!;
    expect(r).toMatchObject({ entryType: 'book', authors: [], editors: [{ given: 'E', family: 'Ditor' }] });
  });

  it('finds the arXiv identifier in Extra, the URL or the arXiv DOI, and drops an arXiv URL as plain URL', () => {
    expect(arxivOf({ extra: 'arXiv: 2401.01234v2' })).toBe('2401.01234');
    expect(arxivOf({ url: 'https://arxiv.org/pdf/2401.01234v3.pdf' })).toBe('2401.01234');
    expect(arxivOf({ url: 'https://arxiv.org/abs/hep-th/9901001' })).toBe('hep-th/9901001');
    expect(arxivOf({ DOI: '10.48550/arXiv.2401.01234' })).toBe('2401.01234');
    expect(arxivOf({ url: 'https://example.org' })).toBeNull();
    const r = zoteroItemToRecord({ ...article, url: 'https://arxiv.org/abs/2401.01234' })!;
    expect([r.arxiv, r.url]).toEqual(['2401.01234', undefined]);
  });

  it('returns null for notes, attachments and annotations', () => {
    for (const itemType of ['note', 'attachment', 'annotation']) expect(zoteroItemToRecord({ key: 'K', itemType })).toBeNull();
  });

  it('reads a key line in Extra only when it stands alone', () => {
    expect(keyFromExtra('tex.foo: 1\nCitation Key: a2020b \n')).toBe('a2020b');
    expect(keyFromExtra('Not a Citation Key: x')).toBeNull();
    expect(keyFromExtra(undefined)).toBeNull();
  });
});

describe('zoteroTree', () => {
  it('builds the nested hierarchy, sorted by name (REQ-ZOT-02)', () => {
    const { roots, warnings } = zoteroTree([
      { key: 'C3', name: 'Methods', parentCollection: 'C1' },
      { key: 'C1', name: 'Thesis', parentCollection: false },
      { key: 'C2', name: 'Background', parentCollection: 'C1' },
      { key: 'C4', name: 'Deep', parentCollection: 'C3' },
      { key: 'C5', name: 'Archive', parentCollection: false },
    ]);
    expect(warnings).toEqual([]);
    const show = (n: { name: string; children: unknown[] }): unknown => [n.name, (n.children as never[]).map(show)];
    expect(roots.map(show)).toEqual([['Archive', []], ['Thesis', [['Background', []], ['Methods', [['Deep', []]]]]]]);
    expect([...withDescendants(roots, 'C3')].sort()).toEqual(['C3', 'C4']);
    expect([...withDescendants(roots, 'C1')].sort()).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(withDescendants(roots, 'nope').size).toBe(0);
  });

  it('survives a missing parent, a duplicate key and a cycle, and says so', () => {
    const { roots, warnings } = zoteroTree([
      { key: 'A', name: 'A', parentCollection: 'B' },
      { key: 'B', name: 'B', parentCollection: 'A' },
      { key: 'O', name: 'Orphan', parentCollection: 'GONE' },
      { key: 'O', name: 'Orphan again', parentCollection: false },
    ]);
    expect(roots.map((r) => r.name)).toEqual(['A', 'B', 'Orphan']);
    expect(warnings).toHaveLength(4);
    expect(warnings.join(' ')).toMatch(/twice.*cycle.*cycle.*missing|twice/s);
  });
});

describe('noteText', () => {
  it('keeps text and line structure, drops markup and scripts, and decodes entities once', () => {
    expect(noteText('<h1>Title</h1><p>One &amp; two<br>three</p><script>alert(1)</script><p>&lt;b&gt; &#233;&#x00E9; &amp;lt;</p>')).toBe('Title\nOne & two\nthree\n<b> éé &lt;');
  });

  it('keeps the earlier behaviour on ordinary notes', () => {
    expect(noteText('<STYLE>p{}</STYLE><P>Caps</P><br/>x &nbsp;&quot;q&quot; &#39;a&apos; &unknown; 2 < 3')).toBe("Caps\n\nx  \"q\" 'a' &unknown; 2 < 3");
    expect(noteText('a<script>never closed <b>b</b>')).toBe('a');
    expect(noteText('<div>one</div>\n\n\n<div>two</div>')).toBe('one\n\ntwo');
  });

  it('turns character references that are not text into the replacement character (review M11-13)', () => {
    expect(noteText('a&#0;b&#x0;c&#xD800;d&#1114112;e&#7;f&#x80;g')).toBe('a\ufffdb\ufffdc\ufffdd\ufffde\ufffdf\ufffdg');
    expect(noteText('tab&#9;nl&#10;emoji&#x1F600;&#233;')).toBe('tab\tnl\nemoji\u{1F600}é');
  });

  it('takes linear time on crafted notes and Extra fields (review M10-04)', () => {
    const t0 = Date.now();
    expect(noteText('<'.repeat(200_000))).toBe('<'.repeat(200_000));
    expect(noteText('<script>'.repeat(50_000))).toBe('');
    expect(noteText('x<script>' + '</scrip'.repeat(100_000))).toBe('x');
    expect(keyFromExtra('\n'.repeat(20_000) + ' '.repeat(20_000))).toBeNull();
    expect(keyFromExtra(' \t'.repeat(20_000) + 'x')).toBeNull();
    expect(arxivOf({ extra: '\n'.repeat(20_000) })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});
