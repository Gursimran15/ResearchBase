import type { ZoteroItemData } from './zotero';
import { importedFields, planZoteroImport, type ExistingWork, type PlanInput, type ZoteroSourceLink } from './zoteroPlan';
import { zoteroItemToRecord } from './zotero';

// Synthetic library.
const art = (key: string, o: Partial<ZoteroItemData> = {}): ZoteroItemData => ({
  key, version: 5, itemType: 'journalArticle', title: `Paper ${key}`, date: '2020', publicationTitle: 'Journal', creators: [{ creatorType: 'author', firstName: 'Ana', lastName: 'Ruiz' }], collections: ['COLLAAAA'], ...o,
});
const work = (id: string, o: Partial<ExistingWork> = {}): ExistingWork => ({ id, entryType: 'article', title: `Other ${id}`, authors: [], year: 2001, venue: '', abstract: '', status: 'published', citationKey: `k${id}`, ...o });
const linkFor = (d: ZoteroItemData, workId: string, o: Partial<ZoteroSourceLink> = {}): ZoteroSourceLink => ({
  workId, instance: 'local', library: 'users/0', itemKey: d.key, version: d.version ?? null, imported: importedFields(zoteroItemToRecord(d)!), removedAtSource: null, ...o,
});
const plan = (o: Partial<PlanInput>) => planZoteroImport({ library: 'users/0', instance: 'local', items: [], collections: null, links: [], works: [], ...o });

