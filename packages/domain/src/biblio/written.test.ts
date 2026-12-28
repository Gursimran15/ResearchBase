import type { Annotation, Collection, Idea, Membership, Project, ReaderState, WikiPage, Work } from '../types';
import { portableArchive } from './archive';
import { writtenFiles, type WrittenRecords } from './written';
import type { PaperNote } from './zoteroView';

const work = (o: Partial<Work>): Work => ({
  id: 'w1', workspaceId: 'ws', entryType: 'article', title: 'Consensus under partition', authors: [{ family: 'Müller', given: 'Ana' }], year: 2024, venue: '', abstract: '', citationKey: 'muller2024',
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: [], addedAt: '2026-12-18T09:00:00Z', addedBy: 'me', importedFrom: 'pdf', hasBody: false, citationCount: null, topics: [], ...o,
});
const none: WrittenRecords = {
  projects: [], collections: [], memberships: [], tags: [], savedSearches: [], versions: [], annotations: [], notes: [], readers: [], nuggets: [], nuggetLinks: [], problems: [], ideas: [], tables: [], pages: [], mergedPapers: [], groupPapers: [],
};
const now = new Date('2026-12-19T10:00:00Z');
const folders = new Map([['w1', 'muller2024'], ['w2', 'Okafor 2023']]);
const annotation = (o: object) => ({ id: 'a1', workId: 'w1', category: 'claim', body: '', replies: [], anchor: { versionId: 'v1', page: 1, start: 0, quote: 'q' }, ...o }) as unknown as Annotation;
const note = (o: Partial<PaperNote>): PaperNote => ({ id: 'n1', workId: 'w1', body: 'A note', origin: { kind: 'user' }, authorId: 'me', createdAt: '2026-12-18T09:00:00Z', ...o });
const page = (id: string, title: string, body: string) => ({ id, title, body, audience: { kind: 'private' } }) as unknown as WikiPage;
const files = (r: Partial<WrittenRecords>, works = [work({})]) => new Map(writtenFiles({ ...none, ...r }, works, folders, now).map((f) => [f.name, f.text]));
const decode = (b: Uint8Array) => decodeURIComponent(Array.from(b, (x) => `%${x.toString(16).padStart(2, '0')}`).join(''));

