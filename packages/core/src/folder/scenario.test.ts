import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { LocalCore } from '../service/localCore';
import { syntheticPdf } from '../testing';
import { nameOf, wellFormed } from './seal';
import { placeOf } from './layout';
import { wrapHeaderOf } from './wrap';
import { memoryKeys } from './testing/memoryKeys';
import { StandIn } from './testing/standIn';
import { differentialOf } from './testing/differential';
import type { FolderGroups } from './groups';

/**
 * The owner's scenario of RUN6 §6 (M4), with three whole cores, each on its own data folder and its own synchronized
 * folder, which the stand-in keeps in step as a provider's application would (delays, repeated and truncated
 * deliveries, placeholders, names changed in case, a provider's stray files, a computer offline). The computers look
 * between the provider's steps, so each meets deliveries still in flight (R6-4-01); what each met is read from its own
 * memory of the folder. It is a simulation: nothing here is verified with Google Drive, OneDrive, SharePoint or a
 * network share (ADR 0062 §15).
 */

/** Every address a core tried to reach: a folder group reaches none. */
const asked: string[] = [];
const made: string[] = [];
const open: LocalCore[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const RIGHTS = { basis: 'own-work' as const, licence: '', unpublished: false, institutionApproved: false };
const files = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
/** A SQLite database or its log, whatever its name: a provider's own `Thumbs.db` is not one. */
const isDatabase = (f: string) => { const b = fs.readFileSync(f); return b.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')) || (b.length >= 4 && [0x377f0682, 0x377f0683].includes(b.readUInt32BE(0))); };
/** How many files under a folder hold these characters. */
const holds = (d: string, words: string) => files(d).filter((f) => fs.readFileSync(f).includes(Buffer.from(words))).length;

type Who = 'a' | 'b' | 'c';
const keysOf = () => Object.assign(memoryKeys(), { available: async () => true, forget: async () => undefined });
type Person = { core: LocalCore; home: string; keys: ReturnType<typeof keysOf>; who: Who };
/** The people, with names long enough not to arise by chance in sealed bytes (R6-4-17). */
const ADA = 'Adaline Zyxtest';
const GRACE = 'Gracelyn Zyxtest';
const LIN = 'Linnea Zyxtest';

/**
 * What the computers met, from their own memory of the folder after each look (R6-4-01): files under a group's name
 * that were not yet whole (a delivery cut short, read as a stray until it changes), and looks with files waiting
 * (placeholders).
 */
const met = { truncated: new Set<string>(), waiting: 0, rounds: 0 };
/** B-7b's differential on one computer's group (R6-1-11): how many records it compared. */
const compared = (x: Person, ws: string) => differentialOf((x.core as unknown as { groupsHere: { folders: FolderGroups } }).groupsHere.folders, ws);

function observe(x: Person, ws: string | null): void {
  const groups = path.join(x.home, 'folder-groups');
  if (fs.existsSync(groups)) for (const d of fs.readdirSync(groups)) {
    const file = path.join(groups, d, 'record.json');
    if (!fs.existsSync(file)) continue;
    const memory = (JSON.parse(fs.readFileSync(file, 'utf8')) as { memory?: { strays?: Record<string, { why: string }> } }).memory;
    for (const [rel, s] of Object.entries(memory?.strays ?? {})) if (placeOf(rel) && s.why === 'not a file of the group') met.truncated.add(`${x.who} ${rel}`);
  }
  const g = ws ? x.core.getSnapshot().groups?.groups.find((y) => y.workspaceId === ws) : undefined;
  if ((g?.folderStatus?.waiting ?? 0) > 0) met.waiting++;
}

/** A computer's own change, sent by the provider: what another may still have to look at. */
const WROTE = /^\d+ \S+ (put|delete|conflict) /;

async function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-scenario-'));
  met.truncated.clear();
  met.waiting = 0;
  met.rounds = 0;
  made.push(root);
  const synced: Record<Who, string> = { a: path.join(root, 'sync-a', 'Group'), b: path.join(root, 'sync-b', 'Group'), c: path.join(root, 'sync-c', 'Group') };
  const net = new StandIn(synced, { seed: Number(process.env.RB_SCENARIO_SEED ?? 7), faults: { delay: [0, 2], duplicate: 0.1, partial: 0.15, placeholder: 0.1, caseVariant: 0.05, strays: 0.05 } });
  /** A computer: its core on its data folder, its keys in a stand-in for the main process (kept across a restart). */
  const person = async (who: Who, again?: Person): Promise<Person> => {
    const home = again?.home ?? path.join(root, `data-${who}`);
    const keys = again?.keys ?? keysOf();
    const kept = new Map<string, string>();
    const core = await LocalCore.open({
      dataDir: home, extractor: new InProcessExtractor(pdfjsPackageDir()),
      // Groups start only with a network; a folder group must never use it, so every request fails here.
      network: { fetch: async (url) => { asked.push(String(url)); throw new Error('no network in this test'); } },
      host: {
        secrets: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } },
        openBrowser: async () => false,
        chooseFolder: async () => synced[who],
        folderKeys: keys,
        // The folder as the provider's application leaves it on this computer, placeholders included.
        folderFs: (at) => { expect(at).toBe(synced[who]); return net.fsFor(who); },
      },
    });
    open.push(core);
    return { core, home, keys, who };
  };
  let ws: string | null = null;
  const look = async (c: Person) => { await c.core.groupExchange(); observe(c, ws); };
  const settle = () => { try { net.settle(); } catch (e) { throw new Error(`${(e as Error).message}; the provider's last steps:\n${net.log.slice(-30).join('\n')}`); } };
  /** Whether each of a computer's folder groups was read whole at its last look. */
  const readWhole = (c: Person) => (c.core.getSnapshot().groups?.groups ?? []).every((g) => !g.folderStatus || g.folderStatus.complete);
  /** A computer's open groups not read whole at its last look (R6-7b-03). */
  const openUnread = (c: Person) => (c.core.getSnapshot().groups?.groups ?? []).filter((g) => g.state === 'open' && g.folderStatus && !g.folderStatus.complete).map((g) => `${c.who}: ${g.folderStatus!.message ?? g.name}`);
  /**
   * The computers named look between the provider's steps, meeting what is still on its way (R6-4-01); then the
   * provider delivers everything and each looks again, at least twice, until a round in which none of them wrote and
   * each read the folder whole (R6-7: a fixed count of looks could end on one that met a file still arriving, or before
   * another computer looked at what one wrote last). After six rounds, one still writing fails, and so does one whose
   * group is open and still not read whole (R6-7b-03); a computer removed is not counted, since its group is no longer open (R6-7c-04). The most
   * rounds a sync needed are kept (`met.rounds`), so that a slower convergence shows in RB_SCENARIO_LOG.
   */
  const sync = async (...cs: Person[]) => {
    for (let i = 0; i < 4; i++) {
      net.step();
      for (const c of cs) await look(c);
    }
    settle();
    for (let round = 1; ; round++) {
      for (const c of cs) await look(c);
      const mark = net.log.length;
      settle();
      const wrote = net.log.slice(mark).filter((l) => WROTE.test(l));
      met.rounds = Math.max(met.rounds, round);
      if (round >= 2 && wrote.length === 0 && cs.every(readWhole)) return;
      if (round >= 6) {
        if (wrote.length) throw new Error(`the computers still write after ${round} settled looks:\n${wrote.slice(0, 10).join('\n')}`);
        const unread = cs.flatMap(openUnread);
        if (unread.length) throw new Error(`open groups still not read whole after ${round} settled looks:\n${unread.join('\n')}`);
        return;
      }
    }
  };
  return { root, synced, net, person, sync, setGroup: (id: string) => { ws = id; } };
}

