import { decideFileSharing } from './sharing/rights';
import { backlinks, missingTargets, parseLinks, renameLinks, unlinkedMentions } from './wiki/links';
import { locateQuote, type PaperDocument } from './document';
import type { WikiPage } from './types';

describe('decideFileSharing (review P0-2)', () => {
  const base = { licence: '', audience: 'group' as const, unpublished: false, institutionApprovedExternalStore: false, projectPolicy: 'any-audience' as const, uploaderConfirmed: true };
  it('never uploads bytes when rights are unknown or publisher-restricted', () => {
    expect(decideFileSharing({ ...base, basis: 'unknown' }).share).toBe('link-only');
    expect(decideFileSharing({ ...base, basis: 'publisher-restricted' }).share).toBe('link-only');
  });
  it('shares recognised open licences and rejects unrecognised ones', () => {
    expect(decideFileSharing({ ...base, basis: 'open-licence', licence: 'CC BY 4.0' }).share).toBe('file');
    expect(decideFileSharing({ ...base, basis: 'open-licence', licence: 'CC0 1.0' }).share).toBe('file');
    expect(decideFileSharing({ ...base, basis: 'open-licence', licence: 'free to read' }).share).toBe('link-only');
    // arXiv's distribution licence gives readers no redistribution right.
    expect(decideFileSharing({ ...base, basis: 'open-licence', licence: 'arXiv non-exclusive' }).share).toBe('link-only');
  });
  it('blocks unpublished work without institutional approval for the external store', () => {
    expect(decideFileSharing({ ...base, basis: 'own-work', unpublished: true }).share).toBe('blocked');
    expect(decideFileSharing({ ...base, basis: 'own-work', unpublished: true, institutionApprovedExternalStore: true }).share).toBe('file');
  });
});

describe('decideFileSharing under owner decision D-46 (B-32)', () => {
  const base = { licence: 'CC BY 4.0', basis: 'open-licence' as const, audience: 'group' as const, unpublished: false, institutionApprovedExternalStore: false, projectPolicy: 'any-audience' as const, uploaderConfirmed: true };
  it('treats institutional subscription access as no right to redistribute, whatever the policy and confirmation', () => {
    for (const audience of ['group', 'selected'] as const) {
      const d = decideFileSharing({ ...base, basis: 'institutional-licence', licence: 'Institutional licence', audience });
      expect(d.share).toBe('link-only');
      expect(d.explanation).toMatch(/does not permit passing the file on/);
    }
  });
  it('needs the administrator’s policy for this project and audience; absent means no files', () => {
    expect(decideFileSharing({ ...base, projectPolicy: undefined }).share).toBe('link-only');
    expect(decideFileSharing({ ...base, projectPolicy: 'none' }).explanation).toMatch(/administrator has not allowed/);
    expect(decideFileSharing({ ...base, projectPolicy: 'selected-members', audience: 'group' }).share).toBe('link-only');
    expect(decideFileSharing({ ...base, projectPolicy: 'selected-members', audience: 'selected' }).share).toBe('file');
  });
  it('needs the uploader’s confirmation when everything else allows the file, and only then', () => {
    expect(decideFileSharing({ ...base, uploaderConfirmed: false }).share).toBe('needs-confirmation');
    expect(decideFileSharing({ ...base, uploaderConfirmed: false, basis: 'unknown' }).share).toBe('link-only');
    expect(decideFileSharing({ ...base, uploaderConfirmed: false, projectPolicy: 'none' }).share).toBe('link-only');
    expect(decideFileSharing({ ...base, uploaderConfirmed: true }).share).toBe('file');
  });
  it('still blocks unpublished work without the institution’s approval, before anything else', () => {
    expect(decideFileSharing({ ...base, basis: 'own-work', unpublished: true, projectPolicy: 'none', uploaderConfirmed: false }).share).toBe('blocked');
  });
});

const page = (id: string, title: string, body: string): WikiPage => ({ id, workspaceId: 'ws', title, body, tags: [], parentId: null, audience: { kind: 'private' }, history: [], updatedAt: '', updatedBy: '', serverVersion: 0 });

describe('wiki links (REQ-WIKI-01/03)', () => {
  const pages = [
    page('a', 'Cache admission', 'See [[Eviction]] and [[eviction|the eviction page]] and ![[paper:w1#fig2]].'),
    page('b', 'Eviction', 'Back to [[Cache admission]].'),
    page('c', 'Notes', 'Plain mention of eviction without a link. [[Missing page]]'),
  ];
  it('parses links, labels, fragments and embeds', () => {
    const l = parseLinks(pages[0]!.body);
    expect(l.map((x) => [x.target, x.label, x.embed, x.fragment])).toEqual([
      ['Eviction', null, false, null],
      ['eviction', 'the eviction page', false, null],
      ['paper:w1', null, true, 'fig2'],
    ]);
  });
  it('computes backlinks case-insensitively and unlinked mentions', () => {
    expect(backlinks(pages, pages[1]!).map((p) => p.id)).toEqual(['a']);
    expect(unlinkedMentions(pages, pages[1]!).map((p) => p.id)).toEqual(['c']);
  });
  it('rewrites links on rename, keeping labels and fragments', () => {
    const changed = renameLinks(pages, 'b', 'Eviction policies');
    expect(changed.map((p) => p.id)).toEqual(['a']);
    expect(changed[0]!.body).toBe('See [[Eviction policies]] and [[Eviction policies|the eviction page]] and ![[paper:w1#fig2]].');
  });
  it('lists missing targets', () => {
    expect(missingTargets(pages, pages[2]!)).toEqual(['Missing page']);
  });
});

describe('locateQuote (review P1-6)', () => {
  const doc: PaperDocument = {
    workId: 'w', versionId: 'v',
    pieces: [
      { id: 's1', kind: 'section', number: '1', title: 'Intro', page: 1, blocks: [{ kind: 'p', id: 'p1', text: 'The cache is warm. The cache is warm. Latency drops by 12%.' }] },
      { id: 's2', kind: 'section', number: '2', title: 'Eval', page: 2, blocks: [{ kind: 'p', id: 'p2', text: 'Latency does not drop by 12%.' }] },
    ],
  };
  it('verifies a quote only when it occurs exactly once', () => {
    expect(locateQuote(doc, 'The cache is warm.', 's1')).toBeNull();
    expect(locateQuote(doc, 'Latency drops by 12%.', 's1')).toMatchObject({ pieceId: 's1' });
  });
  it('never alters signs or negation when matching', () => {
    expect(locateQuote(doc, 'Latency drops by 12%.', 's2')).toBeNull();
    expect(locateQuote(doc, 'Latency does not drop by 12%.')).toMatchObject({ pieceId: 's2' });
  });
  it('rejects quotes too short to be meaningful', () => {
    expect(locateQuote(doc, 'warm')).toBeNull();
  });
});
