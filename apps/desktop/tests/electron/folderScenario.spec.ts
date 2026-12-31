/// <reference types="node" />
// The owner's scenario of RUN6 §6 in the real application (M4, E-1 to E-3): three computers, each with its own data
// folder and its own synchronized folder, which the stand-in synchronizer keeps in step as a provider's application
// would (delays and reordering, repeated and truncated deliveries, names changed in case, the provider's stray files,
// a computer offline), with a conflict copy and a case-changed name put in by hand. The applications look between the
// provider's steps, so each meets deliveries still in flight; what each met is read from its own memory of the folder
// (R6-4-01). The applications read the disk themselves, so the stand-in's placeholders do not reach them (the core's
// scenario.test.ts has them). It is a simulation: nothing here is verified with Google Drive, OneDrive, SharePoint or a
// network share (ADR 0062 §15). The steps go through the commands the windows call; the dialogs themselves are walked
// in folderGroups.spec.ts.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { placeOf } from '../../../../packages/core/src/folder/layout';
import { nameOf, wellFormed } from '../../../../packages/core/src/folder/seal';
import { StandIn } from '../../../../packages/core/src/folder/testing/standIn';
import { wrapHeaderOf } from '../../../../packages/core/src/folder/wrap';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { keepsSecrets, launch, removeDir, tempData } from './launch';

let dirs: string[];
let running: ElectronApplication[];
test.beforeEach(() => { [dirs, running] = [[], []]; });
test.afterEach(async () => {
  for (const a of running) await a.close().catch(() => undefined);
  for (const d of dirs) removeDir(d);
});
test.setTimeout(600_000);

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
type Who = 'a' | 'b' | 'c';
type Computer = { who: Who; app: ElectronApplication; page: Page; dataDir: string };
type Snap = { works: { work: { id: string }; versions: { version: { id: string; text?: { state: string } } }[] }[]; groups?: { groups: { workspaceId: string; state: string; name: string; folderStatus?: { complete: boolean } | null }[] } };

/** A command of the window's core, with `{ bytes }` sent as bytes; a refusal comes back as an error. */
const tryCall = (page: Page, m: string, args: unknown[] = []) => page.evaluate(async ([mm, aa]) => {
  const r = await (globalThis as unknown as Rb).rb.call(mm as string, (aa as unknown[]).map((x) => (x && typeof x === 'object' && 'bytes' in x ? new Uint8Array(x.bytes as number[]) : x)));
  return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error?.message ?? '' };
}, [m, args] as const);
const call = async <T>(page: Page, m: string, args: unknown[] = []): Promise<T> => {
  const r = await tryCall(page, m, args);
  if (!r.ok) throw new Error(`${m}: ${r.message}`);
  return r.value as T;
};

/** Every file under a folder. */
const files = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
/** How many files under a folder hold these characters (UTF-8 or UTF-16, as a log or a database may keep them). */
const holds = (d: string, words: string) => files(d).filter((f) => { const b = fs.readFileSync(f); return b.includes(Buffer.from(words)) || b.includes(Buffer.from(words, 'utf16le')); }).length;
/** Every file under a group's name is whole: its bytes give its name and have its place's shape (R6-4-01). */
const whole = (rel: string, bytes: Uint8Array) => {
  const at = placeOf(rel);
  return !at || (at.place === 'keys' ? wrapHeaderOf(bytes) !== null : wellFormed(bytes) && nameOf(bytes) === at.name);
};
/** A SQLite database or its log, whatever its name. */
const isDatabase = (f: string) => { const b = fs.readFileSync(f); return b.subarray(0, 16).equals(Buffer.from('SQLite format 3\0')) || (b.length >= 4 && [0x377f0682, 0x377f0683].includes(b.readUInt32BE(0))); };

