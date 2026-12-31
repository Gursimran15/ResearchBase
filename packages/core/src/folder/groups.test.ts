import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Work } from '@researchbase/domain/types';
import { APP_MIGRATIONS, migrate } from '../db/migrations';
import { openDatabase, type Db } from '../db/sqlite';
import { FolderGroups, type FolderGroupsHost } from './groups';
import { FolderError, TEMP_PREFIX, type FolderFs } from './folderFs';
import { MARKER } from './layout';
import { replicaRuns } from './replica';
import { memoryKeys } from './testing/memoryKeys';
import { tempDirs } from './testing/groupKit';
import { differential } from './testing/differential';

const t = tempDirs();
const closing: (() => void)[] = [];
afterEach(() => {
  for (const c of closing.splice(0)) c();
  t.cleanup();
});

/** One computer: its application database and data folder, its keys in a stand-in for the main process. */
async function computer(tag: string, onGone?: FolderGroupsHost['onGone']) {
  const data = t.path(`data-${tag}`);
  const app: Db = openDatabase(path.join(data, 'app.db'));
  await migrate(app, APP_MIGRATIONS);
  const keys: FolderGroupsHost['keys'] = Object.assign(memoryKeys(), { available: async () => true, forget: async (_group: string): Promise<void> => undefined });
  const logged: unknown[] = [];
  const g = new FolderGroups(app, data, { keys, log: (e) => logged.push(e), manual: true, ...(onGone ? { onGone } : {}) });
  closing.push(() => { g.close(); app.close(); });
  await g.opened;
  return { g, app, data, keys, logged };
}
const paper = (id: string, title: string): Work => ({
  id, workspaceId: 'mine', entryType: 'article', title, authors: [{ given: 'Ada', family: 'Example' }], year: 2024, venue: 'Journal of Examples', abstract: 'Synthetic.', citationKey: `key-${id}`,
  keyAliases: [], keySource: 'researchbase', status: 'published', tags: [], addedAt: '2026-01-01T00:00:00Z', addedBy: 'me', importedFrom: 'bibtex', hasBody: false, citationCount: null, topics: [],
});

/**
 * B-7b, the part checked here: once every computer has read everything the folder holds, they reach the same judgement
 * of the charter, and the same shown state of every record in each scope two of them both read (each replica runs the
 * model over the files and keys it holds). Comparing with the simulator's oracle is not done here.
 */

/** How many records B-7b's differential compared over the file: a check that compares nothing would pass unseen. */
const differentials = { checked: 0, calls: 0 };
afterAll(() => {
  if (differentials.calls) expect(differentials.checked).toBeGreaterThan(0);
});

async function agree(id: string, ...cs: Awaited<ReturnType<typeof computer>>[]): Promise<void> {
  return agreeOn(id, {}, ...cs);
}
/** `agree`, with `nothing` where its computers rightly hold no record of the compared kinds. */
async function agreeOn(id: string, o: { nothing?: true }, ...cs: Awaited<ReturnType<typeof computer>>[]): Promise<void> {
  const { view } = await import('./group');
  for (let round = 0; round < 2; round++) for (const c of cs) await c.g.exchange();
  // Each agreement compares something on one of its computers at least (R6-4g-06): a computer taken off the only
  // project rightly holds nothing to compare.
  let here = 0;
  const judged = await Promise.all(cs.map(async (c) => {
    const l = (c.g as unknown as { live: Map<string, { ports: Parameters<typeof view>[0]; record: Parameters<typeof view>[1] }> }).live.get(id)!;
    const v = await view(l.ports, l.record);
    const ch = v.state!.charter;
    const sorted = (s: Iterable<string>) => [...s].sort();
    const charter = {
      valid: sorted(ch.valid), setAside: sorted(ch.setAside), unauthorized: sorted(ch.unauthorized), void: sorted(ch.void),
      devices: [...ch.devices.values()].map((d) => [d.id, d.personKey, d.owner, d.state]).sort(),
      persons: [...ch.persons.values()].map((p) => [p.key, p.owner, p.admin, p.role, p.removed]).sort(),
      projects: [...ch.projects].map(([s, m]) => [s, sorted([...m].map((x) => ch.persons.get(x)?.key ?? x))]).sort(),
      epochs: [...ch.epochs].map(([s, e]) => [s, sorted(e.current), sorted(e.valid)]).sort(),
    };
    const reads = new Set([...ch.readers].filter(([, r]) => r.has(l.record.device)).map(([s]) => s));
    const records = new Map([...v.state!.records].map(([k, r]) => [k, JSON.stringify([r.shown.op, r.shown.deleted, sorted(r.heads)])]));
    differentials.calls++;
    const n = differential(c.g.workspace(id), v, reads);
    here += n;
    differentials.checked += n;
    return { charter, reads, records };
  }));
  if (o.nothing) expect(here, 'records compared at this agreement').toBe(0);
  else expect(here, 'records compared at this agreement').toBeGreaterThan(0);
  for (const x of judged.slice(1)) expect(x.charter).toEqual(judged[0]!.charter);
  for (const x of judged) for (const y of judged) {
    if (x === y) continue;
    const both = [...x.reads].filter((s) => y.reads.has(s));
    const of = (j: typeof x) => [...j.records].filter(([k]) => both.includes(k.slice(0, k.indexOf('/')))).sort();
    expect(of(x)).toEqual(of(y));
  }
}

