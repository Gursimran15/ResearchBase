import { afterEach, describe, expect, it } from 'vitest';
import type { Work } from '@researchbase/domain/types';
import { GroupWorkspace } from '../service/groupServer';
import type { FileTransport } from '../service/groupFiles';
import { removePerson, view, writePack } from './group';
import { memberIdOf } from './link';
import { joinedGroup, linkFor, syncOnce, tempDirs, type Computer } from './testing/groupKit';

const t = tempDirs();
const opened: GroupWorkspace[] = [];
afterEach(() => {
  for (const w of opened.splice(0)) w.close();
  t.cleanup();
});

const WS = 'ws-folder-group';
/**
 * These tests are of the records alone: no file is asked for, and one asked for would be refused. Files through the folder
 * are `FolderFiles` (`files.ts`), tested in `files.test.ts` and through `FolderGroups`.
 */
const noFiles: FileTransport = { send: async () => { throw new Error('No file is asked for in these tests of the records.'); } };
const refused = () => { throw new Error('a folder workspace never reaches a network'); };
const paper = (id: string, title: string): Work => ({
  id, workspaceId: 'mine', entryType: 'article', title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples', abstract: 'Synthetic.', citationKey: `key-${id}`,
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: ['mine-only'], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [],
});

async function workspaceOf(c: Computer, dir: string) {
  const l = await linkFor(c, WS);
  const v = await view(c.p, c.r);
  const person = v.state!.charter.devices.get(c.r.device)!.personKey;
  const w = await GroupWorkspace.open({
    dir, gateway: refused as never, token: async () => null,
    kept: { origin: 'folder://group', serverKey: 'folder', workspaceId: WS, memberId: memberIdOf(person), deviceId: c.r.device, name: 'Reading group' },
    link: { records: l.link, files: noFiles, verify: l.verify, conflicts: () => l.link.takeConflicts() },
  });
  opened.push(w);
  return { w, link: l.link };
}

describe('a group workspace over a folder link (D-181)', () => {
  it('a paper A adds to a project reaches B; changes made apart to different fields both stay; one field gives B a conflict to settle', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const wa = await workspaceOf(a, t.path('ws-a'));
    const wb = await workspaceOf(b!, t.path('ws-b'));
    const project = await wa.link.createProject('Caching');
    expect(await wa.w.exchange()).toMatchObject({ status: 'done' });
    // The folder says who and what there is, as a server's directory does.
    const dir = wa.w.library.view().directory!;
    expect(dir.projects.map((p) => [p.id, p.name, p.role])).toEqual([[project, 'Caching', 'owner']]);
    expect(dir.people.map((p) => [p.name, p.role]).sort()).toEqual([['Ada', 'owner'], ['Person 1', 'researcher']]);
    wa.w.library.add([paper('mine-1', 'Caches in the small')], project, null);
    expect(await wa.w.exchange()).toMatchObject({ status: 'done' });
    await syncOnce(a);
    await syncOnce(b!);
    expect(await wb.w.exchange()).toMatchObject({ status: 'done' });
    const there = wb.w.library.view().papers;
    expect(there.map((p) => p.title)).toEqual(['Caches in the small']);
    expect(JSON.stringify(there)).not.toContain('mine-only');

    // Apart: A corrects the venue, B the year.
    const id = there[0]!.id;
    wa.w.library.change({ do: 'edit', workId: id, patch: { venue: 'Conference' }, seen: { venue: 'Journal of Examples' } });
    wb.w.library.change({ do: 'edit', workId: id, patch: { year: 2025 }, seen: { year: 2024 } });
    expect(await wa.w.exchange()).toMatchObject({ status: 'done' });
    expect(await wb.w.exchange()).toMatchObject({ status: 'done' });
    for (const c of [a, b!, a, b!]) await syncOnce(c);
    for (const w of [wa.w, wb.w]) {
      expect(await w.exchange()).toMatchObject({ status: 'done' });
      expect(w.library.view().papers[0]).toMatchObject({ venue: 'Conference', year: 2025 });
      expect(w.counts().conflicts).toBe(0);
    }

    // Apart again, both on the title: each shows the same title, and the one whose title is not shown has a conflict
    // to settle; the other has none (ADR 0062 §8.1, §8.9).
    wa.w.library.change({ do: 'edit', workId: id, patch: { title: 'Title from A' }, seen: { title: 'Caches in the small' } });
    wb.w.library.change({ do: 'edit', workId: id, patch: { title: 'Title from B' }, seen: { title: 'Caches in the small' } });
    expect(await wa.w.exchange()).toMatchObject({ status: 'done' });
    expect(await wb.w.exchange()).toMatchObject({ status: 'done' });
    for (const c of [a, b!, a, b!]) await syncOnce(c);
    const titles: string[] = [];
    const conflicts: number[] = [];
    for (const w of [wa.w, wb.w]) {
      expect(await w.exchange()).toMatchObject({ status: 'done' });
      titles.push(w.library.view().papers[0]!.title);
      conflicts.push(w.counts().conflicts);
    }
    expect(titles[0]).toBe(titles[1]);
    expect(['Title from A', 'Title from B']).toContain(titles[0]);
    expect(conflicts).toEqual(titles[0] === 'Title from A' ? [0, 1] : [1, 0]);
  });

  it('A removes B: B’s workspace locks and removes what it held; B cannot read what A writes after; what B writes after counts for no one', async () => {
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    const wa = await workspaceOf(a, t.path('ws-a'));
    const wb = await workspaceOf(b!, t.path('ws-b'));
    const project = await wa.link.createProject('Caching');
    await wa.w.exchange();
    wa.w.library.add([paper('mine-1', 'Before the removal')], project, null);
    await wa.w.exchange();
    await syncOnce(a);
    await syncOnce(b!);
    expect(await wb.w.exchange()).toMatchObject({ status: 'done' });
    expect(wb.w.library.view().papers.map((p) => p.title)).toEqual(['Before the removal']);

    const person = (await view(b!.p, b!.r)).state!.charter.devices.get(b!.r.device)!.personKey;
    a.r = await removePerson(a.p, a.r, person);
    wa.w.library.add([paper('mine-2', 'After the removal')], project, null);
    expect(await wa.w.exchange()).toMatchObject({ status: 'done' });
    // B, still able to open the folder (the provider's sharing is not ResearchBase's), writes once more.
    const late = await writePack(b!.p, b!.r, [{ record: 'late-0001', body: { kind: 'work', project: null, body: { title: 'Written after' }, at: '2026-12-29T00:00:00Z' } }]);
    b!.r = late.record;
    for (const c of [a, b!, a, b!]) await syncOnce(c);

    const vb = await view(b!.p, b!.r);
    expect(vb.state!.charter.devices.get(b!.r.device)!.state).not.toBe('active');
    // The pack A wrote after the removal is under the new epoch, whose key B was never given.
    expect([...vb.unreadable.values()].reduce((x, y) => x + y, 0)).toBeGreaterThan(0);
    expect(await wb.w.exchange()).toMatchObject({ status: 'locked' });
    expect(wb.w.locked).toBe(true);

    const va = await view(a.p, a.r);
    expect(va.state!.validPacks.has(late.id)).toBe(false);
    expect(await wa.w.exchange()).toMatchObject({ status: 'done' });
    expect(wa.w.library.view().papers.map((p) => p.title).sort()).toEqual(['After the removal', 'Before the removal']);
    expect(wa.w.library.view().directory!.people.map((p) => p.name)).toEqual(['Ada']);
  });
});