/** A creates the group; B joins as a member, C as a reader; A shares a paper and its PDF with a project. */
async function groupOfThree() {
  const w = await world();
  const a = await w.person('a');
  const created = await a.core.folderGroupCreate('Reading group', ADA);
  expect(created).not.toBeNull();
  const ws = created!.workspaceId;
  w.setGroup(ws);
  const join = async (who: 'b' | 'c', name: string, role: 'member' | 'reader') => {
    const code = await a.core.folderGroupInvite(ws, role);
    await w.sync(a);
    const x = await w.person(who);
    const request = await x.core.folderGroupJoin(code, name);
    await w.sync(x, a);
    const r = (await a.core.folderGroupRequests(ws)).find((q) => q.name === name)!;
    expect(r.role).toBe(role);
    await a.core.folderGroupApprove(ws, r.id, request!.checkCode);
    await w.sync(a, x);
    return x;
  };
  const b = await join('b', GRACE, 'member');
  const c = await join('c', LIN, 'reader');
  for (const x of [a, b, c]) expect(x.core.getSnapshot().groups?.groups.find((g) => g.workspaceId === ws)).toMatchObject({ state: 'open', name: 'Reading group' });

  const project = await a.core.folderGroupCreateProject(ws, 'Caching');
  const share = async (text: string, projectId: string) => {
    const { workId: mine } = await a.core.importPdf(syntheticPdf([[text, 'A synthetic study of caches.'], ['Second page', 'More of it.']]), `${text}.pdf`);
    await a.core.whenTextReady();
    await w.sync(a);
    const before = new Set((await a.core.groupLibrary(ws)).papers.map((p) => p.id));
    await a.core.groupAddPapers(ws, [mine], projectId, null);
    await w.sync(a);
    const workId = (await a.core.groupLibrary(ws)).papers.find((p) => !before.has(p.id))!.id;
    const version = a.core.getSnapshot().works.find((x) => x.work.id === mine)!.versions[0]!.version;
    expect(await a.core.groupShareVersion(ws, version.id, { workId, projectId, kind: 'pdf', label: 'Preprint', rights: RIGHTS, confirmed: true })).toMatchObject({ shared: true });
    return workId;
  };
  const workId = await share('Zyxcaches in the small', project);
  await w.sync(a, b, c);
  const keyOf = async (name: string) => (await a.core.folderGroupPeople(ws)).find((p) => p.name === name)!.key;
  return { w, a, b, c, ws, project, workId, share, keyOf };
}

