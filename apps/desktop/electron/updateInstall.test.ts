import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { answerHost, HostClient } from './hostRequests';
import { DEB_HELPER, installDeb, checkDownloaded, installKindOf, readMarker, replaceAppImage, UPDATE_REFUSALS, UpdateInstallError, writeMarker, type InstallAsk } from './updateInstall';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-main-')); dirs.push(d); return d; };
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const refusal = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e instanceof UpdateInstallError ? e.code : `other: ${String(e)}`; } return 'none'; };

describe('how this copy was installed (ADR 0064 §9.7: by what is there, not by its path)', () => {
  const base = { packaged: true, arch: 'x64', env: {} as NodeJS.ProcessEnv };
  it('tells the Windows installer from the ZIP by the uninstaller beside the executable', () => {
    const exe = 'C:\\Users\\a\\AppData\\Local\\Programs\\ResearchBase\\ResearchBase.exe';
    const uninstaller = 'C:\\Users\\a\\AppData\\Local\\Programs\\ResearchBase\\Uninstall ResearchBase.exe';
    expect(installKindOf({ ...base, platform: 'win32', execPath: exe, exists: (p) => p === uninstaller })).toBe('windows-installer');
    // The same path without it: a ZIP unpacked there.
    expect(installKindOf({ ...base, platform: 'win32', execPath: exe, exists: () => false })).toBe('windows-zip');
    // And the installer's copy anywhere else is still the installer's.
    expect(installKindOf({ ...base, platform: 'win32', execPath: 'D:\\Apps\\RB\\ResearchBase.exe', exists: (p) => p === 'D:\\Apps\\RB\\Uninstall ResearchBase.exe' })).toBe('windows-installer');
    expect(installKindOf({ ...base, platform: 'win32', arch: 'arm64', execPath: exe, exists: () => true })).toBeNull();
  });

  it('tells an AppImage by APPIMAGE from inside its mounted image, and a .deb by dpkg’s record with the executable where the package puts it', () => {
    const image = { APPIMAGE: '/home/a/Apps/ResearchBase.AppImage', APPDIR: '/tmp/.mount_Res' };
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/tmp/.mount_Res/researchbase', env: image, exists: (p) => p === '/home/a/Apps/ResearchBase.AppImage' })).toBe('linux-appimage');
    // An APPIMAGE that is not there, or not absolute, is not believed.
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/tmp/.mount_Res/researchbase', env: { ...image, APPIMAGE: 'ResearchBase.AppImage' }, exists: () => true })).toBeNull();
    // Review R7-3-02: APPIMAGE and APPDIR inherited from another AppImage that started this program. A .deb stays a
    // .deb; any other executable outside the mounted image is not an AppImage, nor one under a folder named like it.
    const other = { APPIMAGE: '/home/a/Apps/Editor.AppImage', APPDIR: '/tmp/.mount_Edi' };
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/opt/ResearchBase/researchbase', env: other, exists: () => true })).toBe('linux-deb');
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/home/a/rb/researchbase', env: other, exists: () => true })).toBeNull();
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/tmp/.mount_Edi2/researchbase', env: other, exists: () => true })).toBeNull();
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/tmp/.mount_Res/researchbase', env: { APPIMAGE: image.APPIMAGE }, exists: () => true })).toBeNull();
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/tmp/.mount_Res/researchbase', env: { ...image, APPDIR: '/' }, exists: () => true })).toBeNull();
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/opt/ResearchBase/researchbase', exists: (p) => p === '/var/lib/dpkg/info/researchbase.list' })).toBe('linux-deb');
    // The package's files copied elsewhere by hand, or a package that is no longer installed: neither.
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/home/a/ResearchBase/researchbase', exists: () => true })).toBeNull();
    expect(installKindOf({ ...base, platform: 'linux', execPath: '/opt/ResearchBase/researchbase', exists: () => false })).toBeNull();
  });

  it('names both Macs, and nothing for an unpacked build', () => {
    expect(installKindOf({ ...base, platform: 'darwin', arch: 'arm64', execPath: '/Applications/ResearchBase.app/Contents/MacOS/ResearchBase', exists: () => true })).toBe('mac-arm64');
    expect(installKindOf({ ...base, platform: 'darwin', execPath: '/Applications/ResearchBase.app/Contents/MacOS/ResearchBase', exists: () => true })).toBe('mac-x64');
    expect(installKindOf({ ...base, packaged: false, platform: 'win32', execPath: 'C:\\x\\electron.exe', exists: () => true })).toBeNull();
  });
});