test('the owner\u2019s scenario on three computers, each with its own synchronized folder kept in step by a stand-in provider (RUN6 §6, E-1 to E-3)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-three-'));
  dirs.push(root);
  const synced: Record<Who, string> = { a: path.join(root, 'sync-a', 'Group'), b: path.join(root, 'sync-b', 'Group'), c: path.join(root, 'sync-c', 'Group') };
  const net = new StandIn(synced, { seed: Number(process.env.RB_SCENARIO_SEED ?? 11), faults: { delay: [0, 2], duplicate: 0.1, partial: 0.15, placeholder: 0, caseVariant: 0.05, strays: 0.05 } });
  /** What the applications met, from their own memory of the folder after each look (R6-4-01). */
  const met = { truncated: new Set<string>(), looks: 0, rounds: 0 };
  const observe = (c: Computer) => {
    met.looks++;
    const groups = path.join(c.dataDir, 'data', 'folder-groups');
    for (const f of files(groups).filter((x) => x.endsWith(`${path.sep}record.json`))) {
      let memory: { strays?: Record<string, { why: string }> } | undefined;
      // Written by a rename while the application runs: a read that meets the moment is skipped.
      try { memory = (JSON.parse(fs.readFileSync(f, 'utf8')) as { memory?: typeof memory }).memory; } catch { continue; }
      for (const [rel, s] of Object.entries(memory?.strays ?? {})) if (placeOf(rel) && s.why === 'not a file of the group') met.truncated.add(`${c.who} ${rel}`);
    }
  };

  const computer = async (who: Who): Promise<Computer> => {
    const dataDir = tempData();
    dirs.push(dataDir);
    const { app, page } = await launch(dataDir);
    running.push(app);
    await app.evaluate((_e, to) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { folder: () => to }; }, synced[who]);
    const local = page.getByRole('button', { name: /Continue locally/ });
    const sync = page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
    await expect(local.or(sync).first()).toBeVisible({ timeout: 30_000 });
    if (await local.isVisible()) await local.click();
    return { who, app, page, dataDir };
  };
  /**
   * The computers named look between the provider's steps, meeting what is still on its way (R6-4-01); then the
   * provider delivers everything and each looks again, at least twice, until a round in which none of them wrote and
   * each read the folder whole (R6-7: a fixed count of looks could end on one that met a file still arriving, or before
   * another computer looked at what one wrote last). After six rounds, one still writing fails, and so does one whose
   * group is open and still not read whole (R6-7b-03); a computer removed is not counted, since its group is no longer open (R6-7c-04). The most
   * rounds an exchange needed are kept (`met.rounds`), so that a slower convergence shows in RB_SCENARIO_LOG.
   */
  const look = async (c: Computer) => { await call(c.page, 'groupExchange'); observe(c); };
  const readWhole = async (c: Computer) => ((await call<Snap>(c.page, 'getSnapshot')).groups?.groups ?? []).every((g) => !g.folderStatus || g.folderStatus.complete);
  const openUnread = async (c: Computer) => ((await call<Snap>(c.page, 'getSnapshot')).groups?.groups ?? []).filter((g) => g.state === 'open' && g.folderStatus && !g.folderStatus.complete).map((g) => `${c.who}: ${g.name}`);
  const exchange = async (...cs: Computer[]) => {
    for (let i = 0; i < 4; i++) {
      net.step();
      for (const c of cs) await look(c);
    }
    net.settle();
    for (let round = 1; ; round++) {
      for (const c of cs) await look(c);
      const mark = net.log.length;
      net.settle();
      const wrote = net.log.slice(mark).filter((l) => /^\d+ \S+ (put|delete|conflict) /.test(l));
      let read = true;
      for (const c of cs) read = (await readWhole(c)) && read;
      met.rounds = Math.max(met.rounds, round);
      if (round >= 2 && wrote.length === 0 && read) return;
      if (round >= 6) {
        if (wrote.length) throw new Error(`the computers still write after ${round} settled looks:\n${wrote.slice(0, 10).join('\n')}`);
        const unread: string[] = [];
        for (const c of cs) unread.push(...(await openUnread(c)));
        if (unread.length) throw new Error(`open groups still not read whole after ${round} settled looks:\n${unread.join('\n')}`);
        return;
      }
    }
  };
  const groupOf = async (c: Computer, ws: string) => (await call<Snap>(c.page, 'getSnapshot')).groups?.groups.find((g) => g.workspaceId === ws);

  const a = await computer('a');
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');

  // A creates; B joins as a member and C as a reader, each approved by A with the check code.
  const { workspaceId: ws } = await call<{ workspaceId: string }>(a.page, 'folderGroupCreate', ['Quokka reading group', 'Ada Test']);
  const join = async (who: 'b' | 'c', name: string, role: 'member' | 'reader') => {
    const invitation = await call<string>(a.page, 'folderGroupInvite', [ws, role]);
    await exchange(a);
    const x = await computer(who);
    const asked = await call<{ checkCode: string }>(x.page, 'folderGroupJoin', [invitation, name]);
    await exchange(x, a);
    const request = (await call<{ id: string; name: string; role: string }[]>(a.page, 'folderGroupRequests', [ws])).find((q) => q.name === name)!;
    expect(request.role).toBe(role);
    await call(a.page, 'folderGroupApprove', [ws, request.id, asked.checkCode]);
    await exchange(a, x);
    return x;
  };
  const b = await join('b', 'Grace Test', 'member');
  const c = await join('c', 'Lin Test', 'reader');
  for (const x of [a, b, c]) expect(await groupOf(x, ws)).toMatchObject({ state: 'open', name: 'Quokka reading group' });
  const keyOf = async (name: string) => (await call<{ name: string; key: string }[]>(a.page, 'folderGroupPeople', [ws])).find((p) => p.name === name)!.key;

  // A shares a paper and its PDF with a project.
  const project = await call<string>(a.page, 'folderGroupCreateProject', [ws, 'Caching']);
  const share = async (text: string, projectId: string) => {
    const { workId: mine } = await call<{ workId: string }>(a.page, 'importPdf', [{ bytes: [...syntheticPdf([[text, 'A synthetic study of caches.'], ['Second page', 'More of it.']])] }, `${text}.pdf`, { projectId: null, collectionId: null }]);
    await expect.poll(async () => (await call<Snap>(a.page, 'getSnapshot')).works.find((w) => w.work.id === mine)?.versions[0]?.version.text?.state, { timeout: 60_000 }).toBe('ready');
    await exchange(a);
    const before = new Set((await call<{ papers: { id: string }[] }>(a.page, 'groupLibrary', [ws])).papers.map((p) => p.id));
    await call(a.page, 'groupAddPapers', [ws, [mine], projectId, null]);
    await exchange(a);
    const workId = (await call<{ papers: { id: string }[] }>(a.page, 'groupLibrary', [ws])).papers.find((p) => !before.has(p.id))!.id;
    const version = (await call<Snap>(a.page, 'getSnapshot')).works.find((w) => w.work.id === mine)!.versions[0]!.version;
    const rights = { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false };
    expect(await call(a.page, 'groupShareVersion', [ws, version.id, { workId, projectId, kind: 'pdf', label: 'Preprint', rights, confirmed: true }])).toMatchObject({ shared: true });
    return workId;
  };
  const workId = await share('Zyxcaches in the small', project);
  await exchange(a, b, c);
  for (const x of [b, c]) expect((await call<{ papers: unknown[] }>(x.page, 'groupLibrary', [ws])).papers).toHaveLength(1);

  // A provider's conflict copy of a pack on B's computer, and a statement given another case on C's: each computer
  // takes them in by content and leaves every file under its own name (§9, R6-4-08); nothing is lost.
  const [copyOf, copyBytes] = [...net.filesOf('b')].find(([rel]) => rel.startsWith('ops/'))!;
  const [caseOf] = [...net.filesOf('c')].find(([rel]) => rel.startsWith('charter/'))!;
  fs.copyFileSync(path.join(synced.b, ...copyOf.split('/')), path.join(synced.b, ...copyOf.replace(/\.rbpack$/, ' (1).rbpack').split('/')));
  const upper = `charter/${caseOf.split('/')[1]!.toUpperCase()}`;
  fs.renameSync(path.join(synced.c, ...caseOf.split('/')), path.join(synced.c, ...upper.split('/')));
  await exchange(a, b, c);
  await exchange(a, b, c);
  for (const who of ['a', 'b', 'c'] as const) {
    const names = [...net.filesOf(who).keys()];
    expect([who, Buffer.from(net.filesOf(who).get(copyOf) ?? []).equals(Buffer.from(copyBytes))]).toEqual([who, true]);
    expect([who, names.filter((n) => n.includes(' (1)') || n === upper)]).toEqual([who, []]);
    expect([who, names.includes(caseOf)]).toEqual([who, true]);
  }
  for (const x of [a, b, c]) expect(await groupOf(x, ws)).toMatchObject({ state: 'open' });

  // B reads the PDF, then offline, and keeps a note of their own.
  const listed = await call<{ versions: { id: string }[] }>(b.page, 'groupVersions', [ws, workId, true]);
  expect(listed.versions).toHaveLength(1);
  const versionId = listed.versions[0]!.id;
  const sizeOf = (page: Page) => page.evaluate(async ([w, p, v]) => {
    const r = await (globalThis as unknown as Rb).rb.call('groupOpenVersion', [w, p, v]);
    return r.ok ? (r.value as { bytes: Uint8Array }).bytes.length : -1;
  }, [ws, workId, versionId] as const);
  const online = await sizeOf(b.page);
  expect(online).toBeGreaterThan(0);
  net.setOffline('b', true);
  // The shared file gone from B's folder too, as with a network share that is not reachable (R6-4-15): what B opens
  // is B's own copy. It is put back before the provider runs again, so that no deletion reaches the others.
  const sealedFiles = files(path.join(synced.b, 'files')).filter((f) => f.toLowerCase().endsWith('.rbf'));
  expect(sealedFiles).toHaveLength(1);
  const aside = path.join(root, 'aside.rbf');
  fs.renameSync(sealedFiles[0]!, aside);
  expect(await sizeOf(b.page)).toBe(online);
  fs.renameSync(aside, sealedFiles[0]!);
  const readId = await call<string>(b.page, 'groupRead', [ws, workId, versionId]);
  const map = await call<{ pages: { text: string }[] }>(b.page, 'groupText', [ws, workId, versionId]);
  const quote = 'synthetic study';
  const start = map.pages[0]!.text.indexOf(quote);
  expect(start).toBeGreaterThanOrEqual(0);
  await call(b.page, 'addAnnotation', [{ workId: readId, anchor: { versionId, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: '', suffix: '' }, category: 'question', body: 'Zyxprivate thought of Grace', audience: { kind: 'private' } }]);
  net.setOffline('b', false);
  await exchange(a, b, c);

  // A and B share notes; C, a reader, reads them and is refused writing one.
  const note = (x: Computer, text: string) => tryCall(x.page, 'groupSharedChange', [ws, { do: 'share-annotation', projectId: project, workId, category: 'claim', text, quote, page: 1 }]);
  expect((await note(a, 'Zyxshared note of Ada')).ok).toBe(true);
  expect((await note(b, 'Zyxshared note of Grace')).ok).toBe(true);
  expect(await note(c, 'Zyxshared note of Lin')).toMatchObject({ ok: false });
  await exchange(a, b, c);
  const notesOn = async (x: Computer) => (await call<{ kind: string; text?: string }[]>(x.page, 'groupShared', [ws, { workId }])).filter((i) => i.kind === 'shared-annotation').map((i) => i.text!).sort();
  for (const x of [a, b, c]) expect([x.who, await notesOn(x)]).toEqual([x.who, ['Zyxshared note of Ada', 'Zyxshared note of Grace']]);

  // A backup on A before the rest; a paper of A's own added after it, which the restore takes back out.
  await call(a.page, 'runBackup');
  const [backup] = await call<{ name: string; problem: string | null }[]>(a.page, 'listBackups');
  expect(backup).toMatchObject({ problem: null });
  const { workId: later } = await call<{ workId: string }>(a.page, 'importPdf', [{ bytes: [...syntheticPdf([['Zyxpersonal after the backup', 'Only Ada has it.']])] }, 'Later.pdf', { projectId: null, collectionId: null }]);

  // One page, changed by A and by B while both are offline: one shown everywhere, the other offered to its writer.
  const page = await call<string>(a.page, 'groupSharedChange', [ws, { do: 'write-page', projectId: project, workId: null, title: 'Zyxreading notes', text: 'First line.', handout: false }]);
  await exchange(a, b, c);
  net.setOffline('a', true);
  net.setOffline('b', true);
  await call(a.page, 'groupSharedChange', [ws, { do: 'edit', id: page, patch: { text: 'First line. From Ada.' }, seen: { text: 'First line.' } }]);
  await call(b.page, 'groupSharedChange', [ws, { do: 'edit', id: page, patch: { text: 'First line. From Grace.' }, seen: { text: 'First line.' } }]);
  await exchange(a, b);
  net.setOffline('a', false);
  net.setOffline('b', false);
  await exchange(a, b, c);
  await exchange(a, b, c);
  const pageOn = async (x: Computer) => (await call<{ id: string; text: string }[]>(x.page, 'groupShared', [ws, { projectId: project }])).find((i) => i.id === page)!.text;
  const shown = await pageOn(a);
  for (const x of [b, c]) expect([x.who, await pageOn(x)]).toEqual([x.who, shown]);
  const writer = shown.includes('Ada') ? b : a;
  const offered: { who: Who; mine: string; theirs: string; id: number; mark: string }[] = [];
  for (const x of [a, b, c]) for (const k of (await call<{ conflicts: { mine: string; theirs: string; id: number; mark: string }[] }>(x.page, 'groupIssues', [ws])).conflicts) offered.push({ who: x.who, ...k });
  expect(offered.map(({ who, mine, theirs }) => ({ who, mine, theirs }))).toEqual([{ who: writer.who, mine: writer === b ? 'First line. From Grace.' : 'First line. From Ada.', theirs: shown }]);
  await call(writer.page, 'groupDecide', [ws, { do: 'keep-both', id: offered[0]!.id, mark: offered[0]!.mark }]);
  await exchange(a, b, c);
  await exchange(a, b, c);
  for (const x of [a, b, c]) {
    const text = await pageOn(x);
    expect([x.who, text.includes('From Ada.'), text.includes('From Grace.')]).toEqual([x.who, true, true]);
  }

  // A restricted project with B: C sees neither its papers nor its file.
  const quiet = await call<string>(a.page, 'folderGroupRestrictProject', [ws, 'Zyxquiet results', [await keyOf('Grace Test')]]);
  await exchange(a, b, c);
  const hidden = await share('Zyxunpublished result', quiet);
  await exchange(a, b, c);
  expect((await call<{ papers: { id: string }[] }>(b.page, 'groupLibrary', [ws])).papers.map((p) => p.id)).toContain(hidden);
  expect((await call<{ versions: unknown[] }>(b.page, 'groupVersions', [ws, hidden, true])).versions).toHaveLength(1);
  const libraryOfC = await call<{ papers: { id: string }[]; directory?: { projects: { name: string }[] } }>(c.page, 'groupLibrary', [ws]);
  expect(libraryOfC.papers.map((p) => p.id)).not.toContain(hidden);
  expect((libraryOfC.directory?.projects ?? []).map((p) => p.name)).toEqual(['Caching']);
  const versionsOfC = await tryCall(c.page, 'groupVersions', [ws, hidden, true]);
  expect(versionsOfC.ok ? (versionsOfC.value as { versions: unknown[] }).versions : []).toEqual([]);

  // A removes C: C's computer stops; what is written after does not reach it.
  await call(a.page, 'folderGroupRemovePerson', [ws, await keyOf('Lin Test')]);
  await exchange(a, b, c);
  expect((await note(a, 'Zyxwritten after Lin left')).ok).toBe(true);
  await exchange(a, b, c);
  expect((await groupOf(c, ws))?.state).not.toBe('open');
  const afterOnC = await tryCall(c.page, 'groupShared', [ws, { workId }]);
  expect(JSON.stringify(afterOnC.ok ? afterOnC.value : [])).not.toContain('Zyxwritten after Lin left');

  // A restores the backup made before the page, the restriction and the removal: A's own library goes back; the group
  // is as the folder has it; A writes again, and B receives it.
  await call(a.page, 'restoreBackup', [backup!.name]);
  await expect.poll(async () => (await call<Snap>(a.page, 'getSnapshot').catch(() => null))?.works.map((w) => w.work.id).includes(later), { timeout: 60_000 }).toBe(false);
  await expect(async () => {
    await exchange(a, b);
    expect(await groupOf(a, ws)).toMatchObject({ state: 'open' });
    expect(await notesOn(a)).toEqual(['Zyxshared note of Ada', 'Zyxshared note of Grace', 'Zyxwritten after Lin left']);
  }).toPass({ timeout: 120_000 });
  expect(await notesOn(b)).toEqual(await notesOn(a));
  expect(await pageOn(a)).toBe(await pageOn(b));
  expect((await note(a, 'Zyxafter the restore')).ok).toBe(true);
  await exchange(a, b);
  expect(await notesOn(b)).toContain('Zyxafter the restore');

  // E-3: every file of every synchronized folder and every computer's data folder. The folders hold nothing readable
  // and no database; B's own note is on B's computer only; C's computer holds nothing of the restricted project and
  // nothing written after C's removal.
  for (const d of Object.values(synced)) {
    for (const words of ['Zyxprivate', 'Zyxcaches', 'Zyxshared', 'Zyxreading', 'Zyxquiet', 'Zyxunpublished', 'Zyxwritten', 'Zyxafter', 'From Grace', 'Ada Test', 'Grace Test', 'Lin Test', 'Quokka']) expect([d, words, holds(d, words)]).toEqual([d, words, 0]);
    expect([d, files(d).filter(isDatabase)]).toEqual([d, []]);
  }
  // The computers are closed first: what each keeps at rest is read, and a running application holds some files locked.
  for (const x of running.splice(0)) await x.close();
  expect(holds(b.dataDir, 'Zyxprivate thought')).toBeGreaterThan(0);
  for (const x of [a, c]) expect([x.who, holds(x.dataDir, 'Zyxprivate thought')]).toEqual([x.who, 0]);
  expect(holds(c.dataDir, 'Zyxshared note of Ada')).toBeGreaterThan(0);
  for (const words of ['Zyxquiet results', 'Zyxunpublished result', 'Zyxwritten after Lin left', 'Zyxafter the restore']) expect(['c', words, holds(c.dataDir, words)]).toEqual(['c', words, 0]);
  // Ada's unshared paper stays out of the others' data folders, which hold what was shared (R6-4-16).
  for (const x of [b, c]) expect([x.who, holds(x.dataDir, 'Zyxpersonal')]).toEqual([x.who, 0]);
  // Every file under a group's name, in every folder and every computer's cache, is whole: no delivery cut short was
  // taken in, kept or spread (R6-4-01).
  for (const who of ['a', 'b', 'c'] as const) for (const [rel, bytes] of net.filesOf(who)) expect([who, rel, whole(rel, bytes)]).toEqual([who, rel, true]);
  for (const x of [a, b, c]) {
    const caches = files(path.join(x.dataDir, 'data', 'folder-groups')).filter((f) => f.split(path.sep).includes('cache'));
    expect([x.who, caches.length > 0]).toEqual([x.who, true]);
    for (const f of caches) {
      const rel = f.split(`${path.sep}cache${path.sep}`)[1]!.split(path.sep).join('/');
      expect([x.who, rel, whole(rel, new Uint8Array(fs.readFileSync(f)))]).toEqual([x.who, rel, true]);
    }
  }
  // The applications met the faults, not only the stand-in: deliveries cut short, read as strays until whole (R6-4-01).
  const seen = (what: string) => net.log.filter((l) => l.includes(what)).length;
  const counts = { deliveries: seen(' got '), repeated: seen(' again'), truncated: seen('(partial)'), cased: net.log.filter((l) => / as /.test(l)).length, uploads: seen(' put '), truncatedMet: met.truncated.size, looks: met.looks, rounds: met.rounds };
  if (process.env.RB_SCENARIO_LOG) fs.appendFileSync(process.env.RB_SCENARIO_LOG, `${JSON.stringify({ seed: process.env.RB_SCENARIO_SEED ?? '11', ...counts })}\n`);
  expect(counts.repeated).toBeGreaterThan(0);
  expect(counts.truncatedMet, 'deliveries cut short, met by an application').toBeGreaterThan(0);
});
