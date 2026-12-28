import { describe, expect, it } from 'vitest';
import type { GroupLibraryView, GroupPaper, PaperKeep } from '@researchbase/domain/groupLibrary';
import { KEEP_CHOICES, whyNotPaper, whyPaper, whyPlace } from './whyKept';

// REQ-SYNC-15, TC-SYN-08: why a group's paper or place is, or is not, on this computer. The `because` strings are the
// ones the core makes (domain `sync/scope.ts` effectiveSync with `groupKeeping.ts` labels, core `groupKeeping.ts`),
// not invented ones (review R5-5-06); the core's side is tested in packages/server `desktopKeeping.test.ts`.
const ALL = 'Inherited from the setting for all groups';
const keep = (o: Partial<PaperKeep> = {}): PaperKeep => ({ residency: 'on-demand', because: ALL, words: true, own: null, ...o });
const files = (o: Partial<NonNullable<PaperKeep['files']>> = {}) => ({ pdfs: true, supplements: true, asked: true, listed: 2, here: 2, ...o });
const view = (o: { onlineOnly?: boolean } = {}): GroupLibraryView => ({
  workspaceId: 'w', memberId: 'm', papers: [], trash: [],
  directory: { people: [], projects: [{ id: 'p1', name: 'Methods', visibility: 'group', ownerId: 'm', role: 'researcher' }, { id: 'p2', name: 'Reading', visibility: 'group', ownerId: 'm', role: 'researcher', ...(o.onlineOnly ? { onlineOnly: true as const } : {}) }] },
  folders: [{ id: 'f1', projectId: 'p1', parentId: null, name: 'Surveys' }],
  keeping: {
    group: keep(),
    projects: { p1: keep({ residency: 'offline', because: 'Inherited from the project “Methods”' }), p2: keep({ residency: o.onlineOnly ? 'online-only' : 'metadata', because: o.onlineOnly ? "Inherited from the setting for this group (limited by the project's online-only policy)" : 'Inherited from the setting for this group' }) },
    folders: { f1: { ...keep({ residency: 'not-synced', because: 'Excluded by the folder “Surveys”' }), below: true } },
    excluded: [],
  },
});
const paper = (o: Partial<GroupPaper> = {}): GroupPaper => ({
  id: 'w1', title: 'A synthetic paper', authors: [], year: 2024, venue: '', citationKey: 'k', entryType: 'article', status: 'published', unsent: false,
  places: [{ projectId: 'p1', folderId: null }], keep: keep({ residency: 'offline', because: 'Inherited from the project “Methods”', files: files() }), ...o,
});

