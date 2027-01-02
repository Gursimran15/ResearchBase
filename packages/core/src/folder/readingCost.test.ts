import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FolderFiles } from './files';
import { view, writePack } from './group';
import { internalReadingProjects } from './projectRules';
import { joinedGroup, linkFor, syncOnce, tempDirs, type Computer } from './testing/groupKit';

// What a listing costs in a folder group with many files for internal reading (R7-2-05): the projects with the option
// and the map of every operation are read once per request, not once per version listed.
vi.mock('./projectRules', async (actual) => {
  const m = await actual<typeof import('./projectRules')>();
  return { ...m, internalReadingProjects: vi.fn(m.internalReadingProjects) };
});

let t: ReturnType<typeof tempDirs>;
afterEach(() => t?.cleanup());
const WS = '/v1/workspaces/ws-folder';
const filesOf = (x: Computer, name: string) => new FolderFiles({
  workspaceId: 'ws-folder', device: x.r.device, view: () => view(x.p, x.r), keys: async () => (await import('./group')).heldKeys(x.p, x.r),
  write: async (ops, scope) => { const w = await writePack(x.p, x.r, ops, scope); x.r = w.record; return w.id; },
  cache: x.p.cache, folder: x.p.folder, uploads: path.join(t.path('uploads'), name),
});

describe('a folder listing with many files for internal reading (R7-2-05)', () => {
  it('reads the option once per request, whatever the number of versions', async () => {
    t = tempDirs();
    const { owner: a, others: [b] } = await joinedGroup(t, ['member']);
    a.r = (await writePack(a.p, a.r, [{ record: 'project-open', body: { kind: 'project', project: null, body: { name: 'Open' }, at: new Date().toISOString() } }])).record;
    await (await linkFor(a)).link.setInternalReading('project-open', true);
    for (const x of [a, b!, a, b!]) await syncOnce(x);
    const files = filesOf(b!, 'b');
    const N = 12;
    for (let i = 0; i < N; i++) {
      const bytes = new TextEncoder().encode(`%PDF-1.4 synthetic file ${i} read inside one project`);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const begun = await files.send('POST', `${WS}/files`, { json: {
        workId: 'work-1', versionId: `ver-${i}`, projectId: 'project-open', sha256: sha, size: bytes.length, kind: 'pdf', label: '', fileName: `f${i}.pdf`,
        rights: { basis: 'unknown', licence: '', unpublished: false, institutionApproved: false }, confirmed: true, internalReading: true, publicChecked: true,
      } });
      expect((begun.json as { status: string }).status).toBe('upload');
      const done = await files.send('PUT', `${WS}/uploads/${String((begun.json as { uploadId: string }).uploadId)}/parts/0`, { bytes });
      expect(done.json).toMatchObject({ status: 'published', reading: 'internal' });
    }
    const counted = vi.mocked(internalReadingProjects);
    counted.mockClear();
    const listed = (await files.send('GET', `${WS}/works/work-1/versions`)).json as { versions: { grants: { reading?: string }[] }[]; usage: unknown };
    expect(listed.versions).toHaveLength(N);
    expect(listed.versions.every((v) => v.grants[0]?.reading === 'internal')).toBe(true);
    expect(counted).toHaveBeenCalledTimes(1);
  });
});
