import type { Work } from '../types';
import { paperFolders, portableArchive } from './archive';
import { utf8, zipStored } from './zip';

/** The names the writer actually wrote, read back from its central directory. */
function writtenNames(chunks: Uint8Array[]): string[] {
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  const v = new DataView(all.buffer);
  const end = all.length - 22;
  let pos = v.getUint32(end + 16, true);
  const out: string[] = [];
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    const len = v.getUint16(pos + 28, true);
    out.push(decodeURIComponent(Array.from(all.subarray(pos + 46, pos + 46 + len), (b) => `%${b.toString(16).padStart(2, '0')}`).join('')));
    pos += 46 + len;
  }
  return out;
}

const work = (o: Partial<Work>): Work => ({
  id: 'w', workspaceId: 'ws', entryType: 'article', title: 'Untitled', authors: [], year: null, venue: '', abstract: '', citationKey: '',
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: [], addedAt: '2026-12-18T09:00:00Z', addedBy: 'me', importedFrom: 'pdf',
  hasBody: false, citationCount: null, topics: [], ...o,
});
const text = (b: Uint8Array) => decodeURIComponent(Array.from(b, (x) => `%${x.toString(16).padStart(2, '0')}`).join(''));

describe('the portable archive (REQ-EXP-05)', () => {
  const works = [
    work({ id: 'w1', title: 'Consensus under partition', authors: [{ family: 'Müller', given: 'Ana' }], year: 2024, citationKey: 'muller2024consensus', tags: ['t1'] }),
    work({ id: 'w2', title: 'A paper without a key', authors: [{ family: 'Okafor', given: 'Chidi' }], year: 2023 }),
    work({ id: 'w3', title: '../../Escaping title', authors: [] }),
    work({ id: 'w4', title: 'Another', authors: [{ family: 'Okafor', given: 'C.' }], year: 2023 }),
  ];
  const pdf = utf8('%PDF-1.7 synthetic');

  it('holds every format, a manifest with digests, a README, and each PDF in its paper\u2019s folder', () => {
    const entries = portableArchive({
      works, tagName: (id) => (id === 't1' ? 'graphs' : undefined), now: new Date('2026-12-18T10:00:00Z'), missingFiles: ['w2'],
      files: [{ workId: 'w1', versionId: 'v1', fileName: 'paper.pdf', bytes: pdf, sha256: 'ab'.repeat(32) }, { workId: 'other', versionId: 'v9', fileName: 'stray.pdf', bytes: pdf, sha256: 'cd'.repeat(32) }],
    });
    expect(entries.map((e) => e.name)).toEqual([
      'README.txt', 'manifest.json', 'references.bib', 'references.ris', 'references.csl.json', 'references.csv', 'references.md', 'researchbase-works.json',
      'papers/muller2024consensus/paper.pdf',
    ]);
    const manifest = JSON.parse(text(entries[1]!.bytes as Uint8Array)) as { papers: { id: string; folder: string; files: { path: string; sha256: string; size: number }[]; fileNotIncluded: boolean }[] };
    expect(manifest.papers.map((p) => [p.id, p.folder, p.fileNotIncluded])).toEqual([
      ['w1', 'papers/muller2024consensus', false], ['w2', 'papers/Okafor 2023', true], ['w3', 'papers/Escaping title', false], ['w4', 'papers/Okafor 2023 (2)', false],
    ]);
    expect(manifest.papers[0]!.files).toEqual([{ versionId: 'v1', path: 'papers/muller2024consensus/paper.pdf', size: pdf.length, sha256: 'ab'.repeat(32) }]);
    expect(text(entries[0]!.bytes as Uint8Array)).toContain('1 paper had no file on this computer');
    expect(text(entries[3]!.bytes as Uint8Array)).toContain('Consensus under partition');
    expect(text(entries[5]!.bytes as Uint8Array)).toContain('graphs');
    // The archive is written without error and nothing in it leaves its folder.
    expect(zipStored(entries).length).toBeGreaterThan(0);
    for (const e of entries) expect(e.name.split('/')).not.toContain('..');
  });

  it('gives every paper one folder, unique without regard to case', () => {
    const folders = paperFolders([work({ id: 'a', citationKey: 'Key' }), work({ id: 'b', citationKey: 'key' }), work({ id: 'c', title: '' })]);
    expect([...folders.values()]).toEqual(['Key', 'key (2)', 'c']);
  });

  it('names each file in the manifest where the writer put it, also with long names and long folders (review M21-10)', () => {
    const key = 'k'.repeat(140);
    const both = [work({ id: 'w1', citationKey: key }), work({ id: 'w2', citationKey: key })];
    const name = `${'n'.repeat(150)}.pdf`;
    const entries = portableArchive({
      works: both, tagName: () => undefined, now: new Date('2026-12-18T10:00:00Z'),
      files: ['w1', 'w1', 'w2'].map((workId, i) => ({ workId, versionId: `v${i}`, fileName: name, bytes: utf8(`bytes ${i}`), sha256: 'ab'.repeat(32) })),
    });
    const manifest = JSON.parse(text(entries[1]!.bytes as Uint8Array)) as { papers: { folder: string; files: { path: string }[] }[] };
    const written = writtenNames(zipStored(entries));
    const paths = manifest.papers.flatMap((p) => p.files.map((f) => f.path));
    expect(new Set(paths).size).toBe(3);
    for (const path of paths) {
      expect(written).toContain(path);
      expect(path).toMatch(/\.pdf$/);
    }
    expect(manifest.papers[0]!.folder).not.toBe(manifest.papers[1]!.folder);
    for (const p of manifest.papers) for (const f of p.files) expect(f.path.startsWith(`${p.folder}/`)).toBe(true);
  });

  it('cuts a key with slashes before it is made unique, so two papers never share a folder (review M22-07)', () => {
    const long = 'a'.repeat(60);
    const both = ['1', '2'].map((n) => work({ id: `w${n}`, citationKey: `${long}/${'b'.repeat(59)}${n}` }));
    const entries = portableArchive({
      works: both, tagName: () => undefined, now: new Date('2026-12-18T10:00:00Z'),
      files: both.map((w) => ({ workId: w.id, versionId: `v-${w.id}`, fileName: 'paper.pdf', bytes: utf8(w.id), sha256: 'ab'.repeat(32) })),
    });
    const { papers } = JSON.parse(text(entries[1]!.bytes as Uint8Array)) as { papers: { folder: string; files: { path: string }[] }[] };
    expect(new Set(papers.map((p) => p.folder)).size).toBe(2);
    for (const p of papers) {
      expect(p.files.map((f) => f.path)).toEqual([`${p.folder}/paper.pdf`]);
      expect(p.folder.slice('papers/'.length).length).toBeLessThanOrEqual(100);
    }
  });

  it('names each file in the manifest where the writer put it, also when two versions share a name (review M20-06)', () => {
    const other = utf8('%PDF-1.7 other');
    const entries = portableArchive({
      works: [works[0]!], tagName: () => undefined, now: new Date('2026-12-18T10:00:00Z'),
      files: [
        { workId: 'w1', versionId: 'v1', fileName: 'paper.pdf', bytes: pdf, sha256: 'ab'.repeat(32) },
        { workId: 'w1', versionId: 'v2', fileName: 'Paper.PDF', bytes: other, sha256: 'cd'.repeat(32) },
        { workId: 'w1', versionId: 'v3', fileName: 'CON.pdf', bytes: other, sha256: 'ef'.repeat(32) },
      ],
    });
    const manifest = JSON.parse(text(entries[1]!.bytes as Uint8Array)) as { papers: { files: { versionId: string; path: string }[] }[] };
    const paths = manifest.papers[0]!.files.map((f) => f.path);
    expect(paths).toEqual(['papers/muller2024consensus/paper.pdf', 'papers/muller2024consensus/Paper (2).PDF', 'papers/muller2024consensus/_CON.pdf']);
    const written = writtenNames(zipStored(entries));
    for (const path of paths) expect(written).toContain(path);
    // Each path names its own version's bytes.
    expect(entries.find((e) => e.name === paths[1])!.bytes).toEqual(other);
    expect(new Set(written).size).toBe(written.length);
  });

  it('one of several archives: a paper’s folder has the name it was given, and a file kept elsewhere its size (review M31-01)', () => {
    const twins = [work({ id: 'a', citationKey: 'same' }), work({ id: 'b', citationKey: 'same' })];
    const folders = paperFolders(twins);
    const entries = portableArchive<string>({ works: [twins[1]!], files: [{ workId: 'b', versionId: 'v', fileName: 'p.pdf', bytes: { size: 7, crc: 1, part: 'blob' }, sha256: 'ab' }], tagName: () => undefined, folders, now: new Date(0) });
    const manifest = JSON.parse(text(entries[1]!.bytes as Uint8Array)) as { papers: { folder: string; files: { path: string; size: number }[] }[] };
    expect(manifest.papers).toMatchObject([{ folder: 'papers/same (2)', files: [{ path: 'papers/same (2)/p.pdf', size: 7 }] }]);
    expect(entries.at(-1)).toMatchObject({ name: 'papers/same (2)/p.pdf', bytes: { part: 'blob' } });
  });
});
