import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { SyncReply } from '../net/syncRoute';
import { FolderFiles, FILE_KIND } from './files';
import { heldKeys, view, writePack } from './group';
import { FOLDER_FILE_POLICY } from './link';
import { joinedGroup, linkFor, syncOnce, tempDirs, type Computer } from './testing/groupKit';

// A folder group's projects and the rights rule for files (ADR 0062 §8.3): no administrator's rule travels through a
// folder, so its projects allow files to any audience, and the person's own basis and confirmation decide, as on a
// server. Found by the window test of M4: the window read the missing rule as "not allowed" and offered no share,
// while the folder itself shared whatever it was sent.

let t: ReturnType<typeof tempDirs>;
afterEach(() => t?.cleanup());
const WS = '/v1/workspaces/ws-folder';

const filesOf = (x: Computer) => new FolderFiles({
  workspaceId: 'ws-folder', device: x.r.device, view: () => view(x.p, x.r), keys: () => heldKeys(x.p, x.r),
  write: async (ops, scope) => { const w = await writePack(x.p, x.r, ops, scope); x.r = w.record; return w.id; },
  cache: x.p.cache, folder: x.p.folder, uploads: path.join(t.path('uploads'), 'u'),
});

const bytes = new TextEncoder().encode('%PDF-1.4 a synthetic file for the rights rule');
const sha = createHash('sha256').update(bytes).digest('hex');
type Rights = { basis: string; licence: string; unpublished: boolean; institutionApproved: boolean };
const own: Rights = { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false };
const asked = (rights: Rights, confirmed: boolean, versionId = 'ver-1') => ({
  json: { workId: 'work-1', versionId, projectId: 'project-open', sha256: sha, size: bytes.length, kind: 'pdf', label: '', fileName: 'paper.pdf', rights, confirmed },
});

async function group() {
  t = tempDirs();
  const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
  // An open project of the group, as the workspace writes it.
  a.r = (await writePack(a.p, a.r, [{ record: 'project-open', body: { kind: 'project', project: null, body: { name: 'Open', visibility: 'group' }, at: new Date().toISOString() } }])).record;
  for (const x of [a, b!, a]) await syncOnce(x);
  return { a, b: b! };
}

const fileRecords = async (x: Computer) => [...(await view(x.p, x.r)).state!.records.keys()].filter((k) => k.includes('/file-'));
const body = (r: { json: unknown }) => r.json as Record<string, unknown>;

describe('the rights rule for files through a shared folder (M4, ADR 0062 §8.3)', () => {
  it('a folder group\u2019s projects tell the window that files may be shared, the person deciding', async () => {
    const { b } = await group();
    const lb = await linkFor(b);
    const r: SyncReply = await lb.link.send('GET', `${WS}/projects`);
    expect(r.kind).toBe('answer');
    const projects = (r as { json: { projects: { id: string; filePolicy?: string }[] } }).json.projects;
    expect(projects.find((p) => p.id === 'project-open')).toMatchObject({ filePolicy: FOLDER_FILE_POLICY });
    expect(FOLDER_FILE_POLICY).toBe('any-audience');
  });

  it('a file whose key this computer does not hold yet is told so, not as a file shared wrong (R6-4-18)', async () => {
    const { a } = await group();
    const files = filesOf(a);
    const begun = await files.send('POST', `${WS}/files`, asked(own, true));
    await files.send('PUT', `${WS}/uploads/${String(body(begun).uploadId)}/parts/0`, { bytes });
    expect((await files.send('GET', `${WS}/versions/ver-1/parts/0`)).status).toBe(200);
    // The same computer, its keys without the file's epoch, as before the group's next keys reach it.
    const keyless = new FolderFiles({
      workspaceId: 'ws-folder', device: a.r.device, view: () => view(a.p, a.r), keys: async () => ({ ...(await heldKeys(a.p, a.r)), epochs: new Map() }),
      write: async () => { throw new Error('nothing is written here'); }, cache: a.p.cache, folder: a.p.folder, uploads: path.join(t.path('uploads'), 'k'),
    });
    const r = await keyless.send('GET', `${WS}/versions/ver-1/parts/0`);
    expect(r.status).toBe(404);
    expect(body(r)).toMatchObject({ code: 'not-found', message: expect.stringMatching(/does not hold the key of this file yet.*Wait, then open it again/) });
    expect(JSON.stringify(body(r))).not.toMatch(/not the one that was shared/);
  });

  it('a file is written only with a basis that allows it and the person\u2019s confirmation; otherwise nothing reaches the folder', async () => {
    const { a } = await group();
    const files = filesOf(a);
    // The request reached the check: the project is the group's, and this computer writes.
    const unknown = await files.send('POST', `${WS}/files`, asked({ ...own, basis: 'unknown' }, true));
    expect([unknown.status, body(unknown).status, (body(unknown).outcome as { share: string }).share]).toEqual([200, 'not-shared', 'link-only']);
    const unconfirmed = await files.send('POST', `${WS}/files`, asked(own, false));
    expect((body(unconfirmed).outcome as { share: string }).share).toBe('needs-confirmation');
    const unpublished = await files.send('POST', `${WS}/files`, asked({ ...own, unpublished: true }, true));
    expect(body(unpublished).outcome).toMatchObject({ share: 'blocked', explanation: expect.stringMatching(/shared folder at your storage provider/) });
    const subscription = await files.send('POST', `${WS}/files`, asked({ ...own, basis: 'institutional-licence' }, true));
    expect((body(subscription).outcome as { share: string }).share).toBe('link-only');
    const odd = await files.send('POST', `${WS}/files`, asked({ ...own, basis: 'whatever' }, true));
    expect(odd.status).toBe(400);
    expect(await fileRecords(a)).toEqual([]);
    // Own work, confirmed: the upload begins, and the file is written once its part arrives.
    const begun = await files.send('POST', `${WS}/files`, asked(own, true));
    expect(body(begun).status).toBe('upload');
    const done = await files.send('PUT', `${WS}/uploads/${String(body(begun).uploadId)}/parts/0`, { bytes });
    expect(done.status).toBe(200);
    expect((await fileRecords(a)).length).toBe(1);
    const listed = await files.send('GET', `${WS}/works/work-1/versions`);
    expect((body(listed).versions as { id: string }[]).map((v) => v.id)).toEqual(['ver-1']);
    expect(FILE_KIND).toBe('file-version');
  });
});
