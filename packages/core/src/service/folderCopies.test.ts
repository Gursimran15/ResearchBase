import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FolderPlace, tryFolder } from './folderPlace';
import { LocalCore } from './localCore';
import { syntheticPdf } from '../testing';

// Encrypted copies of backups in a folder the person chose, and the reminder (D-104). The folders are real ones.
let dirs: string[];
let cores: LocalCore[];
const closed = new WeakSet<LocalCore>();
const close = (c: LocalCore) => { closed.add(c); c.close(); };
beforeEach(() => { [dirs, cores] = [[], []]; });
afterEach(() => { for (const c of cores) if (!closed.has(c)) c.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const folder = () => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-folder-'))); dirs.push(d); return d; };
const DAY = 86_400_000;
let clock = Date.parse('2026-12-19T10:00:00Z');

async function open(chosen: { path: string | null }, dataDir = folder(), secrets = new Map<string, string>()) {
  const log: unknown[] = [];
  const core = await LocalCore.open({
    dataDir, log: (e) => log.push(e), now: () => new Date((clock += 1000)).toISOString(),
    host: {
      openBrowser: async () => false, chooseFolder: async () => chosen.path,
      secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
    },
  });
  cores.push(core);
  const f = () => core.getSnapshot().settings.backupFolder;
  const idle = () => vi.waitFor(() => expect(f().busy).toBeNull(), WAIT);
  const ready = async () => { await core.chooseBackupFolder(); const key = await core.backupKey(); await core.backupKeyKept(); return key; };
  const said = () => core.getSnapshot().notices.map((n) => n.text).join(' ');
  return { core, dataDir, secrets, log, f, idle, ready, said };
}
const project = (core: LocalCore, name: string) => core.createProject({ workspaceId: core.getSnapshot().workspaces[0]!.id, name, description: '', visibility: 'private' });

/** Copies are written in the background; under the load of a whole test run they took longer than a second. */
const WAIT = { timeout: 10_000 };

describe('encrypted copies of backups in a folder', () => {
  it('needs the folder first and then the key file; then each backup is copied, encrypted, and comes back on another computer', async () => {
    const to = { path: null as string | null };
    const a = await open(to);
    expect(a.core.getSnapshot().capabilities!.backupFolder).toBe(true);
    expect(await a.core.chooseBackupFolder()).toBe(false);
    await expect(a.core.copyToBackupFolder()).rejects.toThrow('Choose a folder first');
    to.path = folder();
    expect(await a.core.chooseBackupFolder()).toBe(true);
    expect(a.f()).toMatchObject({ path: to.path, sameDisk: true, auto: true, keyKept: false, lastCopy: null });
    expect(fs.readdirSync(to.path)).toEqual([]);
    await expect(a.core.copyToBackupFolder()).rejects.toThrow('Save the backup key first');
    await a.core.runBackup();
    expect(fs.readdirSync(to.path)).toEqual([]);

    const key = await a.core.backupKey();
    await a.core.backupKeyKept();
    await project(a.core, 'Very private project');
    await a.core.runBackup();
    await vi.waitFor(() => expect(a.f().lastCopy).not.toBeNull(), WAIT);
    const [name] = fs.readdirSync(to.path);
    expect(name).toMatch(/^researchbase-[0-9a-f]{8}-2026-12-19T[\d-]+Z\.rbb$/);
    const bytes = fs.readFileSync(path.join(to.path, name!));
    expect([bytes.includes('Very private project'), bytes.includes('SQLite format')]).toEqual([false, false]);
    expect(fs.readdirSync(path.join(a.dataDir, 'folder-copy'))).toEqual([]);
    await vi.waitFor(() => expect(a.said()).toContain('An encrypted copy of your library is in your backup folder.'), WAIT);
    expect(a.log).toEqual([]);

    const b = await open(to);
    await b.core.chooseBackupFolder();
    const [copy] = await b.core.backupFolderCopies();
    expect(copy).toMatchObject({ otherLibrary: true, here: false, bytes: bytes.byteLength });
    await expect(b.core.fetchFromBackupFolder(copy!.id)).rejects.toThrow('Choose its key file first');
    await b.core.useBackupKey(key);
    await b.core.restoreBackup(await b.core.fetchFromBackupFolder(copy!.id));
    close(b.core);
    const back = await open(to, b.dataDir, b.secrets);
    expect(back.core.getSnapshot().projects.map((p) => p.name)).toContain('Very private project');
    // The settings in a backup were written before it was finished; the library still knows of it.
    expect(back.core.getSnapshot().settings.backup.lastBackup).toBe((await back.core.listBackups())[0]!.createdAt);
  });

  it('a disk that is away is said, the backup stays, and nothing is made where the folder was', async () => {
    const to = { path: path.join(folder(), 'usb') };
    fs.mkdirSync(to.path);
    const { core, ready, f, said, idle } = await open(to);
    await ready();
    fs.rmdirSync(to.path);
    await core.runBackup();
    await vi.waitFor(() => expect(said()).toMatch(/on this computer, but not in your backup folder\. Your backup folder is not there now/), WAIT);
    expect([fs.existsSync(to.path), (await core.listBackups()).length]).toEqual([false, 1]);
    expect(f()).toMatchObject({ path: to.path, auto: true, lastCopy: null });
    await idle();
    await expect(core.backupFolderCopies()).rejects.toThrow('not there now');
    fs.mkdirSync(to.path);
    await core.copyToBackupFolder();
    expect(f().lastError).toBeNull();
    expect(fs.readdirSync(to.path)).toHaveLength(1);
  });

  it('keeps the newest of this library and touches nothing else there, whatever identifier is named', async () => {
    const to = { path: folder() };
    const other = 'researchbase-00000000-2020-01-01T00-00-00-000Z.rbb';
    const [stale, recent] = [`${other}.part`, 'researchbase-11111111-2020-01-01T00-00-00-000Z.rbb.part'];
    for (const n of ['holiday.jpg', other, stale, recent, 'thesis.rbb.part']) fs.writeFileSync(path.join(to.path, n), n);
    fs.utimesSync(path.join(to.path, stale), new Date(Date.now() - 3 * DAY), new Date(Date.now() - 3 * DAY));
    fs.mkdirSync(path.join(to.path, 'researchbase-22222222-2020-01-01T00-00-00-000Z.rbb'));
    const { core, ready } = await open(to);
    await ready();
    await core.setBackupFolder({ keep: 2 });
    for (let i = 0; i < 4; i++) await core.copyToBackupFolder();
    const names = fs.readdirSync(to.path);
    expect(names).toEqual(expect.arrayContaining(['holiday.jpg', other, recent, 'thesis.rbb.part']));
    expect(names).not.toContain(stale);
    const own = (await core.backupFolderCopies()).filter((c) => !c.otherLibrary);
    expect(own.map((c) => c.id.slice('researchbase-12345678-'.length, -4))).toEqual((await core.listBackups()).slice(0, 2).map((b) => b.name.slice('backup-'.length)));
    for (const id of ['holiday.jpg', '..\\x', '../x', path.join(to.path, 'holiday.jpg')]) {
      await expect(core.removeFromBackupFolder(id)).rejects.toThrow('not there any more');
      await expect(core.fetchFromBackupFolder(id)).rejects.toThrow('not there any more');
    }
    await core.removeFromBackupFolder(own[0]!.id);
    expect(await core.backupFolderCopies()).toHaveLength(2);
    await core.forgetBackupFolder();
    expect(core.getSnapshot().settings.backupFolder.path).toBe('');
    expect(fs.existsSync(path.join(to.path, own[1]!.id))).toBe(true);
  });

  it('refuses the library’s own folder and one that is not there', async () => {
    const a = await open({ path: null });
    const of = async (p: string) => { const r = await tryFolder(p, a.dataDir); return 'problem' in r ? r.problem : r.path; };
    for (const p of [a.dataDir, path.join(a.dataDir, 'backups')]) {
      fs.mkdirSync(p, { recursive: true });
      expect(await of(p)).toMatch('belongs to the library itself');
    }
    const beside = `${a.dataDir}-copies`;
    fs.mkdirSync(beside);
    dirs.push(beside);
    expect(await of(beside)).toBe(beside);
    expect(await of(path.join(beside, 'gone'))).toMatch('not there now');
    expect(fs.readdirSync(beside)).toEqual([]);
  });

  it('a copy that is stopped or fails on the way leaves no file that looks whole', async () => {
    const [dir, from] = [folder(), path.join(folder(), 'x')];
    fs.writeFileSync(from, Buffer.alloc(3 * 2 ** 20, 7));
    const place = new FolderPlace(() => dir);
    const c = new AbortController();
    await expect(place.put('a.rbb', from, { signal: c.signal, sent: () => c.abort() })).rejects.toThrow('Stopped.');
    expect(fs.readdirSync(dir)).toEqual([]);
    const full = Object.assign(new Error('ENOSPC: D:\\private\\path'), { code: 'ENOSPC' });
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(full);
    await expect(place.put('a.rbb', from, { signal: new AbortController().signal, sent: () => undefined })).rejects.toThrow(/^There is not enough room in your backup folder\. Free some space there, or choose another folder\.$/);
    rename.mockRestore();
    expect(fs.readdirSync(dir)).toEqual([]);
    await place.put('a.rbb', from, { signal: new AbortController().signal, sent: () => undefined });
    await expect(place.put('a.rbb', from, { signal: new AbortController().signal, sent: () => undefined })).rejects.toThrow('already');
    expect(fs.readFileSync(path.join(dir, 'a.rbb')).equals(fs.readFileSync(from))).toBe(true);
  });

  it('settings of another computer do not copy without its key', async () => {
    const to = { path: folder() };
    const a = await open(to);
    await a.ready();
    expect(a.f().keyKept).toBe(true);
    close(a.core);
    const b = await open(to, a.dataDir);
    await vi.waitFor(() => expect(b.f()).toMatchObject({ path: to.path, keyKept: false }), WAIT);
    await b.core.runBackup();
    expect(fs.readdirSync(to.path)).toEqual([]);
  });
});

describe('the reminder of a backup', () => {
  const reminder = (core: LocalCore) => core.getSnapshot().notices.filter((n) => n.go === 'backup').map((n) => n.text);

  it('comes when papers were kept without a recent backup, and not before, or where it is not wanted', async () => {
    const to = { path: folder() };
    let x = await open(to);
    const again = async (days: number) => { clock += days * DAY; close(x.core); x = await open(to, x.dataDir, x.secrets); return reminder(x.core); };
    expect(await again(30)).toEqual([]);
    await x.core.importPdf(syntheticPdf([['A paper']], { title: 'A paper' }), 'a.pdf');
    expect(await again(3)).toEqual([]);
    expect(await again(12)).toEqual([expect.stringContaining('never backed up')]);
    await x.core.runBackup();
    expect(await again(13)).toEqual([]);
    expect(await again(5)).toEqual(['Your last backup is 18 days old.']);
    await x.core.updateSettings({ backupReminder: null });
    expect(await again(100)).toEqual([]);
    await x.core.updateSettings({ backupReminder: 7 });
    await x.ready();
    expect(await again(1)).toEqual(['There is no copy in your backup folder yet.']);
    await x.core.copyToBackupFolder();
    expect(await again(6)).toEqual([]);
    expect(await again(2)).toEqual(['The last copy in your backup folder is 8 days old.']);
  });
});

it('a copy that was changed or cut short is refused when it is brought here, and the library stays as it is (M51-11, M51-13)', async () => {
  const to = { path: folder() };
  const a = await open(to);
  await a.ready();
  await project(a.core, 'Kept');
  await a.core.runBackup();
  await a.idle();
  await vi.waitFor(() => expect(a.f().lastCopy).not.toBeNull(), WAIT);
  const file = path.join(to.path, fs.readdirSync(to.path)[0]!);
  const whole = fs.readFileSync(file);
  const changed = Buffer.from(whole);
  changed[Math.floor(whole.length / 2)]! ^= 1;
  fs.rmSync(path.join(a.dataDir, 'backups'), { recursive: true, force: true });
  for (const bytes of [changed, whole.subarray(0, whole.length - 40), whole.subarray(0, Math.floor(whole.length / 2))]) {
    fs.writeFileSync(file, bytes);
    const [copy] = await a.core.backupFolderCopies();
    await expect(a.core.fetchFromBackupFolder(copy!.id)).rejects.toThrow();
    expect(fs.existsSync(path.join(a.dataDir, 'backups')) ? fs.readdirSync(path.join(a.dataDir, 'backups')) : []).toEqual([]);
  }
  expect(a.core.getSnapshot().projects.map((p) => p.name)).toContain('Kept');
});

it('a disk that gives back other bytes than it was given keeps no copy (M51-13)', async () => {
  const [dir, from] = [folder(), path.join(folder(), 'a')];
  fs.writeFileSync(from, Buffer.alloc(3_000_000, 7));
  const rename = vi.spyOn(fs.promises, 'rename');
  const real = fs.createReadStream.bind(fs);
  const bad = vi.spyOn(fs, 'createReadStream').mockImplementation(((p: string, o: never) => (p.endsWith('.part') ? real(path.join(dir, 'other'), o) : real(p, o))) as never);
  fs.writeFileSync(path.join(dir, 'other'), Buffer.alloc(3_000_000, 8));
  const name = 'researchbase-0123abcd-2026-12-19T10-00-00-000Z.rbb';
  await expect(new FolderPlace(() => dir).put(name, from, { signal: new AbortController().signal, sent: () => undefined })).rejects.toThrow('not whole');
  expect([fs.readdirSync(dir), rename.mock.calls]).toEqual([['other'], []]);
  bad.mockRestore();
  await new FolderPlace(() => dir).put(name, from, { signal: new AbortController().signal, sent: () => undefined });
  expect(fs.readdirSync(dir).sort()).toEqual(['other', name].sort());
  vi.restoreAllMocks();
});
