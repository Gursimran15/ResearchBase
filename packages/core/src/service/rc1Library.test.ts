import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Id, Work } from '@researchbase/domain/types';
import { WORKSPACE_MIGRATIONS } from '../db/migrations';
import { tempDir } from '../testing';
import { LocalCore } from './localCore';
import { stageRestore } from './restore';

/**
 * A library that 1.0.0-rc.1 made: its own code (commit 9e09f8f) wrote it with synthetic papers, and only the path of its
 * backups was replaced. It must open with nothing lost, nothing confirmed and no key changed, and so must its backup.
 */
let t: ReturnType<typeof tempDir>;
let core: LocalCore | null = null;
let expected: { ids: Record<string, Id>; works: Record<Id, Work> };
let tick = 0;
const open = async () => (core = await LocalCore.open({ dataDir: t.dir, now: () => new Date(Date.UTC(2026, 11, 20, 9, 0, tick++)).toISOString() }));

beforeEach(() => {
  t = tempDir('rb-rc1-');
  tick = 0;
  const files = JSON.parse(gunzipSync(fs.readFileSync(path.join(import.meta.dirname, '../fixtures/library-1.0.0-rc.1.json.gz'))).toString('utf8')) as Record<string, string>;
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(t.dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }
  expected = JSON.parse(fs.readFileSync(path.join(t.dir, 'expected.json'), 'utf8')) as typeof expected;
});
afterEach(() => { core?.close(); core = null; t.cleanup(); });

const work = (id: Id) => core!.getSnapshot().works.find((w) => w.work.id === id)!.work;
const workspace = () => path.join(t.dir, 'workspaces', fs.readdirSync(path.join(t.dir, 'workspaces'))[0]!);

async function isWhole() {
  const { ids, works } = expected;
  const snap = core!.getSnapshot();
  expect(snap.works.map((w) => w.work.id).sort()).toEqual(Object.keys(works).sort());
  for (const [id, was] of Object.entries(works)) {
    const { keyAliases, ...now } = work(id);
    expect({ ...now, keyAliases: keyAliases.filter((k) => was.keyAliases.includes(k)) }).toEqual(was);
    expect(now.statusConfirmed).toBeUndefined();
  }
  // The key that version proposed for the only paper it can mean; none where two papers share it, or a status was made up.
  expect(work(ids.single!)).toMatchObject({ citationKey: '', keyAliases: ['anonpaging'] });
  expect([work(ids.sharedA!).keyAliases, work(ids.sharedB!).keyAliases]).toEqual([[], []]);
  expect(work(ids.draft!).status).toBe('unpublished');
  expect(snap.sharedKeys.map((s) => [s.key, s.same, [...s.workIds].sort()])).toEqual(expect.arrayContaining([
    ['anoncaches', false, [ids.sharedA!, ids.sharedB!].sort()], ['sample2020trees', true, [ids.sameA!, ids.sameB!].sort()],
  ]));
  expect(snap.sharedKeys).toHaveLength(2);
  // Files, notes, reading and places.
  const single = snap.works.find((w) => w.work.id === ids.single)!;
  expect((await core!.readVersion(single.versions[0]!.version.id)).bytes.length).toBeGreaterThan(500);
  expect(single.reader?.pass1.fiveCs.category.text).toBe('Written in the old version');
  core!.focusWorks([ids.single!]);
  expect(core!.getSnapshot().annotations.map((a) => a.body)).toEqual(['A note of the old version']);
  expect([single.projectIds.length, single.collectionIds.length]).toEqual([1, 1]);
  expect(core!.trashedWorks().map((w) => w.id)).toEqual(expect.arrayContaining([ids.trashed, ids.merged]));
}

describe('a library of 1.0.0-rc.1', () => {
  it('opens whole after a copy was made, once: nothing is given again at the next start', async () => {
    await open();
    await isWhole();
    const copies = fs.readdirSync(path.join(workspace(), 'backups'));
    expect(copies).toEqual([expect.stringMatching(/^workspace-schema13-.*\.db$/)]);
    const before = JSON.stringify(core!.getSnapshot().works);
    core!.close();
    await open();
    expect(JSON.stringify(core!.getSnapshot().works)).toBe(before);
    expect(fs.readdirSync(path.join(workspace(), 'backups'))).toEqual(copies);
    expect(WORKSPACE_MIGRATIONS.length).toBe(16);
    // Its papers can be read again: the texts it kept are there, and no checked paper changes (schema 15).
    const papers = core!.getSnapshot().works.map((w) => structuredClone(w.work));
    const again = await core!.readDetailsAgain(papers.map((w) => w.id));
    expect(again.noText + again.checked + again.same + again.changed.length).toBe(papers.length);
    for (const w of papers) if (!w.metadataReview) expect(work(w.id)).toEqual(w);
  });

  it('its backup is restored and brought up to date in the same way', async () => {
    stageRestore(t.dir, fs.readdirSync(path.join(t.dir, 'backups'))[0]!, '2026-12-20T09:00:00.000Z');
    await open();
    expect(core!.getSnapshot().notices.map((n) => n.text).join()).toContain('Restored the backup of 2026-12-19');
    await isWhole();
  });

  it('a paper that gets its authors keeps what it was cited by, and the person decides what a shared key means', async () => {
    await open();
    const { single, sharedA, sharedB, sameA, sameB } = expected.ids as Record<string, Id>;
    await core!.updateWork(single!, { authors: [{ given: 'Ada', family: 'Example' }], year: 2018 });
    expect(work(single!)).toMatchObject({ citationKey: 'example2018paging', keyAliases: ['anonpaging'] });

    await expect(core!.settleSharedKey('anoncaches', single!)).rejects.toThrow(/one of the papers shown/);
    await core!.settleSharedKey('anoncaches', sharedB!);
    expect([work(sharedA!).keyAliases, work(sharedB!).keyAliases]).toEqual([[], ['anoncaches']]);
    // Without another key it is cited by that one from now on, and the other paper can never get it.
    await core!.persistProposedKeys({ [sharedA!]: 'anoncaches', [sharedB!]: 'anoncaches' });
    expect([work(sharedA!).citationKey, work(sharedB!).citationKey]).toEqual(['anoncachesa', 'anoncaches']);

    await expect(core!.settleSharedKey('sample2020trees', null)).rejects.toThrow(/Choose the one that keeps it/);
    await core!.settleSharedKey('sample2020trees', sameB!);
    expect([work(sameA!).citationKey, work(sameB!).citationKey]).toEqual(['sample2020treesa', 'sample2020trees']);
    expect(core!.getSnapshot().sharedKeys).toEqual([]);
    await expect(core!.settleSharedKey('sample2020trees', sameB!)).rejects.toThrow(/decided already/);
  });

  it('a merge made by that version is undone by this one, and a key nobody knows can be left', async () => {
    await open();
    const { kept, merged } = expected.ids as Record<string, Id>;
    await core!.restoreFromTrash(merged!);
    expect(work(merged!)).toMatchObject({ title: 'A merged paper', year: 2021, citationKey: 'merge2021paper' });
    expect(core!.getSnapshot().works.find((w) => w.work.id === kept)!.versions).toHaveLength(1);
    await core!.settleSharedKey('anoncaches', null);
    expect(core!.getSnapshot().sharedKeys.map((s) => s.key)).toEqual(['sample2020trees']);
  });
});
