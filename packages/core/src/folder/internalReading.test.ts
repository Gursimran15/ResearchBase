import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { FolderFiles } from './files';
import { isPack } from '@researchbase/domain/folder/state';
import type { Op, Pack } from '@researchbase/domain/folder/types';
import { grantAdmin, heldKeys, keep, restrictProject, revokeAdmin, view, writePack } from './group';
import { internalReadingProjects, readingGrants } from './projectRules';
import { joinedGroup, linkFor, syncOnce, tempDirs, type Computer } from './testing/groupKit';

// Internal Research Group Reading in a shared folder (D-235, ADR 0063 §4, TC-SHR-07). The option is a `reading-rule`
// record that counts only when every head of it was written by a current owner or administrator; each grant for internal
// reading is a `reading-grant` record that counts only when its sharer wrote every head of it. Both are kinds an rc.6
// computer skips, so it neither lists such a file nor rewrites such a grant as an ordinary one (R7-1-01 to -03).

let t: ReturnType<typeof tempDirs>;
afterEach(() => t?.cleanup());
const WS = '/v1/workspaces/ws-folder';

const filesOf = (x: Computer, name: string) => new FolderFiles({
  workspaceId: 'ws-folder', device: x.r.device, view: () => view(x.p, x.r), keys: () => heldKeys(x.p, x.r),
  write: async (ops, scope) => { const w = await writePack(x.p, x.r, ops, scope); x.r = w.record; return w.id; },
  cache: x.p.cache, folder: x.p.folder, uploads: path.join(t.path('uploads'), name),
});

const bytes = new TextEncoder().encode('%PDF-1.4 a synthetic file read inside one project');
const sha = createHash('sha256').update(bytes).digest('hex');
const asked = (basis: string, o: { confirmed?: boolean; internalReading?: boolean; publicChecked?: boolean; versionId?: string; workId?: string } = {}) => ({
  json: {
    workId: o.workId ?? 'work-1', versionId: o.versionId ?? 'ver-1', projectId: 'project-open', sha256: sha, size: bytes.length, kind: 'pdf', label: '', fileName: 'paper.pdf',
    rights: { basis, licence: '', unpublished: false, institutionApproved: false }, confirmed: o.confirmed ?? true, ...(o.internalReading === undefined ? {} : { internalReading: o.internalReading }),
    ...(o.publicChecked === false ? {} : { publicChecked: true }),
  },
});
const body = (r: { json: unknown }) => r.json as Record<string, unknown>;
const everyone = async (xs: Computer[]) => { for (const x of [...xs, ...xs]) await syncOnce(x); };

async function group() {
  t = tempDirs();
  const { owner: a, others: [b, c] } = await joinedGroup(t, ['member', 'member']);
  a.r = (await writePack(a.p, a.r, [{ record: 'project-open', body: { kind: 'project', project: null, body: { name: 'Open' }, at: new Date().toISOString() } }])).record;
  await everyone([a, b!, c!]);
  return { a, b: b!, c: c! };
}
const projectOf = async (x: Computer) => {
  const r = await (await linkFor(x)).link.send('GET', `${WS}/projects`);
  return (r as { json: { projects: { id: string; internalReading?: boolean }[] } }).json.projects.find((p) => p.id === 'project-open')!;
};
async function share(x: Computer, name: string, basis: string, o: Parameters<typeof asked>[1] = {}) {
  const files = filesOf(x, name);
  const begun = await files.send('POST', `${WS}/files`, asked(basis, o));
  if (body(begun).status !== 'upload') return begun;
  return files.send('PUT', `${WS}/uploads/${String(body(begun).uploadId)}/parts/0`, { bytes });
}

const rec = async (x: Computer, id: string) => (await view(x.p, x.r)).state!.records.get(`group/${id}`);
/** The body every pack carries for a record, latest last. */
const bodies = async (x: Computer, id: string) => [...(await view(x.p, x.r)).packs].flatMap((p) => (p as { ops: { record: string; body?: { kind?: string; body?: Record<string, unknown> } }[] }).ops).filter((o) => o.record === id).map((o) => o.body!);
const write = async (x: Computer, id: string, kind: string, b: Record<string, unknown>, replace = true) => {
  const r = replace ? await rec(x, id) : undefined;
  x.r = (await writePack(x.p, x.r, [{ record: id, body: { kind, project: null, body: b, at: new Date().toISOString() }, ...(r ? { replaces: [...r.heads] } : {}) }])).record;
};
const listed = async (x: Computer, name: string) => body(await filesOf(x, name).send('GET', `${WS}/works/work-1/versions`)).versions as { id: string; grants: { id: string; reading?: string }[] }[];
const personKey = async (x: Computer) => (await view(x.p, x.r)).state!.charter.devices.get(x.r.device)!.personKey;

