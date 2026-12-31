import fs from 'node:fs';
import { vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { FolderError, TEMP_PREFIX, failureOf, inside, nodeFolderFs, removeStaleTemps } from './folderFs';

const dirs: string[] = [];
const folder = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const bytes = (s: string) => new TextEncoder().encode(s);
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof FolderError ? e.failure : `not a FolderError: ${String(e)}`;
  }
  return 'no failure';
};

describe('the shared folder through Node (ADR 0062 §9)', () => {
  it('writes under a temporary name, then renames: the file holds the bytes and no temporary file is left', async () => {
    const root = folder();
    const f = nodeFolderFs(root);
    expect(await f.write('charter/abc.rbc', bytes('one'))).toBe('written');
    expect(new TextDecoder().decode(await f.read('charter/abc.rbc'))).toBe('one');
    expect(fs.readdirSync(path.join(root, 'charter'))).toEqual(['abc.rbc']);
  });

  it('a file of that name with the same bytes is present; with other bytes it is replaced only when asked', async () => {
    const f = nodeFolderFs(folder());
    await f.write('keys/k.rbk', bytes('a'));
    expect(await f.write('keys/k.rbk', bytes('a'))).toBe('present');
    expect(await failure(f.write('keys/k.rbk', bytes('b')))).toBe('other');
    expect(new TextDecoder().decode(await f.read('keys/k.rbk'))).toBe('a');
    expect(await f.write('keys/k.rbk', bytes('b'), { replace: true })).toBe('written');
    expect(new TextDecoder().decode(await f.read('keys/k.rbk'))).toBe('b');
  });

  it('a file there of another size is written over, or refused, without being read (R6-4d-01)', async () => {
    const root = folder();
    const f = nodeFolderFs(root);
    await f.write('ops/ab/k.rbo', bytes('a much longer file than the group would write'));
    const reads = vi.spyOn(fs.promises, 'readFile');
    try {
      expect(await failure(f.write('ops/ab/k.rbo', bytes('short')))).toBe('other');
      expect(await f.write('ops/ab/k.rbo', bytes('short'), { replace: true })).toBe('written');
      expect(reads.mock.calls.filter(([p]) => String(p).endsWith('k.rbo'))).toEqual([]);
      // Of the same size, it is read and compared, as before.
      expect(await f.write('ops/ab/k.rbo', bytes('short'))).toBe('present');
      expect(await failure(f.write('ops/ab/k.rbo', bytes('shore')))).toBe('other');
      expect(reads.mock.calls.filter(([p]) => String(p).endsWith('k.rbo'))).toHaveLength(2);
    } finally {
      reads.mockRestore();
    }
    expect(new TextDecoder().decode(await f.read('ops/ab/k.rbo'))).toBe('short');
  });

  it('a file gone between the look at its size and the read is written, not refused as there (R6-4e-03)', async () => {
    const root = folder();
    const f = nodeFolderFs(root);
    await f.write('ops/ab/k.rbo', bytes('first'));
    // Another computer, or the provider, takes the file away just after its size was seen.
    const reads = vi.spyOn(fs.promises, 'readFile').mockImplementationOnce(async (p) => {
      fs.rmSync(String(p));
      throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    });
    try {
      expect(await f.write('ops/ab/k.rbo', bytes('other'))).toBe('written');
    } finally {
      reads.mockRestore();
    }
    expect(new TextDecoder().decode(await f.read('ops/ab/k.rbo'))).toBe('other');
  });

  it('lists names stat-ed, a missing folder as empty; reads a missing file as missing; removing one is no error', async () => {
    const root = folder();
    const f = nodeFolderFs(root);
    expect(await f.list('ops/aa')).toEqual([]);
    await f.write('ops/aa/x.rbpack', bytes('12345'));
    fs.mkdirSync(path.join(root, 'ops', 'aa', 'sub'));
    const listed = await f.list('ops/aa');
    expect(listed.map((e) => [e.name, e.kind, e.size])).toEqual([['sub', 'folder', listed[0]!.size], ['x.rbpack', 'file', 5]]);
    expect(await failure(f.read('ops/aa/none.rbpack'))).toBe('missing');
    await f.remove('ops/aa/none.rbpack');
    await f.remove('ops/aa/x.rbpack');
    expect(await failure(f.read('ops/aa/x.rbpack'))).toBe('missing');
  });

  it('never leaves the root: `..`, absolute paths, backslashes and empty parts are refused', () => {
    for (const bad of ['../x', 'a/../../x', '/etc/x', 'C:/x', 'a\\b', 'a//b', './a']) {
      expect(() => inside('/root', bad), bad).toThrow(FolderError);
    }
    expect(inside('/root', 'a/b')).toBe(path.join('/root', 'a', 'b'));
  });

  it('classifies errors as a replica must treat them: a placeholder or a lock is never taken for a missing file', () => {
    const of = (code: string) => failureOf(Object.assign(new Error(code), { code }));
    expect(of('ENOENT')).toBe('missing');
    expect(of('ENOSPC')).toBe('full');
    expect(of('EBUSY')).toBe('locked');
    expect(of('EPERM')).toBe('locked');
    expect(of('UNKNOWN')).toBe('placeholder');
    expect(of('EIO')).toBe('placeholder');
    expect(of('EINVAL')).toBe('other');
    expect(failureOf('no code')).toBe('other');
  });

  it('removes its own temporary files over a day old, and nothing else', async () => {
    const root = folder();
    const f = nodeFolderFs(root);
    await f.write('charter/keep.rbc', bytes('k'));
    const old = path.join(root, 'charter', `${TEMP_PREFIX}old.tmp`);
    const fresh = path.join(root, 'charter', `${TEMP_PREFIX}fresh.tmp`);
    const other = path.join(root, 'charter', 'old-but-not-ours.tmp');
    for (const p of [old, fresh, other]) fs.writeFileSync(p, 'x');
    const dayAgo = new Date(Date.now() - 25 * 3600_000);
    fs.utimesSync(old, dayAgo, dayAgo);
    fs.utimesSync(other, dayAgo, dayAgo);
    expect(await removeStaleTemps(f, ['charter'], Date.now())).toEqual([`charter/${TEMP_PREFIX}old.tmp`]);
    expect(fs.readdirSync(path.join(root, 'charter')).sort()).toEqual([`${TEMP_PREFIX}fresh.tmp`, 'keep.rbc', 'old-but-not-ours.tmp'].sort());
  });
});