describe('folder groups on a computer (D-182)', () => {
  it('A creates in an empty folder, invites; B joins with the code and reads the check code; A approves; a project and a paper reach B', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const b = await computer('b');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    expect(made.recoveryCode.length).toBeGreaterThan(20);
    expect(fs.existsSync(path.join(shared, MARKER))).toBe(true);
    // Nothing of a database is in the shared folder: the workspace and cache are in A's data folder.
    expect(fs.readdirSync(shared).sort()).toEqual(expect.not.arrayContaining([expect.stringMatching(/\.(db|sqlite)/)]));
    expect(a.g.list()).toMatchObject([{ workspaceId: made.workspaceId, name: 'Reading group', folder: shared, state: 'open' }]);

    const code = await a.g.invite(made.workspaceId, 'member');
    const joined = await b.g.join({ folder: shared, code, name: 'Grace' });
    expect(joined.checkCode).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/i);
    expect(b.g.list()).toMatchObject([{ state: 'pending' }]);

    await a.g.exchange();
    const requests = await a.g.requests(made.workspaceId);
    expect(requests.map((r) => [r.name, r.role, r.admitted])).toEqual([['Grace', 'member', false]]);
    await expect(a.g.approve(made.workspaceId, requests[0]!.id, 'aaaa-bbbb-cccc')).rejects.toMatchObject({ code: 'check-code' });
    await a.g.approve(made.workspaceId, requests[0]!.id, joined.checkCode);
    // Contract 5 in the application's path (R6-3-04): the request is marked admitted from A's view, and approving it
    // again is refused.
    expect((await a.g.requests(made.workspaceId)).map((r) => [r.name, r.admitted])).toEqual([['Grace', true]]);
    await expect(a.g.approve(made.workspaceId, requests[0]!.id, joined.checkCode)).rejects.toMatchObject({ code: 'already-admitted' });

    await b.g.exchange();
    expect(b.g.list()).toMatchObject([{ workspaceId: made.workspaceId, name: 'Reading group', state: 'open' }]);
    expect((await b.g.people(made.workspaceId)).map((p) => [p.name, p.role, p.you]).sort()).toEqual([['Ada', 'owner', false], ['Grace', 'member', true]]);

    const project = await a.g.createProject(made.workspaceId, 'Caching');
    await a.g.exchange();
    a.g.workspace(made.workspaceId)!.library.add([paper('mine-1', 'Caches in the small')], project, null);
    // The timer's look writes nothing within five minutes of the last write (§9 Batching); the paper waits on A.
    const packs = () => fs.readdirSync(path.join(shared, 'ops'), { recursive: true }).filter((n) => String(n).endsWith('.rbpack')).length;
    const before = packs();
    await a.g.look();
    expect(packs()).toBe(before);
    expect(a.g.list()[0]!.waiting).toBeGreaterThan(0);
    // Asked for (Exchange now), it is written at once.
    await a.g.exchange();
    expect(packs()).toBeGreaterThan(before);
    await b.g.exchange();
    const there = b.g.workspace(made.workspaceId)!.library.view();
    expect(there.directory!.projects.map((p) => p.name)).toEqual(['Caching']);
    expect(there.papers.map((p) => p.title)).toEqual(['Caches in the small']);

    // A restart opens the same group from what was kept.
    a.g.close();
    const again = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
    closing.push(() => again.close());
    await again.opened;
    await again.exchange();
    expect(again.list()).toMatchObject([{ workspaceId: made.workspaceId, state: 'open' }]);
    expect(again.workspace(made.workspaceId)!.library.view().papers.map((p) => p.title)).toEqual(['Caches in the small']);
  });

  it('another computer of the same person (§7.4): the owner\u2019s and a member\u2019s are added as the same person, write, and the owner\u2019s may invite', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const approveOn = async (on: Awaited<ReturnType<typeof computer>>, asked: { checkCode: string }, name: string) => {
      await on.g.exchange();
      const r = (await on.g.requests(id)).find((x) => x.name === name)!;
      expect(r.role).toBe('device');
      // Only with the check code the other computer shows.
      await expect(on.g.approve(id, r.id, 'aaaa-bbbb-cccc')).rejects.toMatchObject({ code: 'check-code' });
      await on.g.approve(id, r.id, asked.checkCode);
    };

    // The owner's laptop.
    const a2 = await computer('a2');
    const askedA = await a2.g.join({ folder: shared, code: await a.g.inviteDevice(id), name: 'Ada laptop' });
    await approveOn(a, askedA, 'Ada laptop');
    await a2.g.exchange();
    expect(a2.g.list()).toMatchObject([{ workspaceId: id, state: 'open' }]);
    const seenByA2 = await a2.g.people(id);
    expect(seenByA2.map((p) => [p.name, p.role, p.computers, p.you])).toEqual([['Ada', 'owner', 2, true]]);

    // A member and the member's second computer.
    const b = await computer('b');
    const askedB = await b.g.join({ folder: shared, code: await a2.g.invite(id, 'member'), name: 'Grace' });
    await a2.g.exchange();
    const rb = (await a2.g.requests(id)).find((x) => x.name === 'Grace')!;
    await a2.g.approve(id, rb.id, askedB.checkCode);
    await b.g.exchange();
    const b2 = await computer('b2');
    const askedB2 = await b2.g.join({ folder: shared, code: await b.g.inviteDevice(id), name: 'Grace desk' });
    await approveOn(b, askedB2, 'Grace desk');
    await b2.g.exchange();
    expect(b2.g.list()).toMatchObject([{ state: 'open' }]);
    await a.g.exchange();
    const people = await a.g.people(id);
    expect(people.map((p) => [p.name, p.role, p.computers]).sort()).toEqual([['Ada', 'owner', 2], ['Grace', 'member', 2]]);

    // Both new computers write, as their person: a project from the owner's laptop, a paper from the member's desk.
    const project = await a2.g.createProject(id, 'Caching');
    await a2.g.exchange();
    await b2.g.exchange();
    b2.g.workspace(id)!.library.add([paper('mine-2', 'Written on the second computer')], project, null);
    await b2.g.exchange();
    await a.g.exchange();
    expect(a.g.workspace(id)!.library.view().papers.map((p) => p.title)).toEqual(['Written on the second computer']);
    // A member's device invitation adds no one else: a member cannot invite people.
    await expect(b2.g.invite(id, 'member')).rejects.toMatchObject({ code: 'no-authority' });
    await agree(id, a, a2, b, b2);
  });

  it('a restricted project (§6.2): its name and papers reach its members alone; one taken off it loses them, and nothing readable is in the folder', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const admit = async (name: string, tag: string) => {
      const c = await computer(tag);
      const asked = await c.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name });
      await a.g.exchange();
      const r = (await a.g.requests(id)).find((x) => x.name === name)!;
      await a.g.approve(id, r.id, asked.checkCode);
      await c.g.exchange();
      return c;
    };
    const b = await admit('Grace', 'b');
    const c = await admit('Lin', 'c');
    const keyOf = async (name: string) => (await a.g.people(id)).find((p) => p.name === name)!.key;

    const secret = await a.g.restrictProject(id, 'Quiet results');
    await a.g.addProjectMember(id, secret, await keyOf('Grace'));
    await a.g.exchange();
    a.g.workspace(id)!.library.add([paper('mine-9', 'Results not yet public')], secret, null);
    await a.g.exchange();
    for (const x of [b, c]) await x.g.exchange();

    const onB = b.g.workspace(id)!.library.view();
    expect(onB.directory!.projects.map((p) => p.name)).toEqual(['Quiet results']);
    expect(onB.papers.map((p) => p.title)).toEqual(['Results not yet public']);
    // Lin sees that a restricted project exists and who is in it, but not its name, papers or files.
    const onC = c.g.workspace(id)!.library.view();
    expect(onC.directory!.projects).toEqual([]);
    expect(onC.papers).toEqual([]);
    expect(await c.g.restricted(id)).toEqual([{ id: secret, name: null, members: [await keyOf('Ada'), await keyOf('Grace')].sort(), mine: false }]);
    expect((await b.g.restricted(id))[0]).toMatchObject({ name: 'Quiet results', mine: true });
    // Nothing of it is readable in the shared folder.
    const everything = fs.readdirSync(shared, { recursive: true }).map((n) => path.join(shared, String(n))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f).toString('latin1')).join('\n');
    for (const word of ['Quiet results', 'Results not yet public']) expect(everything).not.toContain(word);

    // Grace writes in it too.
    b.g.workspace(id)!.library.add([paper('mine-10', 'A second quiet result')], secret, null);
    await b.g.exchange();
    await a.g.exchange();
    expect(a.g.workspace(id)!.library.view().papers.map((p) => p.title).sort()).toEqual(['A second quiet result', 'Results not yet public']);

    // Taken off it, Grace's computer removes what it held of it; what is written after is sealed under a key she lacks.
    await a.g.removeProjectMember(id, secret, await keyOf('Grace'));
    await a.g.exchange();
    await b.g.exchange();
    expect(b.g.workspace(id)!.library.view().papers).toEqual([]);
    expect(b.g.workspace(id)!.library.view().directory!.projects).toEqual([]);
    expect((await b.g.restricted(id))[0]).toMatchObject({ name: null, mine: false });
    a.g.workspace(id)!.library.add([paper('mine-11', 'Written after she left the project')], secret, null);
    await a.g.exchange();
    await b.g.exchange();
    expect(b.g.workspace(id)!.library.view().papers).toEqual([]);
    expect(a.g.list()[0]!.waiting).toBe(0);
    // Asked from the start, Grace's computer's link still answers nothing of the project, though it keeps its old keys.
    const linkOfB = (b.g as unknown as { live: Map<string, { link: { send(m: string, p: string): Promise<unknown> } }> }).live.get(id)!.link;
    const full = (await linkOfB.send('GET', `/v1/workspaces/${encodeURIComponent(id)}/records`)) as unknown as { json: { records: { kind: string }[]; scope: { projects: Record<string, number>; statements: { statement: { kind: string; removedProjectIds: string[] } }[] } } };
    expect(full.json.records.filter((r) => r.kind === 'work' || r.kind === 'membership')).toEqual([]);
    expect(full.json.scope.projects).toEqual({});
    expect(full.json.scope.statements.map((s) => [s.statement.kind, s.statement.removedProjectIds])).toEqual([['scope-reduced', [secret]]]);
    // Lin, added later, is given every key of it: what was written before and after Grace left.
    await a.g.addProjectMember(id, secret, await keyOf('Lin'));
    await a.g.exchange();
    await c.g.exchange();
    expect(c.g.workspace(id)!.library.view().papers.map((p) => p.title).sort()).toEqual(['A second quiet result', 'Results not yet public', 'Written after she left the project']);
    // Only an owner restricts projects or changes who is in them.
    await expect(c.g.restrictProject(id, 'Mine')).rejects.toMatchObject({ code: 'no-authority' });
    await expect(b.g.addProjectMember(id, secret, await keyOf('Lin'))).rejects.toMatchObject({ code: 'no-authority' });
    await agree(id, a, b, c);
  });

  it('role changes (§3.2): a member made a reader writes nothing more that counts; made a member again, writes again', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const b = await computer('b');
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(id, 'reader'), name: 'Grace' });
    await a.g.exchange();
    await a.g.approve(id, (await a.g.requests(id))[0]!.id, asked.checkCode);
    await b.g.exchange();
    const project = await a.g.createProject(id, 'Caching');
    await a.g.exchange();
    await b.g.exchange();
    const grace = (await a.g.people(id)).find((p) => p.name === 'Grace')!.key;
    const titles = (x: Awaited<ReturnType<typeof computer>>) => x.g.workspace(id)!.library.view().papers.map((p) => p.title).sort();

    // A reader's change is refused on her computer; made a member, the same computer writes, though it joined as a reader.
    expect(() => b.g.workspace(id)!.library.add([paper('mine-20', 'Written as a reader')], project, null)).toThrow(/read this project, but not change it/);
    await a.g.setRole(id, grace, 'member');
    await b.g.exchange();
    expect((await b.g.people(id)).find((p) => p.you)!.role).toBe('member');
    b.g.workspace(id)!.library.add([paper('mine-21', 'Written as a member')], project, null);
    await b.g.exchange();
    await a.g.exchange();
    expect(titles(a)).toEqual(['Written as a member']);

    // Made a reader again: what she wrote stays; her computer refuses her changes, and a pack written under her old
    // grant would count for no one (the model's set-role tips, domain tests).
    await a.g.setRole(id, grace, 'reader');
    await b.g.exchange();
    expect((await b.g.people(id)).find((p) => p.you)!.role).toBe('reader');
    expect(() => b.g.workspace(id)!.library.add([paper('mine-22', 'Written after being made a reader')], project, null)).toThrow(/read this project, but not change it/);
    await a.g.exchange();
    expect(titles(a)).toEqual(['Written as a member']);
    // She still reads what is written.
    a.g.workspace(id)!.library.add([paper('mine-23', 'Written by the owner')], project, null);
    await a.g.exchange();
    await b.g.exchange();
    expect(titles(b)).toEqual(expect.arrayContaining(['Written as a member', 'Written by the owner']));
    // The owner's role is not changed, and a reader changes no one's.
    await expect(a.g.setRole(id, (await a.g.people(id)).find((p) => p.you)!.key, 'reader')).rejects.toMatchObject({ code: 'not-removable' });
    await expect(b.g.setRole(id, grace, 'member')).rejects.toMatchObject({ code: 'no-authority' });
    await agree(id, a, b);
  });

  it('recover ownership (§7.4, §8.6): every computer of the owner lost, a new one with the recovery code becomes the owner\u2019s, reads what was written through a member, and the lost one counts no more', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const b = await computer('b');
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name: 'Grace' });
    await a.g.exchange();
    await a.g.approve(id, (await a.g.requests(id))[0]!.id, asked.checkCode);
    await b.g.exchange();
    const project = await a.g.createProject(id, 'Caching');
    await a.g.exchange();
    a.g.workspace(id)!.library.add([paper('mine-30', 'Written before the loss')], project, null);
    await a.g.exchange();
    await b.g.exchange();
    a.g.close(); // A is lost: never used again.

    const n = await computer('n');
    await expect(n.g.recover({ folder: shared, code: 'aaaaa-bbbbb-ccccc-ddddd-eeeee-f', name: 'Ada new' })).rejects.toMatchObject({ code: 'bad-code' });
    await expect(n.g.recover({ folder: shared, code: 'not a code', name: 'Ada new' })).rejects.toMatchObject({ code: 'bad-code' });
    expect(n.g.list()).toEqual([]);
    // Typed in capitals with spaces: the same code.
    expect(await n.g.recover({ folder: shared, code: made.recoveryCode.toUpperCase().replace(/-/g, ' '), name: 'Ada new' })).toMatchObject({ workspaceId: id, lost: 1 });
    expect(n.g.list()).toMatchObject([{ workspaceId: id, name: 'Reading group' }]);
    // The lost computer is cut only once this one holds the keys it held that Grace's can give, so the cut names all it
    // wrote; the group's entry says so (R6-3-06).
    await n.g.exchange();
    expect(n.g.list()).toMatchObject([{ lostComputers: 1 }]);
    expect(await n.g.lostComputers(id)).toMatchObject({ waiting: ['group'], unreachable: [] });
    await expect(n.g.cutLost(id, made.recoveryCode)).rejects.toMatchObject({ code: 'keys-to-come' });
    // Grace's computer gives the new one every key it holds.
    await b.g.exchange();
    await n.g.exchange();
    await expect(n.g.cutLost(id, 'aaaaa-bbbbb-ccccc-ddddd-eeeee-f')).rejects.toMatchObject({ code: 'bad-code' });
    await n.g.cutLost(id, made.recoveryCode);
    await b.g.exchange();
    await n.g.exchange();
    expect(n.g.list()).toMatchObject([{ state: 'open' }]);
    expect(n.g.list()[0]!.lostComputers).toBeUndefined();
    expect(n.g.workspace(id)!.library.view().papers.map((p) => p.title)).toEqual(['Written before the loss']);
    const people = await n.g.people(id);
    expect(people.map((p) => [p.name, p.role, p.you]).sort()).toEqual([['Ada', 'owner', true], ['Grace', 'member', false]]);
    // The new computer acts as the owner: it invites; and what it writes reaches Grace.
    await expect(n.g.invite(id, 'reader')).resolves.toMatch(/\S/);
    n.g.workspace(id)!.library.add([paper('mine-31', 'Written after recovery')], project, null);
    await n.g.exchange();
    await b.g.exchange();
    expect(b.g.workspace(id)!.library.view().papers.map((p) => p.title).sort()).toEqual(['Written after recovery', 'Written before the loss']);
    // The lost computer is cut: nothing new is wrapped for it.
    const charter = (await (n.g as unknown as { live: Map<string, { ports: Parameters<typeof import('./group').view>[0]; record: Parameters<typeof import('./group').view>[1] }> }).live.get(id)!);
    const { view } = await import('./group');
    const v = await view(charter.ports, charter.record);
    expect([...v.state!.charter.devices.values()].filter((d) => d.owner).map((d) => d.state).sort()).toEqual(['active', 'removed']);
    // What the lost computer wrote before is still valid for Grace too.
    expect(b.g.workspace(id)!.library.view().papers.map((p) => p.title)).toContain('Written before the loss');
    await agree(id, n, b);
  });

  it('recover ownership with a project only the owner was in (R6-3-06): the cut is not held back by keys no one can give, is reachable after a restart, and the project gets new keys', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const b = await computer('b');
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name: 'Grace' });
    await a.g.exchange();
    await a.g.approve(id, (await a.g.requests(id))[0]!.id, asked.checkCode);
    await b.g.exchange();
    const mine = await a.g.restrictProject(id, 'Only mine');
    await a.g.exchange();
    await b.g.exchange();
    a.g.close(); // A is lost.

    const n = await computer('n');
    expect(await n.g.recover({ folder: shared, code: made.recoveryCode, name: 'Ada new' })).toMatchObject({ workspaceId: id, lost: 1 });
    // The group's keys can still come from Grace: waiting. The project's no one remaining holds: unreachable.
    expect(await n.g.lostComputers(id)).toMatchObject({ waiting: ['group'], unreachable: [{ scope: mine }] });
    await expect(n.g.cutLost(id, made.recoveryCode)).rejects.toMatchObject({ code: 'keys-to-come' });
    // A restart: the entry is still there, from what this computer kept.
    n.g.close();
    const again = new FolderGroups(n.app, n.data, { keys: n.keys, log: () => undefined, manual: true });
    closing.push(() => again.close());
    await again.opened;
    await b.g.exchange();
    await again.exchange();
    expect(again.list()).toMatchObject([{ workspaceId: id, lostComputers: 1 }]);
    expect(await again.lostComputers(id)).toMatchObject({ waiting: [], unreachable: [{ scope: mine }] });
    await again.cutLost(id, made.recoveryCode);
    await again.exchange();
    expect(again.list()[0]!.lostComputers).toBeUndefined();
    const { view } = await import('./group');
    const l = (again as unknown as { live: Map<string, { ports: Parameters<typeof view>[0]; record: Parameters<typeof view>[1] }> }).live.get(id)!;
    const v = await view(l.ports, l.record);
    const ch = v.state!.charter;
    expect([...ch.devices.values()].filter((d) => d.owner).map((d) => d.state).sort()).toEqual(['active', 'removed']);
    // The project has a current epoch of the new computer's, which it holds.
    const current = ch.epochs.get(mine)!.current;
    expect(current.length).toBe(1);
    expect(v.statements.find((s) => s.id === current[0])!.signer).toBe(l.record.device);
    await b.g.exchange();
    // Grace was in no project, and nothing was written in the group's own scope: nothing to compare (R6-4g-06).
    await agreeOn(id, { nothing: true }, b);
  });

  it('a recovered owner acting on a member before the keys arrive (R6-3-08): refused while they can come, shown on the person, made at once with now', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const join = async (c: Awaited<ReturnType<typeof computer>>, name: string) => {
      const asked = await c.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name });
      await a.g.exchange();
      await a.g.approve(id, (await a.g.requests(id)).find((r) => r.name === name)!.id, asked.checkCode);
      await c.g.exchange();
    };
    const b = await computer('b');
    await join(b, 'Grace');
    const c = await computer('c');
    await join(c, 'Lin');
    const project = await a.g.createProject(id, 'Caching');
    await a.g.exchange();
    await c.g.exchange();
    c.g.workspace(id)!.library.add([paper('lin-1', 'Written by Lin')], project, null);
    await c.g.exchange();
    await b.g.exchange();
    a.g.close();

    const n = await computer('n');
    await n.g.recover({ folder: shared, code: made.recoveryCode, name: 'Ada new' });
    await n.g.exchange();
    const lin = (await n.g.people(id)).find((p) => p.name === 'Lin')!;
    expect(lin.unread).toBeGreaterThan(0);
    await expect(n.g.removePerson(id, lin.key)).rejects.toMatchObject({ code: 'not-read-yet' });
    await expect(n.g.setRole(id, lin.key, 'reader')).rejects.toMatchObject({ code: 'not-read-yet' });
    // With now, at once.
    await n.g.setRole(id, lin.key, 'reader', true);
    expect((await n.g.people(id)).find((p) => p.name === 'Lin')!.role).toBe('reader');
    // Once Grace's computer has given the keys, nothing waits.
    await b.g.exchange();
    await n.g.exchange();
    expect((await n.g.people(id)).find((p) => p.name === 'Lin')!.unread).toBe(0);
    await n.g.removePerson(id, lin.key);
    expect((await n.g.people(id)).find((p) => p.name === 'Lin')!.removed).toBe(true);
  });

  it('one group once on a computer (R6-3-10): joining or recovering it again through another folder path is refused, and the group stays as it was', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const b = await computer('b');
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name: 'Grace' });
    await a.g.exchange();
    await a.g.approve(id, (await a.g.requests(id))[0]!.id, asked.checkCode);
    await b.g.exchange();
    // The same group reached through a second path (a copy stands for a second synchronized path or an alias).
    const again = t.path('shared-again');
    fs.cpSync(shared, again, { recursive: true });
    await expect(b.g.join({ folder: again, code: await a.g.invite(id, 'member'), name: 'Grace twice' })).rejects.toMatchObject({ code: 'bad-code', message: expect.stringMatching(/already in this group/) });
    await expect(a.g.recover({ folder: again, code: made.recoveryCode, name: 'Ada twice' })).rejects.toMatchObject({ code: 'bad-code', message: expect.stringMatching(/already in this group/) });
    for (const c of [a, b]) {
      expect(c.g.list()).toMatchObject([{ workspaceId: id, folder: path.resolve(shared), state: 'open' }]);
      await c.g.exchange();
    }
    expect((await b.g.people(id)).map((p) => [p.name, p.you]).sort()).toEqual([['Ada', false], ['Grace', true]]);
    // R6-3-09: a look that finds nothing new reads, verifies and judges nothing again.
    await a.g.exchange();
    const before = { ...replicaRuns };
    await a.g.exchange();
    await a.g.people(id);
    expect(replicaRuns).toEqual(before);
  });

  it('nothing is written into a folder that is not the group\u2019s (R6-3-11): a join before the files arrive, and a flow while the folder is away', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const code = await a.g.invite(id, 'member');
    // B's copy of the shared folder has not arrived yet: the join is refused and writes nothing.
    const b = await computer('b');
    const notYet = t.path('not-yet');
    await expect(b.g.join({ folder: notYet, code, name: 'Grace' })).rejects.toMatchObject({ code: 'not-this-group', message: expect.stringMatching(/not arrived/) });
    expect(fs.readdirSync(notYet)).toEqual([]);
    expect(b.g.list()).toEqual([]);
    // A's folder is away (another, empty folder in its place): A's invitation is kept on A and written nowhere.
    const aside = `${shared}-aside`;
    fs.renameSync(shared, aside);
    fs.mkdirSync(shared);
    const second = await a.g.invite(id, 'reader');
    expect(second).toMatch(/\S/);
    expect(fs.readdirSync(shared)).toEqual([]);
    // Back: what waited is published, and B joins with it.
    fs.rmdirSync(shared);
    fs.renameSync(aside, shared);
    await a.g.exchange();
    await b.g.join({ folder: shared, code: second, name: 'Grace' });
    await a.g.exchange();
    expect((await a.g.requests(id)).map((r) => [r.name, r.role])).toEqual([['Grace', 'reader']]);
  });

  it('a folder that refuses every write: the group is not created, and nothing of it stays on this computer (R6-3c-10)', async () => {
    const shared = t.path('shared');
    fs.mkdirSync(shared, { recursive: true });
    const a = await computer('a');
    const forgot: string[] = [];
    a.keys.forget = async (group: string) => { forgot.push(group); };
    // The folder as the system gives it, refusing to be written (a provider stopped, a folder only shared to read).
    const g = a.g as unknown as { portsFor: (folder: string, dir: string) => { folder: FolderFs } };
    const real = g.portsFor.bind(a.g);
    let asked = 0;
    g.portsFor = (folder, dir) => {
      const ports = real(folder, dir);
      return { ...ports, folder: { ...ports.folder, write: async (rel: string) => { asked += 1; throw new FolderError('locked', rel, 'EPERM'); } } };
    };
    await expect(a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' })).rejects.toMatchObject({ code: 'not-written', message: expect.stringMatching(/could not write into this folder.*create the group again/) });
    // The request reached the check: the founding statement was offered to the folder.
    expect(asked).toBeGreaterThan(0);
    expect(fs.readdirSync(shared)).toEqual([]);
    expect(a.g.list()).toEqual([]);
    expect(fs.existsSync(path.join(a.data, 'folder-groups')) ? fs.readdirSync(path.join(a.data, 'folder-groups')) : []).toEqual([]);
    expect(forgot.length).toBe(1);
  });

  it('a creation stopped by any error leaves the folder as it was, so creating the group again there works (R6-3d-04)', async () => {
    const shared = t.path('shared');
    // The provider's own empty folder is the provider's: it stays.
    fs.mkdirSync(path.join(shared, '.dropbox.cache'), { recursive: true });
    const a = await computer('a');
    const forgot: string[] = [];
    a.keys.forget = async (group: string) => { forgot.push(group); };
    const g = a.g as unknown as { portsFor: (folder: string, dir: string) => { folder: FolderFs } };
    const real = g.portsFor.bind(a.g);
    let asked = 0;
    // A write that makes its folder and its temporary file, then stops.
    g.portsFor = (folder, dir) => {
      const ports = real(folder, dir);
      return { ...ports, folder: { ...ports.folder, write: async (rel: string) => {
        asked += 1;
        const at = path.join(folder, path.dirname(rel));
        fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, `${TEMP_PREFIX}stopped`), 'part');
        throw new Error('the disk went away');
      } } };
    };
    await expect(a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' })).rejects.toMatchObject({ code: 'not-written' });
    // The request reached the check: a write was made, its folder and temporary file with it.
    expect(asked).toBeGreaterThan(0);
    expect(fs.readdirSync(shared)).toEqual(['.dropbox.cache']);
    expect(forgot.length).toBe(1);
    g.portsFor = real;
    await expect(a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' })).resolves.toMatchObject({ workspaceId: expect.any(String) });
    expect(a.g.list().length).toBe(1);
  });

  it('a creation stopped by an error other than the folder\u2019s: the key it made is forgotten as well (R6-3d-04)', async () => {
    const shared = t.path('shared');
    fs.mkdirSync(shared, { recursive: true });
    const a = await computer('a');
    const forgot: string[] = [];
    const made: string[] = [];
    const make = a.keys.make.bind(a.keys);
    a.keys.make = async (group: string) => { made.push(group); return make(group); };
    a.keys.forget = async (group: string) => { forgot.push(group); };
    a.keys.sign = async () => { throw new Error('the key store is locked'); };
    await expect(a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' })).rejects.toThrow('the key store is locked');
    // The request reached the check: a key was made for the group.
    expect(made.length).toBe(1);
    expect(forgot).toEqual(made);
    expect(fs.readdirSync(shared)).toEqual([]);
  });

  it('a folder without its marker is still the group\u2019s while it holds the founding statement (R6-3b-09): writing goes on, and the marker is written again', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    await a.g.exchange();
    // Someone tidying the folder deletes the marker.
    fs.rmSync(path.join(shared, MARKER));
    const before = fs.readdirSync(path.join(shared, 'charter')).length;
    await a.g.invite(id, 'member');
    // The request reached the guard: the marker is gone, and the invitation's statement is in the folder all the same.
    expect(fs.existsSync(path.join(shared, MARKER))).toBe(false);
    expect(fs.readdirSync(path.join(shared, 'charter')).length).toBe(before + 1);
    await a.g.exchange();
    expect(a.g.list()[0]!.folderStatus!.away).toBe(false);
    expect(a.g.list()[0]!.folderStatus!.message).toMatch(/marker file \(researchbase-group.json\) was missing .* wrote it again/);
    const marker = JSON.parse(fs.readFileSync(path.join(shared, MARKER), 'utf8')) as { group: string; found: string };
    expect(marker.found).toMatch(/\S/);
    // A folder with neither is still away: nothing is written there.
    const aside = `${shared}-aside`;
    fs.renameSync(shared, aside);
    fs.mkdirSync(shared);
    await a.g.invite(id, 'reader');
    expect(fs.readdirSync(shared)).toEqual([]);
    await a.g.exchange();
    expect(a.g.list()[0]!.folderStatus!.away).toBe(true);
    expect(fs.readdirSync(shared)).toEqual([]);
  });

  it('a folder reached through a link is the folder it leads to (R6-3-14): the data folder and a folder already used are refused', async () => {
    const a = await computer('a');
    // A junction (Windows) or a link elsewhere, leading into this computer's own data folder.
    const alias = path.join(t.path('alias'), 'link');
    fs.symlinkSync(a.data, alias, process.platform === 'win32' ? 'junction' : 'dir');
    fs.mkdirSync(path.join(a.data, 'group-here'));
    await expect(a.g.create({ folder: path.join(alias, 'group-here'), groupName: 'Reading group', personName: 'Ada' })).rejects.toMatchObject({ message: expect.stringMatching(/own data folder/) });
    // A folder already used, chosen again through a link to it.
    const shared = t.path('shared');
    await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const again = path.join(t.path('alias-2'), 'link');
    fs.symlinkSync(shared, again, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(a.g.create({ folder: again, groupName: 'Another', personName: 'Ada' })).rejects.toMatchObject({ message: expect.stringMatching(/already uses this folder/) });
    expect(a.g.list()).toHaveLength(1);
  });

  it('cut now (R6-3-06): before the keys arrive, the lost computer is cut at once when asked', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const b = await computer('b');
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name: 'Grace' });
    await a.g.exchange();
    await a.g.approve(id, (await a.g.requests(id))[0]!.id, asked.checkCode);
    await b.g.exchange();
    a.g.close();
    const n = await computer('n');
    await n.g.recover({ folder: shared, code: made.recoveryCode, name: 'Ada new' });
    await expect(n.g.cutLost(id, made.recoveryCode)).rejects.toMatchObject({ code: 'keys-to-come' });
    await n.g.cutLost(id, made.recoveryCode, true);
    expect(await n.g.lostComputers(id)).toBeNull();
    // Grace's computer then gives this one the keys, and the group goes on.
    await b.g.exchange();
    await n.g.exchange();
    await b.g.exchange();
    expect(n.g.list()).toMatchObject([{ state: 'open' }]);
    expect((await n.g.people(id)).map((p) => [p.name, p.role]).sort()).toEqual([['Ada', 'owner'], ['Grace', 'member']]);
  });

  it('recover ownership in a group no one else is in: the new computer starts new keys and writes; what was written before is not readable', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Alone', personName: 'Ada' });
    const id = made.workspaceId;
    const project = await a.g.createProject(id, 'Caching');
    await a.g.exchange();
    a.g.workspace(id)!.library.add([paper('mine-40', 'Before')], project, null);
    await a.g.exchange();
    a.g.close();
    const n = await computer('n');
    // No one else is in the group: the lost computer is cut at once, and the new one starts new keys.
    expect(await n.g.recover({ folder: shared, code: made.recoveryCode, name: 'Ada new' })).toMatchObject({ lost: 0 });
    await n.g.exchange();
    expect(n.g.list()).toMatchObject([{ state: 'open' }]);
    expect(n.g.workspace(id)!.library.view().papers).toEqual([]);
    const again = await n.g.createProject(id, 'Again');
    await n.g.exchange();
    n.g.workspace(id)!.library.add([paper('mine-41', 'After')], again, null);
    await n.g.exchange();
    expect(n.g.list()[0]!.waiting).toBe(0);
    expect(n.g.workspace(id)!.library.view().papers.map((p) => p.title)).toEqual(['After']);
  });

  it('a removed member\u2019s own notes go to their library, and removing the group waits until they could (M4)', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const id = made.workspaceId;
    const told: { workspaceId: string; memberId: string; name: string; papers: readonly string[] | null }[] = [];
    let refuse = true;
    const b = await computer('b', (from, papers) => {
      // The request reached the library: recorded before the refusal, so the test sees it was asked.
      told.push({ ...from, papers });
      if (refuse) throw new Error('the library is closing');
    });
    const asked = await b.g.join({ folder: shared, code: await a.g.invite(id, 'member'), name: 'Grace' });
    await a.g.exchange();
    await a.g.approve(id, (await a.g.requests(id))[0]!.id, asked.checkCode);
    await b.g.exchange();
    const grace = (await a.g.people(id)).find((p) => p.name === 'Grace')!;
    await a.g.removePerson(id, grace.key);
    // The removal is in the folder before B looks (R6-6-14): A's own follow-up look is not awaited by removePerson, and a
    // write the folder refused for a moment waits in A's outbox until a later look.
    await a.g.exchange();
    expect(a.g.list()[0]!.folderStatus?.unsent ?? 0).toBe(0);
    // One look of B that read the whole folder and did not fail must reach the removal. Only a look that was not whole
    // or failed (a file held for a moment, as the product allows) is followed by another, at most three; each says why.
    for (let i = 0; ; i++) {
      const logged = b.logged.length;
      await b.g.exchange();
      if (told.length) break;
      const v = b.g.list()[0]!;
      const partial = !v.folderStatus?.complete || v.last?.status === 'failed' || b.logged.length > logged;
      expect(partial && i < 2, JSON.stringify({ look: i, last: v.last, status: v.folderStatus, logged: b.logged.map(String) })).toBe(true);
    }
    // Removal ended access to every paper: the library was asked, for this group and this member.
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]).toMatchObject({ workspaceId: id, name: 'Reading group', papers: null });
    expect(told[0]!.memberId).toBeTruthy();
    // It could not be done: the group is not removed, and the person is told what to do.
    await expect(b.g.forget(id)).rejects.toMatchObject({ code: 'not-removable', message: expect.stringMatching(/could not be moved to your library.*Start ResearchBase again/) });
    expect(b.g.list().map((g) => g.workspaceId)).toEqual([id]);
    // Once it can, removing the group asks again first and goes on.
    refuse = false;
    const before = told.length;
    await b.g.forget(id);
    expect(told.length).toBe(before + 1);
    expect(b.g.list()).toEqual([]);
  });

  it('removing a group from this computer deletes its copy and forgets its keys; the shared folder is untouched', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const forgot: string[] = [];
    a.keys.forget = async (group: string) => { forgot.push(group); };
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const before = fs.readdirSync(shared, { recursive: true }).length;
    const dirs = fs.readdirSync(path.join(a.data, 'folder-groups'));
    expect(dirs).toHaveLength(1);
    await a.g.forget(made.workspaceId);
    expect(a.g.list()).toEqual([]);
    expect(forgot).toEqual([made.workspaceId.slice('folder-'.length)]);
    expect(fs.readdirSync(path.join(a.data, 'folder-groups'))).toEqual([]);
    expect(fs.readdirSync(shared, { recursive: true }).length).toBe(before);
    // Not listed after a restart either.
    const again = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
    closing.push(() => again.close());
    await again.opened;
    expect(again.list()).toEqual([]);
  });

  it('a removal another program holds up (R6-4g-03): tried again; what is still left goes at the next start, under either name; a directory no removal noted stays', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const root = path.join(a.data, 'folder-groups');
    const [own] = fs.readdirSync(root);
    // A directory of another group this computer has no entry for (a restore that could not read the list): kept.
    fs.mkdirSync(path.join(root, 'g-unlisted'));
    fs.writeFileSync(path.join(root, 'g-unlisted', 'changes.db'), 'not sent yet');
    // The rename fails every time, as when another program holds a file in it; so does the removal.
    const held = Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw held; });
    const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw held; });
    let renames = 0;
    try {
      await a.g.forget(made.workspaceId);
      renames = rename.mock.calls.filter(([from]) => path.resolve(String(from)) === path.resolve(root, own!)).length;
    } finally {
      rename.mockRestore();
      rm.mockRestore();
    }
    expect(renames).toBe(5);
    expect(a.g.list()).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual(['g-unlisted', own].sort());
    // At the next start the removed group's directory goes, under its own name; the other stays.
    const again = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
    closing.push(() => again.close());
    await again.opened;
    expect(fs.readdirSync(root)).toEqual(['g-unlisted']);
    expect(a.app.prepare("select value from setting where key = 'folder-groups-removing'").get()).toBeUndefined();
  });

  it('a removal whose rename succeeds and whose deletion fails is finished at the next start, under the new name (R6-4h-05)', async () => {
    const a = await computer('a');
    const made = await a.g.create({ folder: t.path('shared'), groupName: 'Reading group', personName: 'Ada' });
    const root = path.join(a.data, 'folder-groups');
    const [own] = fs.readdirSync(root);
    const held = Object.assign(new Error('EBUSY: resource busy or locked, rmdir'), { code: 'EBUSY' });
    const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw held; });
    try {
      await a.g.forget(made.workspaceId);
    } finally {
      rm.mockRestore();
    }
    expect(fs.readdirSync(root)).toEqual([`.removed-${own}`]);
    expect(a.app.prepare("select value from setting where key = 'folder-groups-removing'").get()).toBeDefined();
    // Another left over, and the first held still at the next start: the second goes all the same (R6-4i-07).
    fs.mkdirSync(path.join(root, '.removed-g-zz'));
    const first = path.resolve(root, `.removed-${own}`);
    const real = fs.rmSync;
    const held1 = vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => { if (path.resolve(String(p)) === first) throw held; return real(p, o); });
    try {
      const mid = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
      closing.push(() => mid.close());
      await mid.opened;
    } finally {
      held1.mockRestore();
    }
    expect(fs.readdirSync(root)).toEqual([`.removed-${own}`]);
    const again = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
    closing.push(() => again.close());
    await again.opened;
    expect(fs.readdirSync(root)).toEqual([]);
    expect(a.app.prepare("select value from setting where key = 'folder-groups-removing'").get()).toBeUndefined();
  });

  it.runIf(process.platform === 'win32')('on Windows a note written with another letter case still finishes its removal, and never one an entry names (R6-4i-07)', async () => {
    const a = await computer('a');
    const made = await a.g.create({ folder: t.path('shared'), groupName: 'Reading group', personName: 'Ada' });
    const root = path.join(a.data, 'folder-groups');
    const [own] = fs.readdirSync(root);
    fs.mkdirSync(path.join(root, 'g-left'));
    const note = JSON.stringify([path.join(root, 'g-left').toUpperCase(), path.join(root, own!).toUpperCase()]);
    a.app.prepare("insert into setting(key, value) values ('folder-groups-removing', ?) on conflict(key) do update set value = excluded.value").run(note);
    const again = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
    closing.push(() => again.close());
    await again.opened;
    expect(fs.readdirSync(root)).toEqual([own]);
    expect(again.list().map((g) => g.workspaceId)).toEqual([made.workspaceId]);
  });

  it('a removal cut short just after the group\u2019s entry went is finished at the next start; a note outside the groups\u2019 directory or unreadable removes nothing (R6-4h-03)', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const made = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const root = path.join(a.data, 'folder-groups');
    const [own] = fs.readdirSync(root);
    // The removal stops right after the entry is written without the group, as at a crash.
    const g = a.g as unknown as { keepEntries: (e: unknown) => void };
    const keep = g.keepEntries.bind(g);
    const stop = vi.spyOn(g, 'keepEntries').mockImplementation((e) => { keep(e); throw new Error('stopped'); });
    try {
      await expect(a.g.forget(made.workspaceId)).rejects.toThrow('stopped');
    } finally {
      stop.mockRestore();
    }
    expect(fs.readdirSync(root)).toEqual([own]);
    const note = (v: string) => a.app.prepare("insert into setting(key, value) values ('folder-groups-removing', ?) on conflict(key) do update set value = excluded.value").run(v);
    const noted = () => a.app.prepare("select value from setting where key = 'folder-groups-removing'").get();
    const start = async () => {
      const again = new FolderGroups(a.app, a.data, { keys: a.keys, log: () => undefined, manual: true });
      closing.push(() => again.close());
      await again.opened;
      return again;
    };
    await start();
    expect(fs.readdirSync(root)).toEqual([]);
    expect(noted()).toBeUndefined();
    // A note naming a directory elsewhere (a changed or damaged setting): nothing there is removed, and the note goes.
    const elsewhere = t.path('elsewhere');
    fs.writeFileSync(path.join(elsewhere, 'mine.txt'), 'keep');
    note(JSON.stringify([elsewhere, path.join(root, '..', 'folder-groups')]));
    await start();
    expect(fs.readFileSync(path.join(elsewhere, 'mine.txt'), 'utf8')).toBe('keep');
    expect(fs.existsSync(root)).toBe(true);
    expect(noted()).toBeUndefined();
    // A value that is not a list counts as none: the start and the next removal go on.
    note('{"not":"a list"}');
    fs.mkdirSync(path.join(root, '.removed-g-old'));
    const again = await start();
    expect(fs.readdirSync(root)).toEqual([]);
    const next = await again.create({ folder: t.path('shared2'), groupName: 'Second', personName: 'Ada' });
    await again.forget(next.workspaceId);
    expect(fs.readdirSync(root)).toEqual([]);
    expect(noted()).toBeUndefined();
  });

  it('refuses a shared folder that holds this computer\u2019s data folder, to create and to join (C-5): no live database is ever synchronized', async () => {
    const a = await computer('a');
    const made = await a.g.create({ folder: t.path('shared'), groupName: 'G', personName: 'Ada' });
    const b = await computer('b');
    // The folder that holds B's data folder, chosen to create a group and to join one: refused before anything else.
    const holding = path.dirname(b.data);
    await expect(b.g.create({ folder: holding, groupName: 'G', personName: 'Grace' })).rejects.toThrow(/own data folder/);
    await expect(b.g.join({ folder: holding, code: await a.g.invite(made.workspaceId, 'member'), name: 'Grace' })).rejects.toThrow(/own data folder/);
    expect(b.g.list()).toHaveLength(0);
    expect(fs.existsSync(path.join(holding, MARKER))).toBe(false);
  });

  it('refuses a folder that is not empty, inside the data folder, or already used here; a code for another group is refused', async () => {
    const a = await computer('a');
    const full = t.path('full');
    fs.writeFileSync(path.join(full, 'notes.txt'), 'mine');
    await expect(a.g.create({ folder: full, groupName: 'G', personName: 'Ada' })).rejects.toThrow(/not empty/);
    await expect(a.g.create({ folder: path.join(a.data), groupName: 'G', personName: 'Ada' })).rejects.toThrow(/data folder/);
    const inside = path.join(a.data, 'inside');
    fs.mkdirSync(inside);
    await expect(a.g.create({ folder: inside, groupName: 'G', personName: 'Ada' })).rejects.toThrow(/data folder/);
    // What providers put in every folder does not count.
    const fresh = t.path('fresh');
    fs.writeFileSync(path.join(fresh, 'desktop.ini'), '');
    const made = await a.g.create({ folder: fresh, groupName: 'G', personName: 'Ada' });
    await expect(a.g.create({ folder: fresh, groupName: 'G', personName: 'Ada' })).rejects.toThrow(/already/);
    const code = await a.g.invite(made.workspaceId, 'reader');

    // B is given A's code but chooses another group's folder: refused before anything is written there.
    const b = await computer('b');
    const other = t.path('other');
    const c = await computer('c');
    await c.g.create({ folder: other, groupName: 'Other', personName: 'Cyd' });
    const before = fs.readdirSync(other, { recursive: true }).length;
    await expect(b.g.join({ folder: other, code, name: 'Grace' })).rejects.toThrow();
    expect(fs.readdirSync(other, { recursive: true }).length).toBe(before);
  });
});