describe('the owner\u2019s scenario through a shared folder (RUN6 §6, M4)', () => {
  it('B reads the shared PDF offline and keeps a note of their own, which goes to no folder', async () => {
    const { w, a, b, c, ws, workId } = await groupOfThree();
    for (const x of [b, c]) expect((await x.core.groupLibrary(ws)).papers).toHaveLength(1);
    const listed = await b.core.groupVersions(ws, workId, true);
    expect(listed.versions).toHaveLength(1);
    const versionId = listed.versions[0]!.id;
    // A shared file is fetched when it is opened, not at a look: in B's folder it may still be a placeholder of the
    // provider's, which the first open meets and is told to open again (the stand-in's placeholders; R6-7).
    let first: Awaited<ReturnType<typeof b.core.groupOpenVersion>> | undefined;
    for (let i = 0; i < 3 && !first; i++) {
      first = await b.core.groupOpenVersion(ws, workId, versionId).catch((e: Error) => {
        if (i < 2 && /has not arrived in the group folder on this computer yet/.test(e.message)) return undefined;
        throw e;
      });
    }
    if (!first) throw new Error('B could not open the shared file');
    w.net.setOffline('b', true);
    // The shared file gone from B's folder too, as with a network share that is not reachable (R6-4-15): what B opens
    // is B's own copy. It is put back before the provider runs again, so that no deletion reaches the others.
    const sealedFiles = files(path.join(w.synced.b, 'files')).filter((f) => f.toLowerCase().endsWith('.rbf'));
    expect(sealedFiles).toHaveLength(1);
    const aside = `${w.root}${path.sep}aside.rbf`;
    fs.renameSync(sealedFiles[0]!, aside);
    const offline = await b.core.groupOpenVersion(ws, workId, versionId);
    expect(Buffer.from(offline.bytes).equals(Buffer.from(first.bytes))).toBe(true);
    fs.renameSync(aside, sealedFiles[0]!);
    const readId = await b.core.groupRead(ws, workId, versionId);
    const map = await b.core.groupText(ws, workId, versionId);
    const quote = 'synthetic study';
    const start = map.pages[0]!.text.indexOf(quote);
    expect(start).toBeGreaterThanOrEqual(0);
    await b.core.addAnnotation({ workId: readId, anchor: { versionId, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: '', suffix: '' }, category: 'question', body: 'Zyxprivate thought of Gracelyn', audience: { kind: 'private' } });
    expect(b.core.ownAnnotations([readId]).map((n) => n.body)).toEqual(['Zyxprivate thought of Gracelyn']);
    w.net.setOffline('b', false);
    await w.sync(a, b, c);
    for (const d of Object.values(w.synced)) {
      expect(holds(d, 'Zyxprivate')).toBe(0);
      expect(holds(d, 'Zyxcaches')).toBe(0);
      expect(files(d).filter(isDatabase)).toEqual([]);
    }
    expect(asked).toEqual([]);
    // B-7b (R6-4g-02): each computer, C a reader among them, holds what the model shows over its files and keys.
    for (const x of [a, b, c]) expect(await compared(x, ws), `${x.who}: records compared`).toBeGreaterThan(0);
  });

  it('shared notes; one page changed offline on two computers; a reader refused; a restricted project kept from C; C removed; A restores a backup; all converge', async () => {
    const { w, a, b, c, ws, project, workId, share, keyOf } = await groupOfThree();

    // A provider's conflict copy of a pack on B's computer, and a statement given another case on C's: each computer
    // takes them in by content and leaves every file under its own name (§9, R6-4-08); nothing is lost.
    const packs = [...w.net.filesOf('b')].filter(([rel]) => rel.startsWith('ops/'));
    const statements = [...w.net.filesOf('c')].filter(([rel]) => rel.startsWith('charter/'));
    const [copyOf, copyBytes] = packs[0]!;
    const [caseOf] = statements[0]!;
    fs.copyFileSync(path.join(w.synced.b, ...copyOf.split('/')), path.join(w.synced.b, ...copyOf.replace(/\.rbpack$/, ' (1).rbpack').split('/')));
    const upper = `charter/${caseOf.split('/')[1]!.toUpperCase()}`;
    fs.renameSync(path.join(w.synced.c, ...caseOf.split('/')), path.join(w.synced.c, ...upper.split('/')));
    await w.sync(a, b, c);
    await w.sync(a, b, c);
    for (const who of ['a', 'b', 'c'] as const) {
      const names = [...w.net.filesOf(who).keys()];
      expect(w.net.filesOf(who).get(copyOf), `${who}: the pack under its name`).toEqual(copyBytes);
      expect(names.filter((n) => n.includes(' (1)') || n === upper), `${who}: no copy left`).toEqual([]);
      expect(names, `${who}: the statement under its name`).toContain(caseOf);
    }

    const backup = await a.core.runBackup();
    // Ada's own paper, added after the backup: the restore takes it back out of her library.
    const { workId: later } = await a.core.importPdf(syntheticPdf([['Zyxpersonal after the backup', 'Only Ada has it.']]), 'Later.pdf');
    await a.core.whenTextReady();

    // A and B share notes on the paper; C, a reader, reads them and is refused writing one.
    const note = (x: Person, text: string) => x.core.groupSharedChange(ws, { do: 'share-annotation', projectId: project, workId, category: 'claim', text, quote: 'synthetic study', page: 1 });
    await note(a, 'Zyxshared note of Ada');
    await note(b, 'Zyxshared note of Grace');
    await expect(note(c, 'Zyxshared note of Lin')).rejects.toThrow();
    await w.sync(a, b, c);
    const notesOn = async (x: Person) => (await x.core.groupShared(ws, { workId })).filter((i) => i.kind === 'shared-annotation').map((i) => (i as { text: string }).text).sort();
    for (const x of [a, b, c]) expect(await notesOn(x)).toEqual(['Zyxshared note of Ada', 'Zyxshared note of Grace']);

    // One page, changed by A and by B while both are offline: nothing is lost; the one shown is the same everywhere,
    // and the other is offered to its writer, who keeps both.
    const page = (await a.core.groupSharedChange(ws, { do: 'write-page', projectId: project, workId: null, title: 'Zyxreading notes', text: 'First line.', handout: false }))!;
    await w.sync(a, b, c);
    w.net.setOffline('a', true);
    w.net.setOffline('b', true);
    await a.core.groupSharedChange(ws, { do: 'edit', id: page, patch: { text: 'First line. From Ada.' }, seen: { text: 'First line.' } });
    await b.core.groupSharedChange(ws, { do: 'edit', id: page, patch: { text: 'First line. From Grace.' }, seen: { text: 'First line.' } });
    await w.sync(a, b);
    w.net.setOffline('a', false);
    w.net.setOffline('b', false);
    await w.sync(a, b, c);
    await w.sync(a, b, c);
    const pageOn = async (x: Person) => ((await x.core.groupShared(ws, { projectId: project })).find((i) => i.id === page) as { text: string }).text;
    const shown = await pageOn(a);
    for (const x of [b, c]) expect(await pageOn(x)).toBe(shown);
    // Only Grace, whose change is not the one shown, is asked; her own text is "mine" (a server asks only the writer
    // whose change it refused). Ada's text is shown, and Lin wrote neither.
    const offered: { who: Who; mine: string; theirs: string; id: number; mark: string }[] = [];
    for (const x of [a, b, c]) for (const k of (await x.core.groupIssues(ws)).conflicts) offered.push({ who: x.who, mine: k.mine, theirs: k.theirs, id: k.id, mark: k.mark });
    const writer = shown.includes('Ada') ? 'b' : 'a';
    expect.soft(offered.map(({ id: _i, mark: _m, ...k }) => k)).toEqual([{ who: writer, mine: shown.includes('Ada') ? 'First line. From Grace.' : 'First line. From Ada.', theirs: shown }]);
    const asks = offered.find((k) => k.who === writer)!;
    await (writer === 'a' ? a : b).core.groupDecide(ws, { do: 'keep-both', id: asks.id, mark: asks.mark });
    await w.sync(a, b, c);
    await w.sync(a, b, c);
    for (const x of [a, b, c]) {
      expect(await pageOn(x)).toContain('From Ada.');
      expect(await pageOn(x)).toContain('From Grace.');
    }

    // A restricted project with B: C sees neither its papers nor its file.
    const quiet = await a.core.folderGroupRestrictProject(ws, 'Zyxquiet results', [await keyOf(GRACE)]);
    await w.sync(a, b, c);
    const hidden = await share('Zyxunpublished result', quiet);
    await w.sync(a, b, c);
    expect((await b.core.groupLibrary(ws)).papers.map((p) => p.id)).toContain(hidden);
    expect((await b.core.groupVersions(ws, hidden, true)).versions).toHaveLength(1);
    expect((await c.core.groupLibrary(ws)).papers.map((p) => p.id)).not.toContain(hidden);
    expect(((await c.core.groupLibrary(ws)).directory?.projects ?? []).map((p) => p.name)).toEqual(['Caching']);
    await expect(c.core.groupVersions(ws, hidden, true).then((v) => v.versions, () => [])).resolves.toEqual([]);

    // A removes C: C's computer stops; what is written after does not reach it.
    await a.core.folderGroupRemovePerson(ws, await keyOf(LIN));
    await w.sync(a, b, c);
    await note(a, 'Zyxwritten after Lin left');
    await w.sync(a, b, c);
    expect(c.core.getSnapshot().groups?.groups.find((g) => g.workspaceId === ws)?.state).not.toBe('open');
    expect(await notesOn(c).catch(() => [])).not.toContain('Zyxwritten after Lin left');

    // A restores the backup made before all this: the personal library goes back; the group is as the folder has it.
    await a.core.restoreBackup(path.basename(backup.dir));
    a.core.close();
    open.splice(open.indexOf(a.core), 1);
    const a2 = await w.person('a', a);
    await w.sync(a2, b);
    await w.sync(a2, b);
    expect(a2.core.getSnapshot().groups?.groups.find((g) => g.workspaceId === ws)).toMatchObject({ state: 'open' });
    expect(a2.core.getSnapshot().works.map((x) => x.work.id)).not.toContain(later);
    expect(await notesOn(a2)).toEqual(await notesOn(b));
    expect(await notesOn(a2)).toEqual(['Zyxshared note of Ada', 'Zyxshared note of Grace', 'Zyxwritten after Lin left']);
    expect(await pageOn(a2)).toBe(await pageOn(b));
    // A writes again after the restore, and B receives it.
    await note(a2, 'Zyxafter the restore');
    await w.sync(a2, b);
    expect(await notesOn(b)).toContain('Zyxafter the restore');

    // Every file under a group's name, in every folder and every computer's cache, is whole: no delivery cut short was
    // taken in, kept or spread (R6-4-01).
    const whole = (rel: string, bytes: Uint8Array) => {
      const at = placeOf(rel);
      return !at || (at.place === 'keys' ? wrapHeaderOf(bytes) !== null : wellFormed(bytes) && nameOf(bytes) === at.name);
    };
    for (const who of ['a', 'b', 'c'] as const) for (const [rel, bytes] of w.net.filesOf(who)) expect([who, rel, whole(rel, bytes)]).toEqual([who, rel, true]);
    for (const x of [a2, b, c]) {
      const caches = files(path.join(x.home, 'folder-groups')).filter((f) => f.split(path.sep).includes('cache'));
      expect(caches.length, `${x.who}: a cache to look at`).toBeGreaterThan(0);
      for (const f of caches) {
        const rel = f.split(`${path.sep}cache${path.sep}`)[1]!.split(path.sep).join('/');
        expect([x.who, rel, whole(rel, new Uint8Array(fs.readFileSync(f)))]).toEqual([x.who, rel, true]);
      }
    }
    for (const d of Object.values(w.synced)) {
      for (const words of ['Zyxshared', 'Zyxreading', 'Zyxquiet', 'Zyxunpublished', 'From Grace', ADA, GRACE, LIN, 'Zyxpersonal']) expect([d, words, holds(d, words)]).toEqual([d, words, 0]);
      expect(files(d).filter(isDatabase)).toEqual([]);
    }
    expect(asked).toEqual([]);

    // B-7b (R6-1-11): on each computer still in the group, its store holds what the model shows over its files and keys.
    for (const x of [a2, b]) expect(await compared(x, ws), `${x.who}: records compared`).toBeGreaterThan(5);

    // Ada's unshared paper stays out of the others' data folders, which hold what was shared (R6-4-16).
    for (const x of open.splice(0)) x.close();
    for (const x of [b, c]) expect([x.who, holds(x.home, 'Zyxpersonal')]).toEqual([x.who, 0]);
    expect(holds(b.home, 'Zyxshared note of Ada'), 'positive control: B keeps what was shared').toBeGreaterThan(0);

    // The computers met what the provider did, not only the stand-in (R6-4-01).
    expect.soft(met.truncated.size).toBeGreaterThan(0);
    expect(met.waiting, 'looks with files still waiting').toBeGreaterThan(0);
    const cased = w.net.log.filter((l) => / as /.test(l)).length;
    if (process.env.RB_SCENARIO_LOG) fs.writeFileSync(process.env.RB_SCENARIO_LOG, JSON.stringify({ seed: process.env.RB_SCENARIO_SEED ?? '7', rounds: met.rounds, truncatedMet: met.truncated.size, looksWaiting: met.waiting, casedByProvider: cased, partial: w.net.log.filter((l) => l.includes('(partial)')).length, repeated: w.net.log.filter((l) => l.endsWith(' again')).length }));
    expect(cased, 'names changed in case by the provider').toBeGreaterThan(0);
  });

  it('a backup made before the computer joined a folder group, restored, keeps the group (as review M23-04 for servers)', async () => {
    const w = await world();
    const a = await w.person('a');
    const b = await w.person('b');
    const ws = (await a.core.folderGroupCreate('Reading group', ADA))!.workspaceId;
    const backup = await b.core.runBackup();
    const code = await a.core.folderGroupInvite(ws, 'member');
    await w.sync(a);
    const request = await b.core.folderGroupJoin(code, 'Grace');
    await w.sync(b, a);
    const r = (await a.core.folderGroupRequests(ws)).find((q) => q.name === 'Grace')!;
    await a.core.folderGroupApprove(ws, r.id, request!.checkCode);
    await w.sync(a, b);
    await b.core.restoreBackup(path.basename(backup.dir));
    b.core.close();
    open.splice(open.indexOf(b.core), 1);
    const b2 = await w.person('b', b);
    await w.sync(a, b2);
    expect(b2.core.getSnapshot().groups?.groups.find((g) => g.workspaceId === ws)).toMatchObject({ state: 'open', name: 'Reading group' });
    const project = await b2.core.folderGroupCreateProject(ws, 'Written after the restore');
    await w.sync(b2, a);
    expect((await a.core.groupLibrary(ws)).directory?.projects.map((p) => p.id)).toContain(project);
    // B-7b (R6-4g-02): a project's name is the group's charter, not a record of the kinds compared, so only the reverse
    // holds here: nothing is live in either store that the model does not show live.
    for (const x of [a, b2]) expect(await compared(x, ws), `${x.who}: records compared`).toBeGreaterThanOrEqual(0);
  });

  it('Exchange now shows its result when it ends, not after the change notice\u2019s delay: with no timer run, the joiner sees the group open (R6-7)', async () => {
    const w = await world();
    const a = await w.person('a');
    const ws = (await a.core.folderGroupCreate('Reading group', ADA))!.workspaceId;
    const code = await a.core.folderGroupInvite(ws, 'member');
    await w.sync(a);
    const b = await w.person('b');
    const request = await b.core.folderGroupJoin(code, 'Grace');
    await w.sync(b, a);
    const r = (await a.core.folderGroupRequests(ws)).find((q) => q.name === 'Grace')!;
    await a.core.folderGroupApprove(ws, r.id, request!.checkCode);
    // A's approval and keys reach B's folder; B has not looked since.
    await w.sync(a);
    const state = () => b.core.getSnapshot().groups?.groups.find((g) => g.workspaceId === ws)?.state;
    expect(state()).toBe('pending');
    // The delayed notice can never come while the timers stand still: only the exchange's own can show the change. A
    // look may meet a placeholder whose read fails once or twice (the stand-in's), so B may look up to three times.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (let i = 0; i < 3 && state() !== 'open'; i++) await b.core.groupExchange();
      expect(state()).toBe('open');
    } finally {
      vi.useRealTimers();
    }
  });
});