describe('the second check, just before the file is used (ADR 0064 §9.4)', () => {
  const setup = () => {
    const dir = temp();
    const body = Buffer.from('AppImage of 1.0.0-rc.7');
    const file = path.join(dir, 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage');
    fs.writeFileSync(file, body);
    const ask: InstallAsk = { path: file, target: 'linux-appimage', sha256: sha(body), size: body.length, version: '1.0.0-rc.7' };
    return { dir, file, ask };
  };

  it('passes the signed file of that version and kind, in the folder of downloads', async () => {
    const { dir, file, ask } = setup();
    expect(await checkDownloaded(ask, { dir, target: 'linux-appimage' })).toBe(path.resolve(file));
  });

  it('refuses a file changed after the core checked it, and one of another size', async () => {
    const { dir, file, ask } = setup();
    fs.writeFileSync(file, 'AppImage of 1.0.0-rc.X');
    expect(await refusal(checkDownloaded(ask, { dir, target: 'linux-appimage' }))).toBe('changed');
    fs.writeFileSync(file, 'AppImage of 1.0.0-rc.7 and more');
    expect(await refusal(checkDownloaded(ask, { dir, target: 'linux-appimage' }))).toBe('changed');
    fs.rmSync(file);
    expect(await refusal(checkDownloaded(ask, { dir, target: 'linux-appimage' }))).toBe('changed');
  });

  it('refuses any other file: outside the folder, under another name, of another kind or version', async () => {
    const { dir, file, ask } = setup();
    const elsewhere = path.join(temp(), path.basename(file));
    fs.copyFileSync(file, elsewhere);
    expect(await refusal(checkDownloaded({ ...ask, path: elsewhere }, { dir, target: 'linux-appimage' }))).toBe('not-checked');
    expect(await refusal(checkDownloaded({ ...ask, path: path.join(dir, 'sub', '..', '..', path.basename(dir), 'other.AppImage') }, { dir, target: 'linux-appimage' }))).toBe('not-checked');
    expect(await refusal(checkDownloaded({ ...ask, version: '1.0.0-rc.8' }, { dir, target: 'linux-appimage' }))).toBe('not-checked');
    expect(await refusal(checkDownloaded({ ...ask, version: 'not a version' }, { dir, target: 'linux-appimage' }))).toBe('not-checked');
    expect(await refusal(checkDownloaded({ ...ask, sha256: 'ABC' }, { dir, target: 'linux-appimage' }))).toBe('not-checked');
    // Asked for a kind this copy is not, or where this copy was not installed from a release file.
    expect(await refusal(checkDownloaded({ ...ask, target: 'linux-deb' }, { dir, target: 'linux-appimage' }))).toBe('not-installed');
    expect(await refusal(checkDownloaded(ask, { dir, target: null }))).toBe('not-installed');
  });

  it('refuses a folder in place of the file', async () => {
    const { dir, file, ask } = setup();
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(await refusal(checkDownloaded(ask, { dir, target: 'linux-appimage' }))).toBe('changed');
  });
});

describe('replacing an AppImage in place (ADR 0064 §9.9)', () => {
  it('puts the new file under the running file’s name, executable, and keeps the old one as .previous', async () => {
    const dir = temp();
    const running = path.join(dir, 'ResearchBase.AppImage');
    fs.writeFileSync(running, 'old');
    const checked = path.join(temp(), 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage');
    fs.writeFileSync(checked, 'new');
    expect(await replaceAppImage(checked, running, sha('new'))).toEqual({ previous: `${running}.previous` });
    expect(fs.readFileSync(running, 'utf8')).toBe('new');
    expect(fs.readFileSync(`${running}.previous`, 'utf8')).toBe('old');
    if (process.platform !== 'win32') expect(fs.statSync(running).mode & 0o111).toBe(0o111);
    expect(fs.readdirSync(dir).sort()).toEqual(['ResearchBase.AppImage', 'ResearchBase.AppImage.previous']);
    // A second update keeps only the one before it.
    fs.writeFileSync(checked, 'newer');
    await replaceAppImage(checked, running, sha('newer'));
    expect([fs.readFileSync(running, 'utf8'), fs.readFileSync(`${running}.previous`, 'utf8')]).toEqual(['newer', 'new']);
  });

  it('changes nothing when the copy is not the checked file, or the folder cannot be written', async () => {
    const dir = temp();
    const running = path.join(dir, 'ResearchBase.AppImage');
    fs.writeFileSync(running, 'old');
    const checked = path.join(temp(), 'new.AppImage');
    fs.writeFileSync(checked, 'changed');
    expect(await refusal(replaceAppImage(checked, running, sha('new')))).toBe('changed');
    expect(fs.readdirSync(dir)).toEqual(['ResearchBase.AppImage']);
    expect(fs.readFileSync(running, 'utf8')).toBe('old');
    expect(await refusal(replaceAppImage(checked, path.join(dir, 'gone', 'ResearchBase.AppImage'), sha('changed')))).toBe('not-writable');
  });

  it('leaves the running file as it was when a rename fails, and no copy behind (review R7-3-09)', async () => {
    for (const failing of [1, 2]) {
      const dir = temp();
      const running = path.join(dir, 'ResearchBase.AppImage');
      fs.writeFileSync(running, 'old');
      const checked = path.join(temp(), 'new.AppImage');
      fs.writeFileSync(checked, 'new');
      let n = 0;
      const rename = (from: string, to: string) => { if (++n === failing) throw new Error('EBUSY'); fs.renameSync(from, to); };
      expect(await refusal(replaceAppImage(checked, running, sha('new'), rename))).toBe('not-writable');
      expect(fs.readdirSync(dir)).toEqual(['ResearchBase.AppImage']);
      expect(fs.readFileSync(running, 'utf8')).toBe('old');
    }
  });
});

describe('the marker that says at the next start whether the update took place (ADR 0064 §9.7)', () => {
  it('says it took place, or that it did not and how to try again; read once', () => {
    const file = path.join(temp(), 'data', 'update-started.json');
    writeMarker(file, { version: '1.0.0-rc.7', from: '1.0.0-rc.6', at: '2027-01-01T10:00:00Z' });
    expect(readMarker(file, '1.0.0-rc.7')).toEqual({ kind: 'current', text: expect.stringMatching(/^ResearchBase was updated from 1\.0\.0-rc\.6 to 1\.0\.0-rc\.7\./) });
    expect(fs.existsSync(file)).toBe(false);
    expect(readMarker(file, '1.0.0-rc.7')).toBeNull();
    writeMarker(file, { version: '1.0.0-rc.7', from: '1.0.0-rc.6', at: '2027-01-01T10:00:00Z' });
    expect(readMarker(file, '1.0.0-rc.6')).toEqual({ kind: 'failed', text: expect.stringMatching(/^The update to 1\.0\.0-rc\.7 did not take place, and this version is still installed\. Install it again/) });
  });

  it('says nothing of a marker of another version, or one that cannot be read, and removes it', () => {
    const file = path.join(temp(), 'update-started.json');
    writeMarker(file, { version: '1.0.0-rc.7', from: '1.0.0-rc.6', at: '2027-01-01T10:00:00Z' });
    expect(readMarker(file, '1.0.0-rc.5')).toBeNull();
    fs.writeFileSync(file, '{not json');
    expect(readMarker(file, '1.0.0-rc.6')).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('the core’s request to install, through the two processes’ channel', () => {
  const joined = (installUpdate?: (ask: InstallAsk) => Promise<string | null>) => {
    const asked: InstallAsk[] = [];
    const logged: string[] = [];
    const host = {
      secrets: { get: () => null, set: () => undefined, delete: () => undefined },
      openBrowser: async () => true, chooseFolder: async () => null, log: (t: string) => { logged.push(t); },
      ...(installUpdate ? { installUpdate: async (a: InstallAsk) => { asked.push(a); return installUpdate(a); } } : {}),
    };
    const client: HostClient = new HostClient((m) => { void answerHost(structuredClone(m), host).then((a) => client.take(structuredClone(a))); });
    return { client, asked, logged };
  };
  const request = { path: '/data/updates/ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage', target: 'linux-appimage' as const, sha256: 'a'.repeat(64), size: 22, version: '1.0.0-rc.7' };

  it('passes what the core checked, and returns nothing when the installer runs, or the guide where the person finishes it', async () => {
    const started = joined(async () => null);
    expect(await started.client.installUpdate(request)).toBeUndefined();
    expect(started.asked).toEqual([request]);
    const guided = joined(async () => 'Drag it into Applications.');
    expect(await guided.client.installUpdate(request)).toEqual({ guide: 'Drag it into Applications.' });
  });

  it('says each refusal in words, and nothing else of a failure', async () => {
    for (const code of Object.keys(UPDATE_REFUSALS) as (keyof typeof UPDATE_REFUSALS)[]) {
      const { client } = joined(async () => { throw new UpdateInstallError(code); });
      await expect(client.installUpdate(request)).rejects.toThrow(UPDATE_REFUSALS[code]);
    }
    const { client, logged } = joined(async () => { throw Object.assign(new Error('EACCES: /home/a/secret path'), { code: 'EACCES' }); });
    await expect(client.installUpdate(request)).rejects.toThrow(/^The update could not be started\. Nothing was installed\.$/);
    expect(logged.join('\n')).not.toMatch(/secret path/);
    // A main process that has no installer (none given) says this copy does not update itself.
    await expect(joined().client.installUpdate(request)).rejects.toThrow(UPDATE_REFUSALS['not-installed']);
  });
});

describe('installing a .deb through the authorization prompt (ADR 0064 §9.8, REQ-UPD-04)', () => {
  const ok = { code: 0, output: '' };
  it('runs the helper through pkexec with the file and its digest, and returns when it installed', async () => {
    const calls: [string, string[]][] = [];
    await installDeb('/home/p/.local/share/researchbase/data/updates/ResearchBase-1.0.0-rc.7-linux-amd64.deb', 'a'.repeat(64), async (c, a) => { calls.push([c, a]); return ok; });
    expect(calls).toEqual([['pkexec', [DEB_HELPER, '/home/p/.local/share/researchbase/data/updates/ResearchBase-1.0.0-rc.7-linux-amd64.deb', 'a'.repeat(64)]]]);
    expect(DEB_HELPER).toBe('/opt/ResearchBase/resources/update-helper');
  });

  it.each([
    [126, 'cancelled'], [127, 'not-authorized'], [65, 'changed'], [66, 'not-newer'], [75, 'busy'], [64, 'not-readable'], [70, 'install-failed'], [1, 'install-failed'], [null, 'install-failed'],
  ] as const)('says what exit code %s means: %s', async (code, refusal) => {
    const e = await installDeb('/x/ResearchBase-1.0.0-rc.7-linux-amd64.deb', 'a'.repeat(64), async () => ({ code, output: 'update-helper: …' })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UpdateInstallError);
    expect((e as UpdateInstallError).code).toBe(refusal);
    expect(UPDATE_REFUSALS[refusal]).toMatch(/\.$/);
  });

  it('says there is no pkexec when it is missing, and that the prompt could not be started otherwise', async () => {
    const enoent = Object.assign(new Error('spawn pkexec ENOENT'), { code: 'ENOENT' });
    await expect(installDeb('/x/f.deb', 'a'.repeat(64), async () => ({ code: null, error: enoent, output: '' }))).rejects.toMatchObject({ code: 'no-helper' });
    const eacces = Object.assign(new Error('spawn pkexec EACCES'), { code: 'EACCES' });
    await expect(installDeb('/x/f.deb', 'a'.repeat(64), async () => ({ code: null, error: eacces, output: '' }))).rejects.toMatchObject({ code: 'not-started' });
  });

  it('says nothing was installed where that is known, and only there (review R7-4-09)', () => {
    for (const [code, text] of Object.entries(UPDATE_REFUSALS)) {
      if (code === 'install-failed') {
        expect(text).not.toMatch(/nothing was installed|not installed/i);
        expect(text).toMatch(/may be the old version or partly changed/);
      } else expect(text, code).toMatch(/nothing was (installed|replaced)|not installed|was not used/i);
    }
  });
});