describe('why a paper is here', () => {
  it('says the setting, what it means, the rule it comes from, and the files that are here', () => {
    const w = whyPaper(paper(), view());
    expect(w.here).toBe(true);
    expect(w.title).toBe('Why is “A synthetic paper” here?');
    expect(w.lines).toEqual([
      'On this computer: Always available offline. That is, its files are fetched by themselves and open without the server, with what is said about it.',
      'Why: inherited from the project “Methods”.',
      '2 of its 2 files are on this computer now.',
    ]);
  });

  it('files never asked for are not said to be none (review R5-5-01)', () => {
    const p = paper({ keep: keep({ files: files({ asked: false, listed: 0, here: 0 }) }) });
    const lines = whyPaper(p, view()).lines;
    expect(lines).toContain('Its files have not been asked for on this computer yet: they are listed when you open Files… or read the paper.');
    expect(lines.join(' ')).not.toMatch(/no file/);
    // Asked, and none: said so.
    expect(whyPaper(paper({ keep: keep({ files: files({ listed: 0, here: 0 }) }) }), view()).lines).toContain('It has no file you can open in the group, as last listed here.');
  });

  it('a paper in several places: each place and what it keeps, and which counts', () => {
    const p = paper({ places: [{ projectId: 'p1', folderId: null }, { projectId: 'p2', folderId: null }] });
    expect(whyPaper(p, view()).lines[2]).toBe('It is in 2 places: Methods (Always available offline); Reading (Metadata only). The one that keeps most counts.');
    const own = paper({ places: p.places, keep: keep({ residency: 'metadata', because: 'Set for this paper', own: 'metadata' }) });
    expect(whyPaper(own, view()).lines[2]).toMatch(/The setting for the paper itself comes first\.$/);
  });

  it('several places with a project kept online only: the cap is named, not "the one that keeps most" (review R5-5-09)', () => {
    const p = paper({ places: [{ projectId: 'p1', folderId: null }, { projectId: 'p2', folderId: null }], keep: keep({ residency: 'online-only', because: "Inherited from the project “Methods” (limited by the project's online-only policy)", capped: true, files: files({ listed: 1, here: 0 }) }) });
    const lines = whyPaper(p, view({ onlineOnly: true })).lines;
    expect(lines[2]).toBe('It is in 2 places: Methods (Always available offline); Reading (Online only). The one that keeps most would count, but a project kept online only limits it.');
    expect(lines).toContain('The project “Reading” is kept online only, by its administrators: no computer keeps its files or what is said in it after use, whatever is set here.');
    // Capped by the server alone, without a project of the directory saying so: the same rule is named.
    const served = paper({ places: p.places, keep: keep({ residency: 'online-only', because: "Inherited from the project “Methods” (limited by a project's online-only policy)", capped: true }) });
    expect(whyPaper(served, view()).lines[2]).toMatch(/limits it\.$/);
  });

  it('a folder of a place is named with its project; a folder’s own setting is the one shown', () => {
    const p = paper({ places: [{ projectId: 'p1', folderId: 'f1' }, { projectId: 'p2', folderId: null }] });
    expect(whyPaper(p, view()).lines[2]).toBe('It is in 2 places: Methods › Surveys (Excluded); Reading (Metadata only). The one that keeps most counts.');
  });

  it('a project kept online only is named as the limit, and the kinds of content are not blamed', () => {
    const p = paper({ places: [{ projectId: 'p2', folderId: null }], keep: keep({ residency: 'online-only', because: "Inherited from the setting for this group (limited by the project's online-only policy)", files: files({ listed: 1, here: 0 }) }) });
    const lines = whyPaper(p, view({ onlineOnly: true })).lines;
    expect(lines).toContain('The project “Reading” is kept online only, by its administrators: no computer keeps its files or what is said in it after use, whatever is set here.');
    expect(lines).toContain('Its file is not on this computer now.');
    expect(lines.join(' ')).not.toMatch(/Kinds of content/);
  });

  it('kinds of content turned off are named when the setting would keep them', () => {
    const p = paper({ keep: keep({ residency: 'offline', because: 'Set for this paper', own: 'offline', words: false, files: files({ pdfs: false, listed: 1, here: 1 }) }) });
    const lines = whyPaper(p, view()).lines;
    expect(lines).toContain('Of what this setting keeps, PDFs are not kept for any group on this computer (Sync and storage › Kinds of content to keep here).');
    expect(lines).toContain('Its file is on this computer now.');
    expect(lines).toContain('Of what this setting keeps, what is said about it (shared notes, discussions, pages, reading sessions) is not kept here: Sync and storage › Kinds of content to keep here.');
    const both = paper({ keep: keep({ files: files({ pdfs: false, supplements: false, listed: 3, here: 0 }) }) });
    expect(whyPaper(both, view()).lines).toContain('Of what this setting keeps, PDFs and supplements are not kept for any group on this computer (Sync and storage › Kinds of content to keep here).');
  });

  it('a paper still listed although excluded says why it is still here (review R5-5-04)', () => {
    const out = keep({ residency: 'not-synced', because: 'Excluded by the project “Methods”', files: files() });
    expect(whyPaper(paper({ keep: out, unsent: true }), view()).lines).toEqual([
      'Set to Excluded on this computer. Why: excluded by the project “Methods”.',
      'It is still listed because it has changes of yours that were not sent. It goes once they have reached the group.',
    ]);
    expect(whyPaper(paper({ keep: out }), view()).lines[1]).toMatch(/^It is still listed because something of it waits here: a change not yet sent, a decision of yours, or a place of it that cannot be used now/);
    expect(whyPaper(paper({ keep: out }), view()).lines.join(' ')).not.toMatch(/not listed/);
  });

  it('a paper before the server has said what there is', () => {
    const { keep: _, ...bare } = paper();
    expect(whyPaper(bare, view()).lines).toEqual(['What this computer keeps is not known until the group’s server has said what there is.']);
  });

  it('the choices are named as the owner listed them, and Excluded only where it is offered (review R5-5-09)', () => {
    for (const c of ['everything', 'project', 'folder', 'paper', 'Always available offline', 'On demand', 'Metadata only', 'Online only', 'Excluded']) expect(KEEP_CHOICES).toContain(c);
    expect(KEEP_CHOICES).toMatch(/everything \(all groups, in Sync and storage\) as Always available offline, On demand, Metadata only or Online only, and for this group, a project, a folder or a paper also as Excluded/);
  });
});

