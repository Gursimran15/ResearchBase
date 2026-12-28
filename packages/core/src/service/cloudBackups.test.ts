import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PlaceError, type BackupPlace, type MakePlace, type PlaceTools } from './backupPlace';
import { SealedWriter } from '../store/sealedFile';
import { LocalCore } from './localCore';

// Encrypted copies of backups in a place outside (TC-MS-01, TC-MS-02), with a place in memory. Microsoft's own is in
// packages/adapters-microsoft.
class Place implements BackupPlace {
  files = new Map<string, { name: string; bytes: Buffer }>();
  kept = false;
  asked: string[] = [];
  fail: Partial<Record<keyof BackupPlace, Error>> = {};
  hold: Promise<void> | null = null;
  tools!: PlaceTools;
  private async on(what: keyof BackupPlace) { this.asked.push(what); if (this.fail[what]) throw this.fail[what]; }
  problem(r: { clientId: string }) { return r.clientId === 'bad' ? 'This is not an application identifier.' : null; }
  async signIn() { await this.on('signIn'); this.kept = true; return { account: 'ada@example.org' }; }
  async signOut() { await this.on('signOut'); this.kept = false; }
  async signedIn() { return this.kept; }
  meanwhile: (() => void) | null = null;
  async list() { await this.on('list'); this.meanwhile?.(); return [...this.files].map(([id, f]) => ({ id, name: f.name, size: f.bytes.byteLength })); }
  async put(name: string, file: string, o: { signal: AbortSignal; sent: (n: number) => void }) {
    await this.on('put');
    const bytes = fs.readFileSync(file);
    o.sent(bytes.byteLength / 2);
    await Promise.race([this.hold, new Promise<void>((ok) => { if (!this.hold) ok(); o.signal.addEventListener('abort', () => ok()); })]);
    if (o.signal.aborted) throw new PlaceError('cancelled', 'Stopped.');
    const id = `id${this.files.size + 1}-${name.length}-${this.asked.length}`;
    this.files.set(id, { name, bytes });
    return { id, name, size: bytes.byteLength };
  }
  async get(id: string, into: string) { await this.on('get'); fs.writeFileSync(into, this.files.get(id)!.bytes); }
  async remove(id: string) { await this.on('remove'); this.files.delete(id); }
}

let dirs: string[];
let cores: LocalCore[];
const closed = new WeakSet<LocalCore>();
const close = (c: LocalCore) => { closed.add(c); c.close(); };
beforeEach(() => { [dirs, cores] = [[], []]; });
afterEach(() => { for (const c of cores) if (!closed.has(c)) c.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });
const folder = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-cloud-')); dirs.push(d); return d; };
let clock = Date.parse('2026-12-19T10:00:00Z');
const open = async (place: Place, dataDir = folder(), secrets = new Map<string, string>(), microsoftApp?: { clientId: string; tenant: string }) => {
  const make: MakePlace = (t) => { place.tools = t; return place; };
  const log: unknown[] = [];
  const core = await LocalCore.open({
    dataDir, network: { fetch: async () => { throw new TypeError('no network'); } }, backupPlace: make, log: (e) => log.push(e), now: () => new Date((clock += 1000)).toISOString(),
    ...(microsoftApp ? { microsoftApp } : {}),
    host: { openBrowser: async () => false, secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } },
  });
  cores.push(core);
  const ms = () => core.getSnapshot().settings.microsoft;
  const ready = async () => { await core.setOneDrive({ clientId: 'app' }); await core.connectOneDrive(); const key = await core.backupKey(); await core.backupKeyKept(); return key; };
  return { core, dataDir, secrets, log, ms, ready };
};
const paper = async (core: LocalCore, title: string) => { await core.importPdf(new Uint8Array(Buffer.from(`%PDF-1.4\n% ${title}\n%%EOF`)), { fileName: `${title}.pdf` } as never).catch(() => undefined); };