describe('planZoteroImport', () => {
  it('imports new items, with notes, attachments, annotations and memberships of the selected collections only', () => {
    const p = plan({
      collections: new Set(['COLLAAAA']),
      items: [
        art('ITEM0001', { collections: ['COLLAAAA', 'COLLZZZZ'] }),
        art('ITEM0002', { collections: ['COLLZZZZ'] }),
        { key: 'NOTE0001', itemType: 'note', parentItem: 'ITEM0001', note: '<p>Read <b>this</b></p>' },
        { key: 'NOTE0002', itemType: 'note', parentItem: 'ITEM0002', note: '<p>outside</p>' },
        { key: 'NOTE0003', itemType: 'note', note: '<p>standalone</p>' },
        { key: 'NOTE0004', itemType: 'note', parentItem: 'ITEM0001', note: '<p> </p>' },
        { key: 'ATTA0001', itemType: 'attachment', parentItem: 'ITEM0001', linkMode: 'imported_file', contentType: 'application/pdf', title: 'Full Text PDF' },
        { key: 'ATTA0002', itemType: 'attachment', parentItem: 'ITEM0001', linkMode: 'linked_file', contentType: 'application/pdf', filename: 'x.pdf' },
        { key: 'ATTA0003', itemType: 'attachment', parentItem: 'ITEM0001', linkMode: 'linked_url', title: 'Snapshot' },
        { key: 'ANNO0001', itemType: 'annotation', parentItem: 'ATTA0001' },
        { key: 'ANNO0002', itemType: 'annotation', parentItem: 'ATTA0001' },
        { key: 'ANNO0003', itemType: 'annotation', parentItem: 'MISSING1' },
      ],
    });
    expect(p.items.map((i) => [i.kind, i.itemKey])).toEqual([['new', 'ITEM0001']]);
    expect(p.memberships).toEqual(new Map([['ITEM0001', ['COLLAAAA']]]));
    expect(p.notes.get('ITEM0001')).toEqual([{ key: 'NOTE0001', text: 'Read this', version: null }]);
    expect(p.attachments.get('ITEM0001')!.map((a) => [a.key, a.kind, a.isPdf])).toEqual([['ATTA0001', 'stored', true], ['ATTA0002', 'linked', true], ['ATTA0003', 'link-only', false]]);
    expect(p.annotations).toEqual(new Map([['ATTA0001', 2]]));
    expect(p.counts).toMatchObject({ new: 1, notes: 1, attachments: 3, standaloneNotes: 1 });
  });

  it('plans an item whose paper is in Trash as in-trash, with its changes and the values they were computed against (review M11-13)', () => {
    const d = art('ITEM0001', { title: 'Renamed at the source', version: 9 });
    const before = art('ITEM0001');
    const inTrash = work('w1', { ...importedFields(zoteroItemToRecord(before)!), venue: 'Corrected venue' });
    const p = plan({ items: [d], links: [linkFor(before, 'w1')], works: [], trashed: [inTrash] });
    expect(p.items).toEqual([expect.objectContaining({ kind: 'in-trash', workId: 'w1', changes: { title: 'Renamed at the source' }, base: { title: 'Paper ITEM0001' } })]);
    expect(p.counts).toMatchObject({ inTrash: 1, new: 0 });
    // A live paper gets an update with the same base.
    const live = plan({ items: [d], links: [linkFor(before, 'w1')], works: [inTrash] });
    expect(live.items).toEqual([expect.objectContaining({ kind: 'update', workId: 'w1', base: { title: 'Paper ITEM0001' } })]);
  });

  it('links an item imported before instead of duplicating it, and repeats without change (interrupted import)', () => {
    const d = art('ITEM0001');
    const p = plan({ items: [d], links: [linkFor(d, 'w1')], works: [work('w1', importedFields(zoteroItemToRecord(d)!))] });
    expect(p.items).toEqual([expect.objectContaining({ kind: 'unchanged', workId: 'w1' })]);
    // A link from another library or the web API is a different source.
    const other = plan({ items: [d], links: [linkFor(d, 'w1', { library: 'groups/7' }), linkFor(d, 'w1', { instance: 'web' })], works: [work('w1')] });
    expect(other.items[0]!.kind).toBe('new');
  });

  it('updates changed fields, keeps the user’s corrections and reports the difference', () => {
    const before = art('ITEM0001', { title: 'Old title', volume: '1', pages: '1-2' });
    const after = { ...before, version: 9, title: 'New title', volume: '2', pages: '3-4', abstractNote: 'Now with abstract' };
    const local = { ...importedFields(zoteroItemToRecord(before)!), volume: '7', pages: '3-4' }; // user corrected volume; pages now agree
    const p = plan({ items: [after], links: [linkFor(before, 'w1')], works: [work('w1', local)] });
    const u = p.items[0]!;
    expect(u.kind).toBe('update');
    if (u.kind !== 'update') return;
    expect(u.changes).toEqual({ title: 'New title', abstract: 'Now with abstract' });
    expect(u.kept).toEqual([{ field: 'volume', local: '7', source: '2' }]);
    expect(u.version).toBe(9);
  });

  it('never empties a field that Zotero emptied: the value here is kept and said (Run 4 W1, REQ-LIB-14)', () => {
    const before = art('ITEM0001', { title: 'A title', DOI: '10.1234/keep', volume: '3' });
    const after = { ...before, version: 9, DOI: '', volume: '4' };
    const p = plan({ items: [after], links: [linkFor(before, 'w1')], works: [work('w1', importedFields(zoteroItemToRecord(before)!))] });
    const u = p.items[0]!;
    if (u.kind !== 'update') throw new Error(u.kind);
    expect(u.changes).toEqual({ volume: '4' });
    expect(u.kept).toEqual([{ field: 'doi', local: '10.1234/keep', source: null }]);
  });

  it('marks an item deleted in Zotero as removed at the source, without touching the paper', () => {
    const d = art('ITEM0001');
    const links = [linkFor(d, 'w1'), linkFor(art('ITEM0002'), 'w2')];
    const works = [work('w1'), work('w2')];
    const p = plan({ items: [{ ...art('ITEM0002'), deleted: true }], deletedKeys: ['ITEM0001', 'NEVERSEEN'], links, works });
    expect(p.items.map((i) => [i.kind, i.itemKey]).sort()).toEqual([['removed-at-source', 'ITEM0001'], ['removed-at-source', 'ITEM0002']]);
    // Already marked: not again.
    expect(plan({ deletedKeys: ['ITEM0001'], links: [linkFor(d, 'w1', { removedAtSource: '2026-12-01T00:00:00Z' })], works }).items).toEqual([]);
  });

  it('an item back at the source after removal is updated (restored), not counted unchanged', () => {
    const d = art('ITEM0001');
    const p = plan({ items: [d], links: [linkFor(d, 'w1', { removedAtSource: '2026-12-01T00:00:00Z' })], works: [work('w1', importedFields(zoteroItemToRecord(d)!))] });
    expect(p.items[0]!.kind).toBe('update');
  });

  it('offers duplicates as candidates by DOI, arXiv, or title with first author and year, and never merges', () => {
    const p = plan({
      items: [
        art('ITEM0001', { DOI: 'https://doi.org/10.1234/ABC' }),
        art('ITEM0002', { url: 'https://arxiv.org/abs/2401.00001v2' }),
        art('ITEM0003', { title: 'Spectral Méthodes!', creators: [{ creatorType: 'author', lastName: 'Ruíz' }] }),
        art('ITEM0004', { title: 'Spectral methodes', date: '2021' }),
      ],
      works: [work('w1', { doi: '10.1234/abc' }), work('w2', { arxiv: '2401.00001' }), work('w3', { title: 'spectral methodes', authors: [{ given: '', family: 'Ruiz' }], year: 2020 })],
    });
    expect(p.items.map((i) => [i.itemKey, i.kind, i.kind === 'candidate' ? i.matches : null])).toEqual([
      ['ITEM0001', 'candidate', [{ workId: 'w1', reason: 'doi', sure: true }]],
      ['ITEM0002', 'candidate', [{ workId: 'w2', reason: 'arxiv', sure: true }]],
      ['ITEM0003', 'candidate', [{ workId: 'w3', reason: 'title-author-year', sure: true }]],
      ['ITEM0004', 'new', null],
    ]);
  });

  it('keeps citation keys and reports collisions with existing papers and within the import (REQ-ZOT-05)', () => {
    const p = plan({
      items: [art('ITEM0001', { citationKey: 'ruiz2020' }), art('ITEM0002', { citationKey: 'dup2020' }), art('ITEM0003', { citationKey: 'dup2020' }), art('ITEM0004', { citationKey: 'a', extra: 'Citation Key: b' })],
      works: [work('w1', { citationKey: 'ruiz2020' })],
    });
    const k = (key: string) => p.items.find((i) => i.itemKey === key) as { keyCollision: string[]; record: { citationKey: string } };
    expect([k('ITEM0001').record.citationKey, k('ITEM0001').keyCollision]).toEqual(['ruiz2020', ['w1']]);
    expect(k('ITEM0002').keyCollision).toEqual([]);
    expect(k('ITEM0003').keyCollision).toEqual(['zotero:ITEM0002']);
    expect(p.counts.keyConflicts).toBe(3);
  });

  it('warns about repeated items and a link whose paper is gone', () => {
    const d = art('ITEM0001');
    const p = plan({ items: [d, d], links: [linkFor(d, 'gone')] });
    expect(p.items.map((i) => i.kind)).toEqual(['new']);
    expect(p.warnings).toHaveLength(2);
  });
});