describe('what a person wrote, in documented formats (REQ-GEN-10)', () => {
  it('writes a paper’s annotations in reading order with their quotations, replies, notes and reading state', () => {
    const text = files({
      annotations: [
        annotation({ id: 'late', anchor: { versionId: 'v1', page: 3, start: 5, quote: 'Third page' }, body: 'Later' }),
        annotation({ id: 'second', anchor: { versionId: 'v1', page: 1, start: 90, quote: 'Second\nline' }, category: 'question', body: 'Why?', replies: [{ id: 'r', authorId: 'me', body: 'Because', createdAt: '' }] }),
        annotation({ id: 'first', anchor: { versionId: 'v1', page: 1, start: 2, quote: 'First' } }),
        annotation({ id: 'region', anchor: { versionId: 'v1', page: 2, rect: { x: 0, y: 0, w: 1, h: 1 } }, body: 'The figure' }),
        annotation({ id: 'area', anchor: { versionId: 'v1', page: 4, rect: { x: 0, y: 0, w: 1, h: 0.1 }, area: true, rects: [{ x: 0, y: 0, w: 1, h: 0.1 }] } }),
      ],
      notes: [note({}), note({ id: 'n2', body: 'From elsewhere', origin: { kind: 'zotero', library: 'users/0', itemKey: 'K' } })],
      readers: [{ workId: 'w1', status: 'skimmed', pass3: { rebuild: 'In my words' } } as unknown as ReaderState],
    }).get('papers/muller2024/notes.md')!;
    expect(text).toBe([
      '# Consensus under partition', 'Ana Müller · 2024', 'Reading status: first pass done', '## Reading notes', 'Rebuilt from memory:\nIn my words', '## Annotations',
      '### Claim, page 1', '> First', '### Question, page 1', '> Second\n> line', 'Why?', 'Because', '### Note, page 2'.replace('Note', 'Claim'), '(a region of the page)', 'The figure', '### Claim, page 3', '> Third page', 'Later',
      // A mark by area is called so, as in the reader (review R5-2-07).
      '### Claim, page 4', '(marked by area: its text could not be matched with the paper’s text)',
      '## Notes', '### 2026-12-18\n\nA note', '### 2026-12-18, from Zotero\n\nFrom elsewhere',
    ].join('\n\n') + '\n');
  });

  it('writes when it was read, the oldest first (REQ-RDR-09)', () => {
    const history = [{ at: '2026-12-01T09:00:00Z', did: 'mode', to: 'pass1' }, { at: '2026-12-01T09:00:00Z', did: 'read' }, { at: '2026-12-02T09:00:00Z', did: 'status', to: 'skimmed' }];
    const text = files({ readers: [{ workId: 'w1', status: 'skimmed', history } as unknown as ReaderState] }).get('papers/muller2024/notes.md')!;
    expect(text).toContain('## Reading history\n\n- 2026-12-01: first pass\n- 2026-12-01: read on\n- 2026-12-02: first pass done\n');
  });

  it('names the days of the reading history as they were where the reader is, also late in the evening and early in the morning (review M34-08)', () => {
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 30).toISOString();
    const history = [{ at: at(1, 23), did: 'read' }, { at: at(3, 0), did: 'read' }];
    const text = files({ readers: [{ workId: 'w1', status: 'reading', history } as unknown as ReaderState] }).get('papers/muller2024/notes.md')!;
    expect(text).toContain('## Reading history\n\n- 2026-12-01: read on\n- 2026-12-03: read on\n');
  });

  it('a picture or tag written into a document stays words when the notes are opened elsewhere (review M32-06)', () => {
    const text = files({ annotations: [annotation({ anchor: { versionId: 'v1', page: 1, start: 0, quote: '![p](https://x.example/p) <img src="y"> a < b' } })] }).get('papers/muller2024/notes.md')!;
    expect(text).toContain('> !\\[p](https://x.example/p) \\<img src="y"> a < b\n');
  });

  it('names the version when the annotations are on several, and writes no file for a paper without words', () => {
    const r = files({
      versions: [{ id: 'v1', workId: 'w1', label: 'Preprint', kind: 'preprint', fileName: 'a.pdf', fileHash: 'h', pages: 2 }] as unknown as WrittenRecords['versions'],
      annotations: [annotation({}), annotation({ id: 'a2', anchor: { versionId: 'v2', page: 1, start: 0, quote: 'q' } })],
      readers: [{ workId: 'w2', status: 'unread' } as unknown as ReaderState],
    }, [work({}), work({ id: 'w2' })]);
    expect(r.get('papers/muller2024/notes.md')).toContain('### Claim, page 1, Preprint\n');
    expect(r.get('papers/muller2024/notes.md')).toContain('### Claim, page 1, another version\n');
    expect([...r.keys()]).toEqual(['papers/muller2024/notes.md', 'researchbase-records.json']);
  });

  it('writes pages by their titles, ideas with their papers, and projects with nested and empty folders', () => {
    const r = files({
      pages: [page('p', 'Proof / sketch', 'See [[Other]], [[proof / Sketch|this]] and [[paper:w1#p2|p. 2]]')],
      ideas: [{ id: 'i', title: 'An idea', status: 'proposed', linkedWorkIds: ['w1', 'gone'], fields: { problem: 'Hard', gap: ' ' } } as unknown as Idea],
      projects: [{ id: 'pr', name: 'Thesis', description: 'About it', goal: 'Finish' } as unknown as Project],
      collections: [{ id: 'c1', projectId: 'pr', parentId: null, name: 'Reading' }, { id: 'c2', projectId: 'pr', parentId: 'c1', name: 'Soon' }, { id: 'c3', projectId: 'pr', parentId: null, name: 'Empty' }] as Collection[],
      memberships: [{ workId: 'w1', projectId: 'pr', collectionId: 'c2' }, { workId: 'gone', projectId: 'pr', collectionId: null }] as Membership[],
    });
    expect(r.get('wiki/Proof _ sketch.md')).toBe('See Other, [this](Proof%20_%20sketch.md) and p. 2 (“Consensus under partition”)\n');
    expect(r.get('ideas/An idea.md')).toBe('# An idea\n\nStatus: proposed\n\n## Problem\n\nHard\n\n## Papers\n\n- Consensus under partition\n');
    expect(r.get('projects.md')).toBe('# Thesis\n\nAbout it\n\nGoal: Finish\n\n## Empty\n\n## Reading\n\n## Reading / Soon\n\n- Consensus under partition\n');
  });

  it('a title with signs of Markdown or HTML stays a title on an exported page', () => {
    const r = files({ pages: [page('p', 'P', '[[paper:w1]]')] }, [work({ title: 'A *new* _bound_ <img src=x> [1](https://evil.example)' })]);
    const line = r.get('wiki/P.md')!;
    expect(line).not.toMatch(/(?<!\\)[*_<]/);
    expect(line).not.toMatch(/(?<!\\)\]\(/);
  });

  it('a page that names a merged paper names the one it was merged into (review M37-03)', () => {
    const r = files({ pages: [page('p', 'P', '[[paper:w9#p2|p. 2]] and [[paper:w8]]')], mergedPapers: [{ from: 'w9', to: 'w1' }, { from: 'w8', to: 'gone' }] });
    expect(r.get('wiki/P.md')).toBe('p. 2 (“Consensus under partition”) and a paper that is not here\n');
  });

  it('writes what was collected from a paper and the open problems', () => {
    const r = files({
      nuggets: [{ id: 'g', workId: 'w1', kind: 'method', text: 'They retry', quote: 'we retry', pieceId: 'p', ownerId: 'me', checked: true }],
      problems: [{ id: 'o', title: 'Is it optimal?', whyItMatters: 'Cost', nuggetId: 'g', workId: 'w1', projectId: null, ownerId: 'me', status: 'open' }, { id: 'o2', title: 'Other', whyItMatters: ' ', nuggetId: null, workId: 'gone', projectId: null, ownerId: 'me', status: 'dropped' }],
    });
    expect(r.get('papers/muller2024/notes.md')).toContain('## Collected from this paper\n\n### Method\n\n> we retry\n\nThey retry\n');
    expect(r.get('open-problems.md')).toBe('# Is it optimal?\n\nStatus: open\n\nCost\n\nPaper: Consensus under partition\n\nComes from: They retry\n\n# Other\n\nStatus: dropped\n');
  });

  it('ends on folders that contain each other', () => {
    const r = files({
      projects: [{ id: 'pr', name: 'P', description: '', goal: '' } as unknown as Project],
      collections: [{ id: 'c1', projectId: 'pr', parentId: 'c2', name: 'A' }, { id: 'c2', projectId: 'pr', parentId: 'c1', name: 'B' }] as Collection[],
    });
    expect(r.get('projects.md')).toBe('# P\n\n## A / B\n\n## B / A\n');
  });

  it('keeps the words about papers of groups apart, and every record in one JSON file', () => {
    const groupPapers = [{ group: 'Lab', citation: { title: 'Shared', authors: [], year: 2020, doi: '10.1/x' }, notes: ['Mine'] }];
    const r = files({ groupPapers });
    expect(r.get('notes-on-papers-of-groups.md')).toBe('# Shared\n\n2020 · doi:10.1/x\n\nShared in the group “Lab”.\n\nMine\n');
    expect(JSON.parse(r.get('researchbase-records.json')!)).toEqual({ format: 'researchbase-written', version: 1, createdAt: now.toISOString(), ...none, groupPapers });
  });

  it('goes into the archive beside the papers, with safe and separate names, and the README says so', () => {
    const written = { ...none, pages: [page('p1', '../Same', 'one'), page('p2', '.._same', 'two'), page('p3', 'Index', '[[../Same]] [[.._same]]')], notes: [note({})] };
    const pdf = new Uint8Array([37]);
    const out = portableArchive({ works: [work({})], files: [{ workId: 'w1', versionId: 'v1', fileName: 'notes.md', bytes: pdf, sha256: 'ab' }], tagName: () => undefined, written, now });
    const names = out.map((x) => x.name);
    expect(names.slice(8)).toEqual(['papers/muller2024/notes.md', 'wiki/.._Same.md', 'wiki/.._same (2).md', 'wiki/Index.md', 'researchbase-records.json', 'papers/muller2024/notes (2).md']);
    // A link leads to the file as it is named in the end.
    expect(decode(out.find((x) => x.name === 'wiki/Index.md')!.bytes as Uint8Array)).toBe('[../Same](.._Same.md) [..\\_same](.._same%20%282%29.md)\n');
    const manifest = JSON.parse(decode(out[1]!.bytes as Uint8Array)) as { papers: { files: { path: string }[] }[] };
    expect(manifest.papers[0]!.files.map((f) => f.path)).toEqual(['papers/muller2024/notes (2).md']);
    expect(decode(out[0]!.bytes as Uint8Array)).toContain('This archive holds private notes');
  });

  it('says that the PDFs were left out instead of calling them missing', () => {
    const out = portableArchive({ works: [work({})], files: [], tagName: () => undefined, withoutFiles: true, missingFiles: ['w1'], now });
    const readme = decode(out[0]!.bytes as Uint8Array);
    expect(readme).toContain('The PDFs were left out');
    expect(readme).not.toMatch(/had no file|the PDFs this computer holds/);
    expect(readme).toContain('Notes, annotations and reading progress are not in this archive.');
  });

  it('a comparison with another paper stands with the paper, both passages with their pages where they were found (READ-PTWO-06)', () => {
    const link = { id: 'l1', workId: 'w1', nuggetId: null, target: { kind: 'work' as const, id: 'w2' }, text: '', ownerId: 'me', createdAt: '' };
    const files = writtenFiles({ ...none, nuggetLinks: [
      { ...link, relation: 'contradicts', here: { text: 'Loads are steady', at: { versionId: 'v1', page: 4, start: 0, end: 9 } }, there: 'Loads are <b>never</b> steady', thereAt: { versionId: 'v2', page: 7, start: 0, end: 9 }, text: 'They differ', remark: 'Check' },
      { ...link, id: 'l2', relation: 'agrees', here: { text: 'Typed' }, there: 'Typed too', remark: '' },
      { ...link, id: 'l3', relation: 'extends', here: { text: 'A' }, there: 'B', text: 'The sentence was for another', saidOf: 'agrees', remark: '' },
    ] }, [work({}), work({ id: 'w2', title: 'Old caches' })], folders, now);
    const text = files.find((f) => f.name === 'papers/muller2024/notes.md')!.text;
    expect(text).toContain('## Compared with other papers\n\n### Contradicts “Old caches”\n\nThis paper, page 4:\n\n> Loads are steady\n\nThe other, page 7:\n\n> Loads are \\<b>never\\</b> steady\n\nThey differ\n\nCheck');
    expect(text).toContain('### Agrees with “Old caches”\n\nThis paper (not found in its text):\n\n> Typed\n\nThe other (not found in a text of it):\n\n> Typed too');
    expect(text).toContain('The sentence was for another (written for “Agrees with”)');
    expect(files.filter((f) => f.name.startsWith('papers/'))).toHaveLength(1);
  });
});