describe('encrypted copies of backups in OneDrive (REQ-MS-01)', () => {
  it('without a place the application has no such feature and everything else is as before (TC-MS-01)', async () => {
    const core = await LocalCore.open({ dataDir: folder() });
    cores.push(core);
    expect(core.getSnapshot().capabilities!.microsoft).toBe(false);
    await expect(core.copyToOneDrive()).rejects.toThrow('cannot reach Microsoft');
    expect((await core.runBackup()).files).toBe(0);
  });

  it('nothing is asked, kept or sent before the person has set it up', async () => {
    const place = new Place();
    const { core, secrets, ms } = await open(place);
    expect([ms().connected, ms().clientId, place.asked, secrets.size]).toEqual([false, '', [], 0]);
    await expect(core.copyToOneDrive()).rejects.toThrow('Sign in');
    await expect(core.setOneDrive({ clientId: 'bad' })).rejects.toThrow('not an application identifier');
    await core.setOneDrive({ clientId: 'app' });
    await core.connectOneDrive();
    expect(ms()).toMatchObject({ connected: true, account: 'ada@example.org', busy: null });
    await expect(core.copyToOneDrive()).rejects.toThrow('Save the backup key');
    await expect(core.backupKeyKept()).rejects.toThrow('no backup key yet');
    expect(place.asked).not.toContain('put');
    await core.backupKey();
    // The key is there, but the person has not said that they have it.
    await expect(core.copyToOneDrive()).rejects.toThrow('Save the backup key');
    expect(place.asked).not.toContain('put');
    // After each backup only once the person chose that.
    await core.backupKeyKept();
    await core.runBackup();
    expect(place.asked).not.toContain('put');
  });

  it('a copy holds the backup, encrypted; on another computer it comes back with the key file and is restored', async () => {
    const place = new Place();
    const a = await open(place);
    const key = await a.ready();
    await paper(a.core, 'A title nobody else may read');
    a.core.createProject({ workspaceId: a.core.getSnapshot().workspaces[0]!.id, name: 'Very private project', description: '', visibility: 'private' });
    await a.core.copyToOneDrive();
    const [f] = [...place.files.values()];
    expect(f!.name).toMatch(/^researchbase-[0-9a-f]{8}-2026-12-19T[\d-]+Z\.rbb$/);
    expect(f!.bytes.includes('Very private project') || f!.bytes.includes('SQLite format')).toBe(false);
    expect(fs.readdirSync(path.join(a.dataDir, 'cloud'))).toEqual([]);
    expect(a.ms()).toMatchObject({ lastError: null, busy: null });
    expect(a.ms().lastCopy).not.toBeNull();
    expect(await a.core.oneDriveCopies()).toEqual([expect.objectContaining({ otherLibrary: false, here: true, bytes: f!.bytes.byteLength })]);
    await expect(a.core.fetchFromOneDrive([...place.files.keys()][0]!)).rejects.toThrow('already');

    const b = await open(place);
    await b.core.setOneDrive({ clientId: 'app' });
    await b.core.connectOneDrive();
    const [copy] = await b.core.oneDriveCopies();
    expect(copy).toMatchObject({ otherLibrary: true, here: false });
    await expect(b.core.fetchFromOneDrive(copy!.id)).rejects.toThrow('Choose its key file first');
    await expect(b.core.useBackupKey('nothing here')).rejects.toThrow('no backup key');
    await b.core.useBackupKey(key.replace(/\n/g, '\r\n'));
    const name = await b.core.fetchFromOneDrive(copy!.id);
    expect(await b.core.listBackups()).toEqual([expect.objectContaining({ name, problem: null, otherLibrary: true })]);
    await b.core.restoreBackup(name);
    close(b.core);
    const back = await open(place, b.dataDir, b.secrets);
    expect(back.core.getSnapshot().projects.map((p) => p.name)).toContain('Very private project');
  });

  it('a copy that is changed, cut short or of another kind is refused and leaves nothing', async () => {
    const place = new Place();
    const a = await open(place);
    const key = await a.ready();
    await a.core.copyToOneDrive();
    const [id, f] = [...place.files][0]!;
    const b = await open(place);
    await b.core.setOneDrive({ clientId: 'app' });
    await b.core.connectOneDrive();
    await b.core.useBackupKey(key);
    const whole = f.bytes;
    const changed = Buffer.from(whole);
    changed[200]! ^= 1;
    for (const bytes of [changed, whole.subarray(0, -40), Buffer.from('not a copy at all, but long enough to be looked at')]) {
      place.files.set(id, { name: f.name, bytes });
      await expect(b.core.fetchFromOneDrive(id)).rejects.toThrow(/damaged|not a copy/);
      expect(await b.core.listBackups()).toEqual([]);
      expect(fs.readdirSync(path.join(b.dataDir, 'cloud'))).toEqual([]);
    }
    expect(b.ms().lastError).toMatch(/not a copy/);
  });

  it('what the holder of the key wrote is still only a backup when it is one, whole', async () => {
    const place = new Place();
    const a = await open(place);
    const key = (await a.ready()).trim().split('\n').at(-1)!;
    await a.core.copyToOneDrive();
    const [id, f] = [...place.files][0]!;
    const { name } = (await a.core.listBackups())[0]!;
    const manifest = fs.readFileSync(path.join(a.dataDir, 'backups', name, 'manifest.json'));
    fs.rmSync(path.join(a.dataDir, 'backups', name), { recursive: true });
    const KIND = { magic: 'RBPB1\n', label: 'researchbase-personal-backup', foreign: '' };
    const made = (...entries: [string, Uint8Array][]) => {
      const out = path.join(folder(), 'made');
      const w = new SealedWriter<{ path: string; size: number }>(out, Buffer.from(key, 'base64url'), KIND);
      for (const [p, b] of entries) { w.begin({ path: p, size: b.byteLength }); w.piece(b); w.end(); }
      w.finish({ format: 'researchbase-personal-backup/1' }, false);
      return fs.readFileSync(out);
    };
    for (const [bytes, why] of [
      [made(['manifest.json', manifest]), 'incomplete'], [made(['manifest.json', manifest], ['../evil', Buffer.from('x')]), 'not a copy'],
      [made(['manifest.json', manifest], ['files/../../evil', Buffer.from('x')]), 'not a copy'], [made(['app.db', Buffer.from('x')]), 'not a copy'],
    ] as const) {
      place.files.set(id, { name: f.name, bytes });
      await expect(a.core.fetchFromOneDrive(id)).rejects.toThrow(why);
      expect([await a.core.listBackups(), fs.readdirSync(path.join(a.dataDir, 'cloud')), fs.existsSync(path.join(a.dataDir, 'evil'))]).toEqual([[], [], false]);
    }
  });

  it('a backup that was damaged on this computer is not copied', async () => {
    const place = new Place();
    const { core, dataDir, ready } = await open(place);
    await ready();
    place.meanwhile = () => {
      const dir = path.join(dataDir, 'backups');
      const file = path.join(dir, fs.readdirSync(dir)[0]!, 'workspace.db');
      const b = fs.readFileSync(file);
      b[b.byteLength - 1]! ^= 1;
      fs.writeFileSync(file, b);
    };
    await expect(core.copyToOneDrive()).rejects.toThrow('is damaged, so it was not copied');
    expect([place.files.size, fs.readdirSync(path.join(dataDir, 'cloud'))]).toEqual([0, []]);
  });

  it('a key from another computer stands beside the own one; what a stop left half done goes', async () => {
    const place = new Place();
    const a = await open(place);
    const key = await a.ready();
    await a.core.copyToOneDrive();
    const b = await open(place);
    await b.ready();
    await b.core.copyToOneDrive();
    await b.core.useBackupKey(key);
    for (const { name } of await b.core.listBackups()) fs.rmSync(path.join(b.dataDir, 'backups', name), { recursive: true });
    for (const c of await b.core.oneDriveCopies()) await b.core.fetchFromOneDrive(c.id);
    expect(await b.core.listBackups()).toHaveLength(2);
    close(b.core);
    fs.writeFileSync(path.join(b.dataDir, 'cloud', 'half.rbb'), 'x');
    await open(place, b.dataDir, b.secrets);
    expect(fs.existsSync(path.join(b.dataDir, 'cloud', 'half.rbb'))).toBe(false);
  });

  it('keeps the newest of this library only, and touches no other file there', async () => {
    const place = new Place();
    place.files.set('x', { name: 'holiday.jpg', bytes: Buffer.from('x') });
    place.files.set('y', { name: 'researchbase-00000000-2020-01-01T00-00-00-000Z.rbb', bytes: Buffer.from('y') });
    const { core, ready } = await open(place);
    await ready();
    await core.setOneDrive({ keep: 2 });
    for (let i = 0; i < 4; i++) await core.copyToOneDrive();
    const names = [...place.files.values()].map((f) => f.name);
    expect(names).toHaveLength(4);
    expect(names.slice(0, 2)).toEqual(['holiday.jpg', 'researchbase-00000000-2020-01-01T00-00-00-000Z.rbb']);
    const here = (await core.listBackups()).map((b) => b.name.slice('backup-'.length)).slice(0, 2);
    expect(names.slice(2).map((n) => n.slice('researchbase-12345678-'.length, -4)).sort().reverse()).toEqual(here);
    expect((await core.oneDriveCopies()).map((c) => c.otherLibrary)).toEqual([false, false, true]);
    await expect(core.removeFromOneDrive('x')).rejects.toThrow('not there any more');
    expect(place.files.has('x')).toBe(true);
    // The new copy is there; that an old one could not go is said and is no failure.
    place.fail.remove = new PlaceError('not-allowed', 'Not permitted.');
    await core.copyToOneDrive();
    expect(core.getSnapshot().notices.map((n) => n.text).join(' ')).toMatch(/older ones could not be cleared away\. Not permitted/);
  });

  it('a backup is made also when its copy fails, which is said; the copy goes after each backup when chosen (TC-MS-02)', async () => {
    const place = new Place();
    const { core, ready, ms } = await open(place);
    await ready();
    await core.setOneDrive({ onedriveBackup: true });
    await core.runBackup();
    await vi.waitFor(() => expect(place.files.size).toBe(1));
    await vi.waitFor(() => expect(ms().busy).toBeNull());
    place.fail.put = new PlaceError('full', 'There is no room left at Microsoft for this file. Free some space there, then try again.');
    await core.runBackup();
    await vi.waitFor(() => expect(ms().lastError).toMatch('no room left'));
    expect(core.getSnapshot().notices.at(-1)!.text + core.getSnapshot().notices[0]!.text).toMatch(/on this computer, but not in OneDrive/);
    expect(await core.listBackups()).toHaveLength(2);
    // A sign-in that ended is asked for again; nothing else is lost.
    place.fail = { list: new PlaceError('signed-out', 'The sign-in at Microsoft has ended. Sign in again.') };
    await expect(core.copyToOneDrive()).rejects.toThrow('Sign in again');
    expect(ms()).toMatchObject({ connected: false, keyKept: true, onedriveBackup: true });
  });

  it('shows how far it is, does one thing at a time, and can be stopped', async () => {
    const place = new Place();
    const { core, ready, ms } = await open(place);
    await ready();
    place.hold = new Promise(() => undefined);
    const going = core.copyToOneDrive();
    going.catch(() => undefined);
    await vi.waitFor(() => expect(ms().busy).toEqual({ what: 'copying', part: 0.5 }), { timeout: 20_000 });
    await expect(core.copyToOneDrive()).rejects.toThrow('under way');
    await expect(core.disconnectOneDrive()).rejects.toThrow('under way');
    await expect(core.setOneDrive({ clientId: 'other' })).rejects.toThrow('under way');
    core.stopOneDrive();
    await expect(going).rejects.toThrow('Stopped');
    expect(ms()).toMatchObject({ busy: null, lastError: null, connected: true });
  });

  it('another registration ends the sign-in; keys stay, and a restart compares the settings with what is kept', async () => {
    const place = new Place();
    const { core, ready, ms, secrets, dataDir } = await open(place);
    const key = await ready();
    await core.setOneDrive({ clientId: 'second' });
    expect([ms().connected, place.kept, ms().keyKept, await core.backupKey()]).toEqual([false, false, true, key]);
    await core.connectOneDrive();
    await core.useBackupKey(`x\n${Buffer.alloc(32, 9).toString('base64url')}\n`);
    expect(await core.backupKey()).not.toBe(key);
    // Each key's file has its own name, always the same.
    const named = (k: string) => /^ResearchBase backup key ([0-9a-f]{6})\n/.exec(k)![1];
    expect(named(await core.backupKey())).not.toBe(named(key));
    expect(await core.backupKey()).toBe(await core.backupKey());
    expect([...secrets.keys()]).toEqual(['backup-key:personal-library']);
    close(core);
    // The data folder came to a computer that has neither the sign-in nor the key.
    const other = await open(Object.assign(new Place(), { kept: false }), dataDir);
    await vi.waitFor(() => expect(other.ms()).toMatchObject({ connected: false, keyKept: false, clientId: 'second' }));
    expect(JSON.stringify(other.core.getSnapshot())).not.toContain(Buffer.alloc(32, 9).toString('base64url'));
  });

  it('with a registration the installation brings, nobody names one; one of the person\'s own comes first (U-30)', async () => {
    const place = new Place();
    const { core, ms } = await open(place, folder(), new Map(), { clientId: 'project-app', tenant: 'common' });
    expect(ms()).toMatchObject({ builtIn: true, clientId: '', connected: false });
    await core.connectOneDrive();
    expect(place.tools.registration()).toEqual({ clientId: 'project-app', tenant: 'common' });
    expect(ms()).toMatchObject({ connected: true, account: 'ada@example.org' });
    // An institution's registration replaces it, and ends the sign-in made with the other.
    await core.setOneDrive({ clientId: 'institution-app', tenant: 'organizations' });
    expect([ms().connected, place.tools.registration()]).toEqual([false, expect.objectContaining({ clientId: 'institution-app', tenant: 'organizations' })]);
    // Emptied again, the installation's own is used.
    await core.setOneDrive({ clientId: '' });
    expect(place.tools.registration()).toEqual({ clientId: 'project-app', tenant: 'common' });
    // The settings keep only what the person chose.
    expect(JSON.stringify(core.getSnapshot().settings.microsoft)).not.toContain('project-app');
  });

  it('a registration it brings that is not one is not used, and said in the log', async () => {
    const place = new Place();
    const { core, ms, log } = await open(place, folder(), new Map(), { clientId: 'bad', tenant: 'common' });
    expect(ms().builtIn).toBe(false);
    expect(String(log[0])).toContain('The Microsoft registration this installation brings is not used');
    await core.setOneDrive({ clientId: 'app' });
    expect(place.tools.registration().clientId).toBe('app');
  });
});
