import { locateQuote } from '@researchbase/domain/document';
import { AI_SEED, DOCUMENTS, EDGES, EXTERNAL, VERSIONS, WORKS, ZOTERO_FIXTURE, type ZoteroCollectionNode } from './papers';

const workIds = new Set(WORKS.map((w) => w.id));

function unique(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

describe('synthetic corpus', () => {
  it('has unique work and version ids', () => {
    expect(unique(WORKS.map((w) => w.id))).toBe(true);
    expect(unique(VERSIONS.map((v) => v.id))).toBe(true);
    expect(WORKS.length).toBeGreaterThanOrEqual(25);
  });

  it('gives every work a pdf version and points versions at existing works', () => {
    for (const v of VERSIONS) expect(workIds.has(v.workId)).toBe(true);
    for (const w of WORKS) expect(VERSIONS.some((v) => v.workId === w.id && v.kind === 'pdf')).toBe(true);
    for (const v of VERSIONS) expect(v.fileHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('marks exactly the body papers as having a body', () => {
    const withBody = WORKS.filter((w) => w.hasBody).map((w) => w.id).sort();
    expect(withBody).toEqual(['w-cdnmeasure', 'w-hashring', 'w-lattice', 'w-rov', 'wp-lattice']);
    for (const id of withBody) expect(DOCUMENTS.some((d) => d.workId === id)).toBe(true);
  });

  it('uses only the reserved test DOI prefix', () => {
    for (const w of WORKS) if (w.doi) expect(w.doi.startsWith('10.5555/')).toBe(true);
    for (const x of EXTERNAL) if (x.doi) expect(x.doi.startsWith('10.5555/')).toBe(true);
  });

  it('exercises key edge cases: an empty key, a corporate author, accents, acronyms with an ampersand', () => {
    expect(WORKS.some((w) => w.citationKey === '')).toBe(true);
    expect(WORKS.some((w) => w.authors.some((a) => a.corporate))).toBe(true);
    expect(WORKS.some((w) => w.authors.some((a) => /[^\x00-\x7f]/.test(a.family)))).toBe(true);
    expect(WORKS.some((w) => /\b[A-Z]{3,}\b/.test(w.title) && w.title.includes('&'))).toBe(true);
    const statuses = new Set(WORKS.map((w) => w.status));
    for (const s of ['published', 'preprint', 'under-review', 'accepted', 'unpublished']) expect(statuses.has(s as never)).toBe(true);
  });

  it('links documents to existing works and versions with unique piece and block ids', () => {
    for (const d of DOCUMENTS) {
      expect(workIds.has(d.workId)).toBe(true);
      const v = VERSIONS.find((x) => x.id === d.versionId);
      expect(v?.workId).toBe(d.workId);
      expect(unique(d.pieces.map((p) => p.id))).toBe(true);
      expect(unique(d.pieces.flatMap((p) => p.blocks.map((b) => b.id)))).toBe(true);
      const pages = d.pieces.map((p) => p.page);
      expect([...pages].sort((a, b) => a - b)).toEqual(pages);
    }
  });

  it('uses the latest pdf version for Lattice', () => {
    expect(DOCUMENTS.find((d) => d.workId === 'w-lattice')?.versionId).toBe('v-lattice-2');
  });

  it('locates every seeded quotation exactly once in its piece', () => {
    for (const [workId, seed] of Object.entries(AI_SEED)) {
      const doc = DOCUMENTS.find((d) => d.workId === workId);
      expect(doc, workId).toBeDefined();
      const check = (pieceId: string, quote: string) => {
        expect(doc!.pieces.some((p) => p.id === pieceId), `${workId}:${pieceId}`).toBe(true);
        expect(locateQuote(doc!, quote, pieceId), `${workId}:${pieceId}: ${quote}`).not.toBeNull();
      };
      for (const h of seed.highlights) check(h.pieceId, h.quote);
      for (const [pieceId, entries] of Object.entries(seed.ladder)) for (const e of entries) check(pieceId, e.supportQuote);
      for (const n of seed.nuggets) check(n.pieceId, n.quote);
      for (const s of [...seed.critical.strengths, ...seed.critical.weaknesses]) check(s.pieceId, s.quote);
      for (const op of seed.openProblems) expect(seed.nuggets[op.nuggetIndex]).toBeDefined();
    }
  });

  it('gives Lattice a full seed: all categories, a figure highlight and a ladder for every piece', () => {
    const seed = AI_SEED['w-lattice']!;
    const doc = DOCUMENTS.find((d) => d.workId === 'w-lattice')!;
    expect(seed.highlights.length).toBeGreaterThanOrEqual(10);
    expect(new Set(seed.highlights.map((h) => h.category))).toEqual(new Set(['question', 'claim', 'evidence', 'assumption']));
    const figureIds = doc.pieces.filter((p) => p.kind === 'figure').map((p) => p.id);
    expect(figureIds.length).toBeGreaterThanOrEqual(2);
    expect(seed.highlights.some((h) => figureIds.includes(h.pieceId))).toBe(true);
    for (const piece of doc.pieces) expect(seed.ladder[piece.id], piece.id).toBeDefined();
    expect(seed.nuggets).toHaveLength(5);
    expect(seed.openProblems).toHaveLength(3);
    expect(AI_SEED['wp-lattice']).toBe(seed);
  });

  it('keeps graph edges between existing works, citations never self-referential', () => {
    expect(unique(EDGES.map((e) => e.id))).toBe(true);
    for (const e of EDGES) {
      expect(workIds.has(e.from), e.from).toBe(true);
      expect(workIds.has(e.to), e.to).toBe(true);
      if (e.kind === 'cites') expect(e.from).not.toBe(e.to);
      if (e.kind === 'similar') expect(e.score).toBeGreaterThan(0);
      // Personal and group workspaces are never linked.
      const wf = WORKS.find((w) => w.id === e.from)!.workspaceId;
      const wt = WORKS.find((w) => w.id === e.to)!.workspaceId;
      expect(wf).toBe(wt);
    }
    for (const kind of ['cites', 'similar', 'researcher', 'ai-suggested'] as const) expect(EDGES.some((e) => e.kind === kind)).toBe(true);
  });

  it('provides discovery results with valid duplicates and the two echo-chamber lists', () => {
    expect(unique(EXTERNAL.map((x) => x.id))).toBe(true);
    for (const x of EXTERNAL) {
      if (x.duplicateOf) expect(workIds.has(x.duplicateOf)).toBe(true);
      for (const c of x.connectsTo) expect(workIds.has(c)).toBe(true);
      expect(x.score).toBeGreaterThanOrEqual(0);
      expect(x.score).toBeLessThanOrEqual(1);
    }
    expect(EXTERNAL.filter((x) => x.duplicateOf).length).toBe(2);
    expect(EXTERNAL.filter((x) => x.relation === 'outside-interests')).toHaveLength(5);
    expect(EXTERNAL.filter((x) => x.relation === 'random-below-cut')).toHaveLength(5);
  });

  it('has a consistent simulated Zotero library', () => {
    const itemKeys = new Set(ZOTERO_FIXTURE.items.map((i) => i.key));
    expect(itemKeys.size).toBe(ZOTERO_FIXTURE.items.length);
    const referenced: string[] = [];
    const walk = (n: ZoteroCollectionNode, depth: number): number => {
      referenced.push(...n.itemKeys);
      return Math.max(depth, ...n.children.map((c) => walk(c, depth + 1)));
    };
    const personal = ZOTERO_FIXTURE.libraries.find((l) => l.kind === 'personal')!;
    expect(Math.max(...personal.collections.map((c) => walk(c, 1)))).toBeGreaterThanOrEqual(3);
    for (const lib of ZOTERO_FIXTURE.libraries.filter((l) => l.kind === 'group')) lib.collections.forEach((c) => walk(c, 1));
    for (const k of referenced) expect(itemKeys.has(k), k).toBe(true);
    // One item in two collections.
    expect(referenced.length).toBeGreaterThan(new Set(referenced).size);
    for (const i of ZOTERO_FIXTURE.items) if (i.duplicateOfWorkId) expect(workIds.has(i.duplicateOfWorkId)).toBe(true);
    expect(ZOTERO_FIXTURE.items.filter((i) => i.duplicateOfWorkId).length).toBe(2);
    expect(ZOTERO_FIXTURE.items.some((i) => !i.hasPdf)).toBe(true);
    expect(ZOTERO_FIXTURE.items.some((i) => i.bbtKey && i.bbtKey !== i.citationKey)).toBe(true);
  });
});