describe('everything from Zotero (ADR 0042)', () => {
  const pdf = (key: string, o: Partial<ZoteroItemData> = {}): ZoteroItemData => ({ key, version: 1, itemType: 'attachment', linkMode: 'imported_file', contentType: 'application/pdf', title: 'Full Text PDF', filename: `${key}.pdf`, file: { url: `file:///C:/Z/storage/${key}/${key}.pdf`, size: 1000 }, ...o });

  it('says of every file where it is, which one is the paper, and from which folders files would be read', () => {
    const p = plan({ items: [
      art('ITEM0001', { best: 'FILE0002' }), pdf('FILE0001', { parentItem: 'ITEM0001' }), pdf('FILE0002', { parentItem: 'ITEM0001' }),
      pdf('FILE0003', { parentItem: 'ITEM0001', file: { url: 'file:///C:/Z/storage/FILE0003/x.pdf', size: null } }),
      pdf('FILE0004', { parentItem: 'ITEM0001', linkMode: 'linked_file', file: { url: 'file:///D:/Papers/x.pdf', size: 5 } }), pdf('FILE0005', { parentItem: 'ITEM0001', linkMode: 'linked_file', file: { url: null, size: null } }),
      pdf('FILE0006', { parentItem: 'ITEM0001', linkMode: 'linked_file', file: { url: 'file://server/Papers/x.pdf', size: 5 } }),
      pdf('FILE0007', { parentItem: 'ITEM0001', file: { url: 'file:///C:/Users/Ana/secret.pdf', size: 5 } }), pdf('FILE0008', { parentItem: 'ITEM0001', file: { url: 'file:///E:/Other/storage/FILE0008/x.pdf', size: 5 } }),
      pdf('FILE0009', { parentItem: 'ITEM0001', linkMode: 'linked_url', file: undefined }), pdf('FILE0010', { parentItem: 'ITEM0001', linkMode: 'imported_url', contentType: 'text/html' }),
    ] });
    expect(p.attachments.get('ITEM0001')!.map((f) => f.state)).toEqual(['there', 'there', 'not-here', 'there', 'moved', 'refused', 'refused', 'refused', 'link', 'web-page']);
    expect(p.attachments.get('ITEM0001')!.filter((f) => f.main).map((f) => f.key)).toEqual(['FILE0002']);
    expect(p.folders).toEqual({ stored: { path: 'C:/Z/storage', files: 2 }, linked: [{ path: 'D:/Papers', files: 1 }] });
  });

  it('makes a paper of a PDF without a record, in its folder, and gives every other entry a reason (U-07)', () => {
    const p = plan({ collections: new Set(['COLLAAAA']), items: [
      pdf('FILE0001', { collections: ['COLLAAAA'], filename: 'Ruiz_2020_Caches.pdf' }), pdf('FILE0002', { collections: ['COLLBBBB'] }), pdf('FILE0003'),
      art('ITEM0001', { deleted: true }), { key: 'NOTE0001', itemType: 'note', parentItem: 'ITEM0001', note: 'x' }, art('ITEM0002', { collections: [] }),
      { key: 'NOTE0002', itemType: 'note', note: 'Mine', collections: ['COLLAAAA'] }, { key: 'ANNO0001', itemType: 'annotation', parentItem: 'FILE0001', annotationType: 'star' },
      { key: 'FILE0004', itemType: 'attachment', linkMode: 'imported_url', contentType: 'text/html', collections: ['COLLAAAA'] },
    ] });
    expect(p.items).toEqual([expect.objectContaining({ kind: 'new', itemKey: 'FILE0001', record: expect.objectContaining({ title: 'Ruiz 2020 Caches', authors: [], status: 'unknown' }) })]);
    expect(p.memberships.get('FILE0001')).toEqual(['COLLAAAA']);
    expect(p.attachments.get('FILE0001')!.map((f) => [f.key, f.main])).toEqual([['FILE0001', true]]);
    expect(p.ownNotes.map((n) => n.key)).toEqual(['NOTE0002']);
    expect(p.left.get('FILE0002')).toMatch(/none of the folders you chose/);
    expect(p.left.get('FILE0003')).toMatch(/in no folder of Zotero/);
    expect(p.left.get('ITEM0001')).toMatch(/Zotero’s trash/);
    expect(p.left.get('NOTE0001')).toMatch(/was not imported.*Zotero’s trash/);
    // Every entry is planned or has a reason.
    const planned = new Set([...p.items.map((i) => i.itemKey), ...p.ownNotes.map((n) => n.key), ...[...p.attachments.values()].flat().map((f) => f.key), ...[...p.notes.values()].flat().map((n) => n.key), ...[...p.marks.values()].flat().map((m) => m.key)]);
    expect(p.entries).toHaveLength(9);
    expect(p.entries.filter((e) => !planned.has(e.key) && !p.left.get(e.key))).toEqual([]);
  });

  it('pairs by the same file, and by the title alone only where the details here are unchecked', () => {
    const items = [art('ITEM0001', { title: 'Caches' }), pdf('FILE0001', { parentItem: 'ITEM0001' })];
    const here = work('w1', { title: 'scan 1' });
    const one = plan({ items, works: [here], sameFile: new Map([['FILE0001', ['w1']]]) }).items[0]!;
    expect(one).toMatchObject({ kind: 'candidate', matches: [{ workId: 'w1', reason: 'same-file', sure: true }], suggest: 'w1' });
    const titled = (o: Partial<ExistingWork>, inText = false) => plan({ items, works: [work('w1', { title: 'Caches', ...o })], inText: () => inText }).items[0]!;
    expect(titled({}).kind).toBe('new');
    expect(titled({ metadataReview: 'pdf' })).toMatchObject({ kind: 'candidate', matches: [{ reason: 'title', sure: false }] });
    expect((titled({ metadataReview: 'pdf' }) as { suggest?: string }).suggest).toBeUndefined();
    expect(titled({ metadataReview: 'pdf' }, true)).toMatchObject({ matches: [{ reason: 'title', sure: true }], suggest: 'w1' });
  });

  it('suggests nothing where two items fit one paper, or one item two papers', () => {
    const sameFile = new Map([['FILE0001', ['w1']], ['FILE0002', ['w1']]]);
    const two = plan({ items: [art('ITEM0001'), pdf('FILE0001', { parentItem: 'ITEM0001' }), art('ITEM0002'), pdf('FILE0002', { parentItem: 'ITEM0002' })], works: [work('w1')], sameFile });
    expect(two.items.map((i) => [i.kind, (i as { suggest?: string }).suggest])).toEqual([['candidate', undefined], ['candidate', undefined]]);
    const papers = plan({ items: [art('ITEM0001'), pdf('FILE0001', { parentItem: 'ITEM0001' })], works: [work('w1'), work('w2')], sameFile: new Map([['FILE0001', ['w1', 'w2']]]) });
    expect((papers.items[0] as { suggest?: string }).suggest).toBeUndefined();
  });

  it('knows the paper again when its PDF gets a record in Zotero, and does not bring back what was deleted for good', () => {
    const bare = pdf('FILE0001');
    const was = plan({ items: [bare] }).items[0]!;
    if (was.kind !== 'new') throw new Error('new expected');
    const link: ZoteroSourceLink = { workId: 'w1', instance: 'local', library: 'users/0', itemKey: 'FILE0001', version: 1, imported: importedFields(was.record), removedAtSource: null };
    const p = plan({ items: [art('ITEM0001'), { ...bare, parentItem: 'ITEM0001' }], links: [link], works: [work('w1')] });
    expect(p.items).toEqual([expect.objectContaining({ kind: 'candidate', itemKey: 'ITEM0001', suggest: 'w1' })]);
    expect(plan({ items: [art('ITEM0001')], erased: new Set(['ITEM0001']) }).items[0]).toMatchObject({ kind: 'erased' });
  });
});