describe('Internal Research Group Reading through a shared folder (D-235, ADR 0063 §4)', () => {
  it('is off until an owner or administrator turns it on; a member cannot, by the application or by writing its record; a rename leaves it on', async () => {
    const { a, b, c } = await group();
    expect(await projectOf(b)).toMatchObject({ internalReading: false });
    expect(body(await share(b, 'b1', 'institutional-licence', { internalReading: true })).outcome).toMatchObject({ share: 'link-only' });
    await expect((await linkFor(b)).link.setInternalReading('project-open', true)).rejects.toThrow(/owner or administrator/);
    // A member who writes the option by hand, in the project's record or in its own, is not counted by anyone.
    await write(b, 'project-open', 'project', { name: 'Open', internalReading: true });
    await write(b, 'reading-project-open', 'reading-rule', { projectId: 'project-open', on: true });
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: false });
    expect(body(await share(b, 'b2', 'unknown', { internalReading: true })).outcome).toMatchObject({ share: 'link-only' });
    // The owner turns it on, over the member's record; every computer counts it.
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: true, name: 'Open' });
    // A member renames the project: the option is in a record of its own, and stays on.
    await write(c, 'project-open', 'project', { name: 'Open, renamed' });
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: true, name: 'Open, renamed' });
    // A member who writes beside the owner's record, not replacing it: two heads, one not the owner's, so it is off.
    await write(c, 'reading-project-open', 'reading-rule', { projectId: 'project-open', on: true }, false);
    await everyone([a, b, c]);
    expect((await rec(a, 'reading-project-open'))!.heads).toHaveLength(2);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: false });
  });

  it('an administrator’s option holds while they are one, and goes with the role', async () => {
    const { a, b, c } = await group();
    const bKey = await personKey(b);
    a.r = await grantAdmin(a.p, a.r, bKey);
    await syncOnce(a);
    await syncOnce(b);
    b.r = await keep(b.p, b.r);
    await (await linkFor(b)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: true });
    a.r = await revokeAdmin(a.p, a.r, bKey);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: false });
    // Given the role again, their earlier setting counts again, as the administrators' guide says (R7-2-09).
    a.r = await grantAdmin(a.p, a.r, bKey);
    await everyone([a, b, c]);
    b.r = await keep(b.p, b.r);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: true });
    // Two administrators at once, one off and one on: the two heads disagree, so it is off until one decides again (R7-2-06).
    await (await linkFor(a)).link.setInternalReading('project-open', false);
    await (await linkFor(b)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: false });
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await projectOf(x)).toMatchObject({ internalReading: true });
  });

  it('shares an institutional-licence or unknown PDF on both confirmations, in a record its sharer signed, and keeps a publisher’s restriction out', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    expect(body(await share(b, 'b1', 'unknown')).outcome).toMatchObject({ share: 'needs-confirmation', explanation: expect.stringMatching(/authorized user/) });
    expect(body(await share(b, 'b2', 'publisher-restricted', { internalReading: true })).outcome).toMatchObject({ share: 'link-only' });
    // The paper's status as the group's record says (R7-1-05): nobody confirmed it, so the sharer is asked; under review, approval.
    expect(body(await share(b, 'b4', 'unknown', { internalReading: true, publicChecked: false })).outcome).toMatchObject({ share: 'needs-confirmation', explanation: expect.stringMatching(/published, accepted or a preprint/) });
    await write(b, 'work-2', 'work', { id: 'work-2', title: 'A draft', status: 'under-review' }, false);
    expect(body(await share(b, 'b5', 'unknown', { internalReading: true, workId: 'work-2', versionId: 'ver-9' })).outcome).toMatchObject({ share: 'blocked', explanation: expect.stringMatching(/approval/) });
    expect((await share(b, 'b3', 'unknown', { internalReading: true })).status).toBe(200);
    await everyone([a, b, c]);
    expect((await listed(c, 'c1'))[0]!.grants).toEqual([expect.objectContaining({ reading: 'internal' })]);
    expect((await filesOf(c, 'c2').send('GET', `${WS}/versions/ver-1/parts/0`)).bytes).toEqual(bytes);
    // The version's record has no ordinary grant, so rc.6 lists and serves nothing of it (its `grants.length > 0`); the
    // grant is a record of its own, with its basis, written by B's computer and naming B.
    expect((await bodies(c, 'file-ver-1')).map((o) => o.body!.grants)).toEqual([[]]);
    const grantId = (await listed(c, 'c3'))[0]!.grants[0]!.id;
    expect(await bodies(c, grantId)).toEqual([{ kind: 'reading-grant', project: null, at: expect.any(String), body: expect.objectContaining({ basis: 'unknown', projectId: 'project-open', versionId: 'ver-1', by: await personKey(b) }) }]);
    const v = await view(c.p, c.r);
    const writer = [...v.packs].find((p) => (p as { ops: { record: string }[] }).ops.some((o) => o.record === grantId)) as { device: string };
    expect(writer.device).toBe(b.r.device);
  });

  it('an older computer that edits the version’s record leaves the grant for internal reading as it was (R7-1-01)', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    await share(b, 'b1', 'institutional-licence', { internalReading: true });
    await everyone([a, b, c]);
    // As rc.6 writes it when it adds or withdraws an ordinary grant: the body it parsed, whole, replacing the record.
    const [was] = await bodies(c, 'file-ver-1');
    await write(c, 'file-ver-1', 'file-version', { ...was!.body!, grants: [] });
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect((await listed(x, `l${x.r.device.slice(0, 4)}`))[0]!.grants).toEqual([expect.objectContaining({ reading: 'internal' })]);
  });

  it('counts a grant for internal reading only as its sharer wrote it: not one naming someone else, not one edited by another, not on a basis it does not carry (R7-1-03)', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    await share(b, 'b1', 'unknown', { internalReading: true });
    await everyone([a, b, c]);
    const [g] = (await listed(c, 'c1'))[0]!.grants;
    const [was] = await bodies(c, g!.id);
    // C edits B's grant: it no longer proves B confirmed, and is not counted.
    await write(c, g!.id, 'reading-grant', { ...was!.body!, basis: 'institutional-licence' });
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await listed(x, `e${x.r.device.slice(0, 4)}`)).toEqual([]);
    // C writes a grant naming B, or naming C on a publisher's restriction: neither is counted.
    await write(c, 'grant-forged-by-c', 'reading-grant', { ...was!.body!, at: new Date().toISOString() }, false);
    await write(c, 'grant-c-publisher', 'reading-grant', { ...was!.body!, by: await personKey(c), basis: 'publisher-restricted' }, false);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await listed(x, `f${x.r.device.slice(0, 4)}`)).toEqual([]);
    // Withdrawn by its sharer: deleted, and gone on every computer.
    await write(c, 'grant-c-own', 'reading-grant', { ...was!.body!, by: await personKey(c) }, false);
    await everyone([a, b, c]);
    const [own] = (await listed(a, 'a1'))[0]!.grants;
    expect(own!.id).toBe('grant-c-own');
    expect((await filesOf(c, 'c9').send('POST', `${WS}/grants/grant-c-own/withdraw`)).status).toBe(204);
    await everyone([a, b, c]);
    for (const x of [a, b, c]) expect(await listed(x, `g${x.r.device.slice(0, 4)}`)).toEqual([]);
  });

  it('suspends internal-reading grants on every computer while the option is off, keeps their records, and they hold again', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    await share(b, 'b1', 'institutional-licence', { internalReading: true });
    await share(b, 'b2', 'own-work', { versionId: 'ver-2' });
    await everyone([a, b, c]);
    await (await linkFor(a)).link.setInternalReading('project-open', false);
    await everyone([a, b, c]);
    const ids = async (x: Computer) => (await listed(x, `l${x.r.device.slice(0, 4)}`)).map((v) => v.id);
    expect(await ids(c)).toEqual(['ver-2']);
    expect((await filesOf(c, 'c3').send('GET', `${WS}/versions/ver-1/parts/0`)).status).toBe(404);
    // Sharing it again while off is refused; the grant's record stays, and holds again once the option is on.
    expect(body(await share(b, 'b3', 'institutional-licence', { internalReading: true })).outcome).toMatchObject({ share: 'link-only' });
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    expect((await ids(c)).sort()).toEqual(['ver-1', 'ver-2']);
    expect((await filesOf(c, 'c4').send('GET', `${WS}/versions/ver-1/parts/0`)).bytes).toEqual(bytes);
  });

  it('a resumed sending is decided on the request that resumed it; a share of a grant that holds is answered with its reading (R7-2-02)', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    const files = filesOf(b, 'b-resume');
    // Begun on the sharer's own rights, nothing sent yet; resumed for internal reading on both confirmations.
    const first = body(await files.send('POST', `${WS}/files`, asked('own-work')));
    expect(first.status).toBe('upload');
    expect(body(await files.send('POST', `${WS}/files`, asked('institutional-licence', { internalReading: true })))).toMatchObject({ status: 'upload', uploadId: first.uploadId });
    expect(body(await files.send('PUT', `${WS}/uploads/${String(first.uploadId)}/parts/0`, { bytes }))).toMatchObject({ status: 'published', reading: 'internal' });
    await everyone([a, b, c]);
    expect((await listed(c, 'c1'))[0]!.grants).toEqual([expect.objectContaining({ projectId: 'project-open', reading: 'internal' })]);
    // Shared again on the sharer's own rights: the grant that holds is answered as it is.
    expect(body(await share(b, 'b2', 'own-work'))).toMatchObject({ status: 'published', reading: 'internal' });
    await everyone([a, b, c]);
    expect((await listed(c, 'c2'))[0]!.grants).toEqual([expect.objectContaining({ reading: 'internal' })]);
  });

  it('a sending begun for internal reading and resumed on the sharer’s own rights is an ordinary grant (R7-2-02)', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    const files = filesOf(b, 'b-resume');
    const first = body(await files.send('POST', `${WS}/files`, asked('institutional-licence', { internalReading: true })));
    expect(body(await files.send('POST', `${WS}/files`, asked('own-work')))).toMatchObject({ status: 'upload', uploadId: first.uploadId });
    expect(body(await files.send('PUT', `${WS}/uploads/${String(first.uploadId)}/parts/0`, { bytes }))).toMatchObject({ status: 'published', reading: 'normal' });
    await everyone([a, b, c]);
    const [v] = await listed(c, 'c1');
    expect(v!.grants).toHaveLength(1);
    expect(v!.grants[0]!.reading).toBeUndefined();
  });

  it('a restricted project’s option and grants count in its own scope only; in the group’s scope, naming it, they count for nothing (R7-2-06)', async () => {
    const { a, b, c } = await group();
    const made = await restrictProject(a.p, a.r, 'Quiet');
    a.r = made.record;
    const quiet = made.scope;
    await everyone([a, b, c]);
    const opsOf = async (x: Computer) => {
      const v = await view(x.p, x.r);
      const ops = new Map<string, { op: Op; pack: Pack }>();
      for (const raw of v.packs) if (isPack(raw) && v.state!.validPacks.has(raw.id)) raw.ops.forEach((op, i) => ops.set(`${raw.id}:${i}`, { op, pack: raw }));
      return { v, ops };
    };
    const on = async (x: Computer) => { const { v, ops } = await opsOf(x); return internalReadingProjects(v, ops).has(quiet); };
    // The owner's rule written in the group's scope, naming the restricted project: not its rule.
    await write(a, `reading-${quiet}`, 'reading-rule', { projectId: quiet, on: true }, false);
    await everyone([a, b, c]);
    expect(await on(a)).toBe(false);
    // In its own scope: on.
    await (await linkFor(a)).link.setInternalReading(quiet, true);
    await everyone([a, b, c]);
    expect(await on(a)).toBe(true);
    // A grant naming it counts only in its own scope.
    const grant = async (id: string, scope?: string) => {
      const b0 = { workId: 'work-1', versionId: 'ver-1', projectId: quiet, basis: 'unknown', licence: '', by: await personKey(a), at: new Date().toISOString() };
      a.r = (await writePack(a.p, a.r, [{ record: id, body: { kind: 'reading-grant', project: scope ?? null, body: b0, at: b0.at } }], scope)).record;
    };
    await grant('grant-in-group');
    await grant('grant-in-quiet', quiet);
    const { v, ops } = await opsOf(a);
    expect(readingGrants(v, ops, new Set(['group', quiet])).map((g) => [g.id, g.scope])).toEqual([['grant-in-quiet', quiet]]);
  });

  it('decides the whole rule again at the last part: a paper marked under review meanwhile is not shared (R7-2-09)', async () => {
    const { a, b, c } = await group();
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    await everyone([a, b, c]);
    const files = filesOf(b, 'b-last');
    const begun = body(await files.send('POST', `${WS}/files`, asked('unknown', { internalReading: true })));
    expect(begun.status).toBe('upload');
    // Meanwhile the group's record of the paper says it is under review: the institution's approval would be needed.
    await write(a, 'work-1', 'work', { id: 'work-1', title: 'A paper', status: 'under-review' }, false);
    await everyone([a, b, c]);
    const last = await files.send('PUT', `${WS}/uploads/${String(begun.uploadId)}/parts/0`, { bytes });
    expect(last.status).toBe(403);
    expect(body(last)).toMatchObject({ code: 'not-shared', message: expect.stringMatching(/^It was not shared: .*approval/) });
    await everyone([a, b, c]);
    expect(await listed(c, 'c1')).toEqual([]);
  });
});