describe('a page changed on two computers before either saw the other\u2019s change', () => {
  it('the second computer\u2019s change, refused as out of date, is offered to its person and stays so until decided (tutorial 20)', async () => {
    const shared = t.path('shared');
    const a = await computer('a');
    const b = await computer('b');
    const { workspaceId: ws } = await a.g.create({ folder: shared, groupName: 'Reading group', personName: 'Ada' });
    const code = await a.g.invite(ws, 'member');
    const asked = await b.g.join({ folder: shared, code, name: 'Grace' });
    await a.g.exchange();
    const [request] = await a.g.requests(ws);
    await a.g.approve(ws, request!.id, asked.checkCode);
    const project = await a.g.createProject(ws, 'Reading');
    for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
    const page = a.g.workspace(ws)!.shared.change({ do: 'write-page', projectId: project, workId: null, title: 'Reading notes', text: 'What we read.', handout: false }) as string;
    for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
    // Apart: each changes the text from the same version; A's reaches the folder first, and B's computer sees it there
    // before it writes its own.
    a.g.workspace(ws)!.shared.change({ do: 'edit', id: page, patch: { text: 'What we read. Ada first.' }, seen: { text: 'What we read.' } });
    b.g.workspace(ws)!.shared.change({ do: 'edit', id: page, patch: { text: 'What we read. Grace first.' }, seen: { text: 'What we read.' } });
    await a.g.exchange();
    await b.g.exchange();
    const textOf = (c: typeof a) => (c.g.workspace(ws)!.shared.view({ projectId: project }).find((x) => x.id === page) as { text?: string } | undefined)?.text;
    expect([textOf(a), textOf(b)]).toEqual(['What we read. Ada first.', 'What we read. Ada first.']);
    const offered = () => b.g.workspace(ws)!.issues().conflicts;
    expect(offered()).toEqual([expect.objectContaining({ recordId: page, field: 'text', mine: 'What we read. Grace first.', theirs: 'What we read. Ada first.' })]);
    expect(a.g.workspace(ws)!.issues().conflicts).toEqual([]);
    // Another change of the page, of another field, settles nothing: the choice stays Grace's.
    a.g.workspace(ws)!.shared.change({ do: 'edit', id: page, patch: { title: 'Notes on what we read' }, seen: { title: 'Reading notes' } });
    for (let i = 0; i < 2; i++) { await a.g.exchange(); await b.g.exchange(); }
    expect(offered()).toHaveLength(1);
    const [c] = offered();
    b.g.workspace(ws)!.decide({ do: 'keep-both', id: c!.id, mark: c!.mark });
    for (let i = 0; i < 2; i++) { await b.g.exchange(); await a.g.exchange(); }
    expect(offered()).toEqual([]);
    for (const x of [a, b]) expect(textOf(x)).toMatch(/Ada first[\s\S]*Grace first|Grace first[\s\S]*Ada first/);
  });
});