describe('why a paper is not here', () => {
  it('excluded by itself: says so and where to include it again', () => {
    const w = whyNotPaper({ id: 'w2', places: [{ projectId: 'p1', folderId: null }], own: true }, view());
    expect(w.here).toBe(false);
    expect(w.lines[1]).toBe('Why: it was excluded by itself.');
    expect(w.lines[2]).toBe('It is included again with the button “Include one paper again”, beside the count of excluded papers.');
  });

  it('excluded by its places: names each place that excludes it', () => {
    const w = whyNotPaper({ id: 'w2', places: [{ projectId: 'p1', folderId: 'f1' }], own: false }, view());
    expect(w.lines[1]).toBe('Why: every place it is in is excluded here (Methods › Surveys: excluded by the folder “Surveys”).');
    expect(w.lines.at(-1)).toBe('For one excluded with its place, choose another setting for that project or folder.');
  });

  it('several excluded papers: each one’s reason, without titles, which are not here (review R5-5-09)', () => {
    const w = whyNotPaper([{ id: 'a', places: [{ projectId: 'p1', folderId: null }], own: true }, { id: 'b', places: [{ projectId: 'p1', folderId: 'f1' }], own: false }], view());
    expect(w.title).toBe('Why are 2 papers not here?');
    expect(w.lines.slice(1, 3)).toEqual(['1 paper: it was excluded by itself.', '1 paper: every place it is in is excluded here (Methods › Surveys: excluded by the folder “Surveys”).']);
    expect(w.lines).toContain('1 of them is included again with the button “Include one paper again”, beside the count of excluded papers.');
  });

  it('many excluded papers: one line for each reason, with how many have it (review R5-5b-03)', () => {
    const byPlace = Array.from({ length: 212 }, (_, i) => ({ id: `p${i}`, places: [{ projectId: 'p1', folderId: 'f1' }], own: false }));
    const byItself = Array.from({ length: 3 }, (_, i) => ({ id: `s${i}`, places: [{ projectId: 'p1', folderId: null }], own: true }));
    const w = whyNotPaper([...byPlace, ...byItself], view());
    expect(w.title).toBe('Why are 215 papers not here?');
    expect(w.lines).toEqual([
      'Not on this computer: Excluded. Nothing of them is kept here, and they are not listed, so not even their titles are here. Other members and your other computers are not affected.',
      '212 papers: every place each is in is excluded here (Methods › Surveys: excluded by the folder “Surveys”).',
      '3 papers: each was excluded by itself.',
      '3 of them are included again with the button “Include 3 papers again”, beside the count of excluded papers.',
      'For one excluded with its place, choose another setting for that project or folder.',
    ]);
  });
});

describe('why a place is kept as it is', () => {
  it('says what a paper filed there gets, and why, with the project’s limit', () => {
    const v = view({ onlineOnly: true });
    const w = whyPlace(v.keeping!.projects['p2']!, 'the project “Reading”', v, 'p2');
    expect(w.lines[0]).toBe('Papers filed in the project “Reading”: Online only. That is, their details are here; their files and what is said about them are shown while the server answers, and not kept.');
    expect(w.lines[1]).toBe("Why: inherited from the setting for this group (limited by the project's online-only policy).");
    expect(w.lines).toContain('The project “Reading” is kept online only, by its administrators: no computer keeps its files or what is said in it after use, whatever is set here.');
  });

  it('an excluded folder', () => {
    const v = view();
    const w = whyPlace(v.keeping!.folders['f1']!, 'the folder “Surveys”', v, 'p1');
    expect(w.here).toBe(false);
    expect(w.lines[0]).toBe('Papers filed in the folder “Surveys”: Excluded. That is, nothing of them is kept here, and they are not listed.');
  });
});
