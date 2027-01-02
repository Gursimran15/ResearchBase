import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { manifestFileName, releaseFileName, signatureFileName, TARGET_SUFFIX, type UpdateTarget } from '@researchbase/domain/update/version';
import { Gateway, type GatewayLogEntry } from '../net/gateway';
import { checkOffered, parseManifest, publicKeyOf, verifyManifest } from './manifest';
import { GITHUB, GitHubReleases, PUBLIC_REPOSITORY, READ_IDLE_MS, SMALL_READ_MS, updatesRoute, type GitHubPlace, type ReleaseAsset, type ReleaseSource } from './releases';
import { Updater } from './updater';
import type { UpdateKey } from './updateKeys';
import { DAY_MS, FIRST_AUTO_CHECK_MS, UpdateService, type InstallAnswer, type InstallRequest } from './service';
import { openDatabase } from '../db/sqlite';
import type { UpdateView } from '@researchbase/domain/update/view';
import { LocalCore } from '../service/localCore';
import { applyPendingRestore, readManifest, stageRestore } from '../service/restore';
import { syntheticPdf } from '../testing';

// The updater against a stand-in for GitHub on this computer: a release list, files that redirect to a second host,
// and throwaway keys (ADR 0064 §9.1, R7-1-08; TC-UPD-01 and TC-UPD-02). Nothing reaches GitHub.

const key = (id: string) => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
  return { accepted: { id, publicKey: Buffer.from(raw).toString('base64') } as UpdateKey, privateKey };
};
const owner = key('owner');
const spare = key('spare');
const stranger = key('stranger');
const KEYS = [owner.accepted, spare.accepted];

interface Served { status?: number; body?: Buffer; headers?: Record<string, string> }
let server: http.Server;
let origin = '';
let other = '';
let routes = new Map<string, () => Served>();
let seen: { url: string; headers: http.IncomingHttpHeaders }[] = [];
const dirs: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push({ url: req.url ?? '', headers: req.headers });
    const r = routes.get(`${req.headers.host}${req.url}`)?.() ?? { status: 404 };
    res.writeHead(r.status ?? 200, r.headers ?? {});
    res.end(r.body ?? '');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  origin = `http://127.0.0.1:${port}`;
  // The same server under another name stands for GitHub's download host.
  other = `http://localhost:${port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => { routes = new Map(); seen = []; });
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const place = (): GitHubPlace => ({ repo: 'owner/ResearchBase', api: origin, web: origin, downloadHosts: [`${other}/assets/`] });
const host = (u: string) => new URL(u).host + new URL(u).pathname + new URL(u).search;
const log: GatewayLogEntry[] = [];
const gateway = (offline = false) => new Gateway({
  routes: { updates: updatesRoute(place()) }, policy: () => null, personalPolicy: () => ({ routes: new Set(['updates'] as const) }), offline: () => offline, log: (e) => log.push(e),
});
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** A release on the stand-in: its files, its manifest signed by `by`, served through a redirect to the download host. */
function release(version: string, o: { by?: KeyObject; files?: Record<string, Buffer>; manifest?: (m: object) => object; tag?: string; draft?: boolean; notes?: string; raw?: (b: Buffer) => Buffer; withoutManifest?: boolean } = {}) {
  const tag = o.tag ?? `v${version}`;
  const files = o.files ?? { [releaseFileName(version, 'linux-appimage')]: Buffer.from(`AppImage of ${version}`), [releaseFileName(version, 'windows-installer')]: Buffer.from(`installer of ${version}`) };
  const m = { tag: `v${version}`, version, files: Object.entries(files).map(([name, b]) => ({ name, sha256: sha(b), size: b.length })) };
  const manifest = Buffer.from(JSON.stringify(o.manifest ? o.manifest(m) : m));
  const signature = Buffer.from(sign(null, manifest, o.by ?? owner.privateKey).toString('base64'));
  const all: Record<string, Buffer> = { ...files, ...(o.withoutManifest ? {} : { [manifestFileName(version)]: o.raw ? o.raw(manifest) : manifest, [signatureFileName(version)]: signature }) };
  const assets = Object.entries(all).map(([name, b]) => {
    const url = `${origin}/owner/ResearchBase/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
    const stored = `${other}/assets/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
    routes.set(host(url), () => ({ status: 302, headers: { location: stored } }));
    routes.set(host(stored), () => ({ body: b, headers: { 'content-type': 'application/octet-stream' } }));
    return { name, browser_download_url: url };
  });
  return { tag_name: tag, draft: o.draft ?? false, prerelease: false, body: o.notes ?? `Notes of ${version}`, assets };
}
function list(releases: object[], o: { etag?: string } = {}) {
  routes.set(host(`${origin}/repos/owner/ResearchBase/releases?per_page=20`), () => ({ body: Buffer.from(JSON.stringify(releases)), headers: { 'content-type': 'application/json', ...(o.etag ? { etag: o.etag } : {}) } }));
}
const updater = (running = '1.0.0-rc.6', target: UpdateTarget | null = 'linux-appimage', keys = KEYS, offline = false) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-updates-'));
  dirs.push(dir);
  return { u: new Updater({ source: new GitHubReleases(gateway(offline), place()), keys, running, target, dir }), dir };
};

describe('checking for an update (ADR 0064 §2 and §9.1, TC-UPD-01)', () => {
  it('offers the newest signed release above this one in the channel, with its notes, and downloads exactly its signed file', async () => {
    list([release('1.0.0-rc.7', { notes: 'What changed in rc.7.' }), release('1.0.0-rc.5'), release('1.0.0-rc.8', { draft: true })]);
    const { u, dir } = updater();
    const r = await u.check('prerelease');
    expect(r).toMatchObject({ kind: 'offer', offer: { version: '1.0.0-rc.7', tag: 'v1.0.0-rc.7', notes: 'What changed in rc.7.', keyId: 'owner', file: { name: 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage' } } });
    if (r.kind !== 'offer') throw new Error('no offer');
    const d = await u.download(r.offer);
    expect(d).toMatchObject({ kind: 'ready', path: path.join(dir, 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage') });
    expect(fs.readFileSync(path.join(dir, 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage'), 'utf8')).toBe('AppImage of 1.0.0-rc.7');
    expect(fs.readdirSync(dir)).toEqual(['ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage']);
    // Anonymous, with a generic name: no token, no person.
    expect(seen.every((s) => s.headers['user-agent'] === 'ResearchBase-updater' && !s.headers.authorization && !s.headers.cookie)).toBe(true);
    // The other installation's file was never fetched.
    expect(seen.some((s) => s.url.includes('setup.exe'))).toBe(false);
  });

  it('keeps prereleases out of Stable by their version, whatever the page says; says when this one is the newest', async () => {
    list([release('1.0.0-rc.7')]);
    expect(await updater('1.0.0-rc.6').u.check('stable')).toEqual({ kind: 'current', running: '1.0.0-rc.6', channel: 'stable' });
    list([release('1.0.0-rc.7'), release('1.0.0')]);
    expect(await updater('1.0.0-rc.6').u.check('stable')).toMatchObject({ kind: 'offer', offer: { version: '1.0.0' } });
    expect(await updater('1.0.0').u.check('prerelease')).toMatchObject({ kind: 'current' });
    expect(await updater('1.0.1').u.check('prerelease')).toMatchObject({ kind: 'current' });
  });

  it('refuses an older release’s genuine manifest, signature and files under a newer tag (R7-1-08)', async () => {
    const old = release('1.0.0-rc.5');
    list([{ ...old, tag_name: 'v1.0.0-rc.9' }]);
    // The assets keep their own addresses under the old tag, so the list does not even name them as the new tag's files.
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'refused', version: '1.0.0-rc.9', why: expect.stringMatching(/no signed manifest/) });
    // Re-published under the new tag's addresses, the manifest still names 1.0.0-rc.5: refused.
    list([release('1.0.0-rc.5', { tag: 'v1.0.0-rc.9' })]);
    const r = await updater().u.check('prerelease');
    expect(r).toMatchObject({ kind: 'refused', version: '1.0.0-rc.9' });
    expect(r.kind === 'refused' ? r.why : '').toMatch(/no signed manifest|signed for v1\.0\.0-rc\.5/);
  });

  it('refuses a manifest signed for another version under its name, or below the running version', async () => {
    list([release('1.0.0-rc.9', { manifest: (m) => ({ ...m, tag: 'v1.0.0-rc.5', version: '1.0.0-rc.5', files: [] }) })]);
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/not valid/) });
    const files = { [releaseFileName('1.0.0-rc.5', 'linux-appimage')]: Buffer.from('old') };
    list([release('1.0.0-rc.9', { manifest: () => ({ tag: 'v1.0.0-rc.5', version: '1.0.0-rc.5', files: [{ name: releaseFileName('1.0.0-rc.5', 'linux-appimage'), sha256: sha(files[releaseFileName('1.0.0-rc.5', 'linux-appimage')]!), size: 3 }] }) })]);
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/signed for v1\.0\.0-rc\.5/) });
  });

  it('refuses what is not signed by an accepted key, what was changed after signing, and everything when no key is carried', async () => {
    list([release('1.0.0-rc.7', { by: stranger.privateKey })]);
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/not signed with a key/) });
    list([release('1.0.0-rc.7', { raw: (b) => Buffer.from(b.toString().replace('"size":', '"size": ')) })]);
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/not signed with a key/) });
    list([release('1.0.0-rc.7', { by: spare.privateKey })]);
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'offer', offer: { keyId: 'spare' } });
    list([release('1.0.0-rc.7')]);
    expect(await updater('1.0.0-rc.6', 'linux-appimage', []).u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/carries no key/) });
    list([release('1.0.0-rc.7', { withoutManifest: true })]);
    expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/no signed manifest/) });
  });

  it('refuses a release without a signed file for this installation, and a copy not installed from a release file', async () => {
    list([release('1.0.0-rc.7')]);
    expect(await updater('1.0.0-rc.6', 'mac-arm64').u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/no signed file for this kind of installation \(ResearchBase-1\.0\.0-rc\.7-mac-arm64\.dmg\)/) });
    expect(await updater('1.0.0-rc.6', null).u.check('prerelease')).toMatchObject({ kind: 'refused', why: expect.stringMatching(/not installed from a release file/) });
  });

  it('asks again with the last ETag, and says to try later on 403 and 429, or when offline', async () => {
    list([release('1.0.0-rc.7')], { etag: '"abc"' });
    const { u } = updater();
    expect(await u.check('prerelease')).toMatchObject({ kind: 'offer' });
    routes.set(host(`${origin}/repos/owner/ResearchBase/releases?per_page=20`), () => ({ status: 304 }));
    expect(await u.check('prerelease')).toMatchObject({ kind: 'offer', offer: { version: '1.0.0-rc.7' } });
    expect(seen.filter((s) => s.url.startsWith('/repos/')).at(-1)!.headers['if-none-match']).toBe('"abc"');
    for (const status of [403, 429]) {
      routes.set(host(`${origin}/repos/owner/ResearchBase/releases?per_page=20`), () => ({ status }));
      expect(await updater().u.check('prerelease')).toMatchObject({ kind: 'later', page: `${origin}/owner/ResearchBase/releases`, why: expect.stringMatching(/later/) });
    }
    expect(await updater('1.0.0-rc.6', 'linux-appimage', KEYS, true).u.check('prerelease')).toMatchObject({ kind: 'later', why: expect.stringMatching(/offline/) });
  });
});

describe('downloading an update (ADR 0064 §9.1, TC-UPD-02)', () => {
  const offerFor = async (u: Updater) => {
    const r = await u.check('prerelease');
    if (r.kind !== 'offer') throw new Error(JSON.stringify(r));
    return r.offer;
  };

  it('asks the gateway for an idle limit on every read, and a short total one for the manifest and signature (review R7-3b-03)', async () => {
    const asked: { url: string; idleMs?: number; timeoutMs?: number }[] = [];
    const stub = { request: async (r: { url: string; idleMs?: number; timeoutMs?: number }) => { asked.push(r); return { status: 200, headers: {}, body: new Uint8Array(1) }; } } as unknown as Gateway;
    const source = new GitHubReleases(stub, GITHUB);
    await source.read({ name: 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage', url: 'https://github.com/x/a' }, 10);
    await source.read({ name: 'ResearchBase-1.0.0-rc.7-release.json', url: 'https://github.com/x/m' }, 10, SMALL_READ_MS);
    expect(asked).toMatchObject([{ idleMs: READ_IDLE_MS }, { idleMs: READ_IDLE_MS, timeoutMs: SMALL_READ_MS }]);
    expect(asked[0]!.timeoutMs).toBeUndefined();
    // The route's total limit stays long enough for a slow download; the idle limit is what stops a stalled one.
    expect(updatesRoute(GITHUB).timeoutMs).toBe(2 * 60 * 60_000);
    expect(READ_IDLE_MS).toBe(60_000);
    // The repository is taken from the whole public address, as GitHub's API names it.
    expect(GITHUB.repo).toMatch(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
    expect(`https://github.com/${GITHUB.repo}`).toBe(PUBLIC_REPOSITORY);
  });

  it('reads the manifest and signature with the short limit, and the download without it (review R7-3b-03)', async () => {
    list([release('1.0.0-rc.7')]);
    const reads: { name: string; totalMs?: number }[] = [];
    const real = new GitHubReleases(gateway(), place());
    const source = { page: real.page, list: real.list.bind(real), read: (asset: ReleaseAsset, max: number, totalMs?: number) => { reads.push({ name: asset.name, totalMs }); return real.read(asset, max, totalMs); } } as unknown as ReleaseSource;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-updates-'));
    dirs.push(dir);
    const u = new Updater({ source, keys: KEYS, running: '1.0.0-rc.6', target: 'linux-appimage', dir });
    const r = await u.check('prerelease');
    if (r.kind !== 'offer') throw new Error('no offer');
    expect(reads.map((x) => x.totalMs)).toEqual([SMALL_READ_MS, SMALL_READ_MS]);
    expect(reads.map((x) => x.name).sort()).toEqual([manifestFileName('1.0.0-rc.7'), signatureFileName('1.0.0-rc.7')].sort());
    expect((await u.download(r.offer)).kind).toBe('ready');
    expect(reads[2]).toEqual({ name: 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage', totalMs: undefined });
  });

  it('leaves a folder named like a download alone (review R7-3b-07)', () => {
    const { u, dir } = updater('1.0.0-rc.7');
    fs.mkdirSync(path.join(dir, 'ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage'));
    fs.writeFileSync(path.join(dir, 'ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage', 'inside'), 'x');
    u.tidy();
    expect(fs.readFileSync(path.join(dir, 'ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage', 'inside'), 'utf8')).toBe('x');
  });

  it('removes the downloads of this version and older ones at start, and keeps a newer one and anything else (review R7-3-08)', () => {
    const { u, dir } = updater('1.0.0-rc.7');
    const names = ['ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage', 'ResearchBase-1.0.0-rc.7-windows-x64-setup.exe', 'ResearchBase-1.0.0-rc.7-linux-amd64.deb.part',
      'ResearchBase-1.0.0-rc.8-linux-x86_64.AppImage', 'ResearchBase-1.0.0-linux-x86_64.AppImage', 'notes.txt', 'ResearchBase-latest-linux.AppImage'];
    for (const n of names) fs.writeFileSync(path.join(dir, n), n);
    expect(u.tidy().sort()).toEqual(names.slice(0, 3).sort());
    expect(fs.readdirSync(dir).sort()).toEqual(names.slice(3).sort());
    // No folder yet: nothing to do.
    fs.rmSync(dir, { recursive: true });
    expect(u.tidy()).toEqual([]);
  });

  it('stops a longer download at the signed size and keeps nothing', async () => {
    list([release('1.0.0-rc.7')]);
    const { u, dir } = updater();
    const offer = await offerFor(u);
    routes.set(host(`${other}/assets/v1.0.0-rc.7/${offer.file.name}`), () => ({ body: Buffer.concat([Buffer.from('AppImage of 1.0.0-rc.7'), Buffer.alloc(4096, 1)]) }));
    expect(await u.download(offer)).toMatchObject({ kind: 'refused', why: expect.stringMatching(/longer than the signed/) });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a shorter download, and one of the right size with another digest; nothing is kept', async () => {
    list([release('1.0.0-rc.7')]);
    const { u, dir } = updater();
    const offer = await offerFor(u);
    routes.set(host(`${other}/assets/v1.0.0-rc.7/${offer.file.name}`), () => ({ body: Buffer.from('AppImage of') }));
    expect(await u.download(offer)).toMatchObject({ kind: 'refused', why: expect.stringMatching(/not the signed/) });
    routes.set(host(`${other}/assets/v1.0.0-rc.7/${offer.file.name}`), () => ({ body: Buffer.from('AppImage of 1.0.0-rc.X') }));
    expect(await u.download(offer)).toMatchObject({ kind: 'refused', why: expect.stringMatching(/SHA-256 differs/) });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('uses a file already downloaded and checked again without a download, and replaces one that does not pass (§9.7)', async () => {
    list([release('1.0.0-rc.7')]);
    const { u, dir } = updater();
    const offer = await offerFor(u);
    let asked = 0;
    const url = `${other}/assets/v1.0.0-rc.7/${offer.file.name}`;
    routes.set(host(url), () => { asked++; return { body: Buffer.from('AppImage of 1.0.0-rc.7') }; });
    expect(await u.download(offer)).toMatchObject({ kind: 'ready' });
    expect(asked).toBe(1);
    // An installer that did not finish is tried again with the same checked file.
    expect(await u.download(offer)).toMatchObject({ kind: 'ready', path: path.join(dir, offer.file.name) });
    expect(asked).toBe(1);
    // Changed where it lies: not used, downloaded anew.
    fs.writeFileSync(path.join(dir, offer.file.name), 'AppImage of 1.0.0-rc.X');
    expect(await u.download(offer)).toMatchObject({ kind: 'ready' });
    expect(asked).toBe(2);
    expect(fs.readFileSync(path.join(dir, offer.file.name), 'utf8')).toBe('AppImage of 1.0.0-rc.7');
    // Changed, and the download now fails: the changed file is not left to be used.
    fs.writeFileSync(path.join(dir, offer.file.name), 'AppImage of 1.0.0-rc.X');
    routes.set(host(url), () => ({ body: Buffer.from('AppImage of') }));
    expect(await u.download(offer)).toMatchObject({ kind: 'refused' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('refuses a download redirected to a host outside the route', async () => {
    list([release('1.0.0-rc.7')]);
    const { u, dir } = updater();
    const offer = await offerFor(u);
    routes.set(host(offer.asset.url), () => ({ status: 302, headers: { location: 'http://127.0.0.2:9/elsewhere' } }));
    expect(await u.download(offer)).toMatchObject({ kind: 'later', why: expect.stringMatching(/redirected/) });
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('the signed manifest, read strictly (ADR 0064 §9.1)', () => {
  it('accepts what tools/public/sign_release.mjs signs from a release record, and nothing changed after (§9.3)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-sign-'));
    dirs.push(dir);
    const script = path.join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'public', 'sign_release.mjs');
    const node = (args: string[], env: Record<string, string> = {}) => execFileSync(process.execPath, [script, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
    const said = node(['keygen', '--out', path.join(dir, 'key.pem')]);
    const publicKey = /public key (\S+),/.exec(said)![1]!;
    expect(said).not.toMatch(/PRIVATE/);
    const exe = Buffer.from('installer of 1.0.0-rc.7');
    const image = Buffer.from('AppImage of 1.0.0-rc.7');
    fs.writeFileSync(path.join(dir, 'record.txt'), ['# The release v1.0.0-rc.7, as GitHub shows it', `tag commit: ${'d'.repeat(40)}`, `notes SHA-256: ${'e'.repeat(64)}`, 'files (SHA-256, bytes, name):',
      `${sha(exe)}  ${exe.length}  ${releaseFileName('1.0.0-rc.7', 'windows-installer')}`, `${sha(image)}  ${image.length}  ${releaseFileName('1.0.0-rc.7', 'linux-appimage')}`, `${'a'.repeat(64)}  9  SHA256SUMS.txt`, `${'b'.repeat(64)}  9  tutorial-00-overview.mp4`, ''].join('\n'));
    expect(node(['sign', '--record', path.join(dir, 'record.txt'), '--out', path.join(dir, 'out')], { RB_RELEASE_SIGNING_KEY: path.join(dir, 'key.pem') })).toMatch(/^signed ResearchBase-1\.0\.0-rc\.7-release\.json \(2 files\) with the key sha256:[0-9a-f]{16}; signature SHA-256 [0-9a-f]{64}\n$/);
    const manifest = fs.readFileSync(path.join(dir, 'out', manifestFileName('1.0.0-rc.7')));
    const signature = fs.readFileSync(path.join(dir, 'out', signatureFileName('1.0.0-rc.7')));
    const verified = verifyManifest(manifest, signature, [{ id: 'owner', publicKey }]);
    expect(verified).toMatchObject({ ok: true, keyId: 'owner' });
    expect(verified.ok && verified.manifest.files).toEqual([
      { name: releaseFileName('1.0.0-rc.7', 'linux-appimage'), sha256: sha(image), size: image.length },
      { name: releaseFileName('1.0.0-rc.7', 'windows-installer'), sha256: sha(exe), size: exe.length },
    ]);
    const changed = Buffer.from(manifest.toString().replace(sha(exe), sha(Buffer.from('another'))));
    expect(verifyManifest(changed, signature, [{ id: 'owner', publicKey }])).toMatchObject({ ok: false });
  });

  it('signs a release with exactly the files release_draft.py requires, and every installation finds its own (review R7-3-01)', () => {
    // The ten names, read from the tool that makes the draft, so that a change there is seen here.
    const draft = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'release_draft.py'), 'utf8');
    const body = /def expected\(version: str\)[\s\S]*?return \{([\s\S]*?)\n {4}\}/.exec(draft)![1]!;
    const names = [...body.matchAll(/(f?)"([^"]+)"/g)].map((m) => (m[1] ? m[2]!.replace('{base}', 'ResearchBase-1.0.0-rc.7') : m[2]!));
    expect(names).toHaveLength(10);
    expect(names).toEqual(expect.arrayContaining(['server.mjs', 'server-THIRD_PARTY_NOTICES.txt', ...Object.values(TARGET_SUFFIX).map((s) => `ResearchBase-1.0.0-rc.7-${s}`)]));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-sign-'));
    dirs.push(dir);
    const script = path.join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'public', 'sign_release.mjs');
    const node = (args: string[], env: Record<string, string> = {}) => execFileSync(process.execPath, [script, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
    const publicKey = /public key (\S+),/.exec(node(['keygen', '--out', path.join(dir, 'key.pem')]))![1]!;
    const bytes = (n: string) => Buffer.from(`the bytes of ${n}`);
    const all = [...names, 'SHA256SUMS.txt', 'tutorial-00-overview.mp4'];
    fs.writeFileSync(path.join(dir, 'record.txt'), ['# The release v1.0.0-rc.7, as GitHub shows it', `tag commit: ${'d'.repeat(40)}`, `notes SHA-256: ${'e'.repeat(64)}`, 'update manifest: not signed yet', 'files (SHA-256, bytes, name):',
      ...all.sort().map((n) => `${sha(bytes(n))}  ${bytes(n).length}  ${n}`), ''].join('\n'));
    expect(node(['sign', '--record', path.join(dir, 'record.txt'), '--out', path.join(dir, 'out')], { RB_RELEASE_SIGNING_KEY: path.join(dir, 'key.pem') })).toMatch(/\(8 files\)/);
    const verified = verifyManifest(fs.readFileSync(path.join(dir, 'out', manifestFileName('1.0.0-rc.7'))), fs.readFileSync(path.join(dir, 'out', signatureFileName('1.0.0-rc.7'))), [{ id: 'owner', publicKey }]);
    if (!verified.ok) throw new Error(verified.why);
    expect(verified.manifest.files.map((f) => f.name)).not.toContain('server.mjs');
    for (const target of Object.keys(TARGET_SUFFIX) as UpdateTarget[]) {
      const name = releaseFileName('1.0.0-rc.7', target);
      expect(checkOffered(verified.manifest, { tag: 'v1.0.0-rc.7', version: '1.0.0-rc.7' }, '1.0.0-rc.6', target)).toEqual({ ok: true, file: { name, sha256: sha(bytes(name)), size: bytes(name).length } });
    }
    // Any other file that is not a package of the version is still a refusal: nothing is signed.
    fs.appendFileSync(path.join(dir, 'record.txt'), `${'c'.repeat(64)}  3  notes.txt\n`);
    expect(() => node(['sign', '--record', path.join(dir, 'record.txt'), '--out', path.join(dir, 'out2')], { RB_RELEASE_SIGNING_KEY: path.join(dir, 'key.pem') })).toThrow(/notes\.txt is not a file of 1\.0\.0-rc\.7/);
    expect(fs.existsSync(path.join(dir, 'out2'))).toBe(false);
  });

  it('reads the keys file the way sign_release.mjs does: the same keys as UPDATE_KEYS, comments left out (review R7-3-06)', async () => {
    const { keysIn } = (await import(path.join(import.meta.dirname, '..', '..', '..', '..', 'tools', 'public', 'sign_release.mjs'))) as { keysIn: (t: string) => UpdateKey[] };
    const { UPDATE_KEYS } = await import('./updateKeys');
    expect(keysIn(fs.readFileSync(path.join(import.meta.dirname, 'updateKeys.ts'), 'utf8'))).toEqual(UPDATE_KEYS.map((k) => ({ id: k.id, publicKey: k.publicKey })));
    const key = `${'A'.repeat(42)}A=`;
    const list = (inner: string) => `export const UPDATE_KEYS: readonly UpdateKey[] = [\n${inner}\n];\n`;
    expect(keysIn(list(`  { id: 'a', publicKey: '${key}' },\n  // { id: 'old', publicKey: '${key}' },\n  /* { id: 'older', publicKey: '${key}' } */`))).toEqual([{ id: 'a', publicKey: key }]);
    expect(keysIn(list(`  { id: "a", publicKey: "${key}" },`))).toEqual([{ id: 'a', publicKey: key }]);
    expect(() => keysIn(list(`  { publicKey: '${key}', id: 'a' },`))).toThrow(/a form this tool does not read/);
    // Review R7-3b-02: a key in a trailing comment; a commented-out declaration above the real one; a key the
    // application would not accept; two keys of one id.
    expect(keysIn(list(`  { id: 'a', publicKey: '${key}' }, // { id: 'old', publicKey: '${key}' }`))).toEqual([{ id: 'a', publicKey: key }]);
    expect(keysIn(`// export const UPDATE_KEYS: readonly UpdateKey[] = [{ id: 'old', publicKey: '${key}' }];\n${list(`  { id: 'a', publicKey: '${key}' },`)}`)).toEqual([{ id: 'a', publicKey: key }]);
    expect(() => keysIn(list('') + list(''))).toThrow(/more than once/);
    const loose = `${'A'.repeat(42)}B=`;
    expect(publicKeyOf(loose)).toBeNull();
    expect(() => keysIn(list(`  { id: 'a', publicKey: '${loose}' },`))).toThrow(/not a canonical Ed25519 public key/);
    expect(() => keysIn(list(`  { id: 'a', publicKey: '${key}' },\n  { id: 'a', publicKey: '${key}' },`))).toThrow(/two keys alike/);
    // A key whose base64 holds // inside its quotes is read whole.
    const slashes = Buffer.alloc(32, 0xff).toString('base64');
    expect(slashes).toContain('//');
    expect(keysIn(list(`  { id: 'a', publicKey: '${slashes}' },`))).toEqual([{ id: 'a', publicKey: slashes }]);
  });

  it('carries only keys the application accepts, each id once (review R7-3b-02)', async () => {
    const { UPDATE_KEYS } = await import('./updateKeys');
    for (const k of UPDATE_KEYS) expect(publicKeyOf(k.publicKey), k.id).not.toBeNull();
    expect(new Set(UPDATE_KEYS.map((k) => k.id)).size).toBe(UPDATE_KEYS.length);
  });

  const good = { tag: 'v1.0.0-rc.7', version: '1.0.0-rc.7', files: [{ name: 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage', sha256: 'a'.repeat(64), size: 10 }] };
  const read = (x: unknown) => parseManifest(Buffer.from(JSON.stringify(x)));
  it('accepts exactly its three fields, and refuses anything else', () => {
    expect(read(good)).toEqual(good);
    const bad: unknown[] = [
      { ...good, extra: 1 },
      { ...good, tag: 'v1.0.0-rc.8' },
      { ...good, version: 'v1.0.0-rc.7', tag: 'vv1.0.0-rc.7' },
      { ...good, files: [] },
      { ...good, files: [{ ...good.files[0], name: 'ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage' }] },
      { ...good, files: [{ ...good.files[0], name: 'ResearchBase-1.0.0-rc.7-../x' }] },
      { ...good, files: [good.files[0], good.files[0]] },
      { ...good, files: [{ ...good.files[0], sha256: 'A'.repeat(64) }] },
      { ...good, files: [{ ...good.files[0], size: 0 }] },
      { ...good, files: [{ ...good.files[0], size: 1.5 }] },
      { ...good, files: [{ ...good.files[0], extra: true }] },
      [good],
      null,
    ];
    for (const b of bad) expect([b, 'problem' in (read(b) as object)]).toEqual([b, true]);
    expect(parseManifest(new Uint8Array([0xff, 0xfe]))).toHaveProperty('problem');
  });
  it('checks the signature before reading what it says', () => {
    const bytes = Buffer.from(JSON.stringify(good));
    const sig = Buffer.from(sign(null, bytes, owner.privateKey).toString('base64'));
    expect(verifyManifest(bytes, sig, KEYS)).toMatchObject({ ok: true, keyId: 'owner' });
    expect(verifyManifest(bytes, Buffer.from('not base64 at all'), KEYS)).toMatchObject({ ok: false });
    expect(verifyManifest(bytes, sig, [{ id: 'broken', publicKey: 'AAAA' }])).toMatchObject({ ok: false });
    const unsigned = Buffer.from(JSON.stringify({ ...good, extra: 1 }));
    expect(verifyManifest(unsigned, Buffer.from(sign(null, unsigned, owner.privateKey).toString('base64')), KEYS)).toMatchObject({ ok: false, why: expect.stringMatching(/was signed, but/) });
  });
});

describe('the updater in the core (ADR 0064 §6 and §9.5, TC-UPD-01, TC-UPD-04)', () => {
  let tick = 0;
  const clock = () => new Date(Date.UTC(2027, 0, 1, 10, 0, tick++)).toISOString();
  const opened: LocalCore[] = [];
  afterEach(() => { for (const c of opened.splice(0)) c.close(); });
  const open = async (dataDir: string, install?: (r: InstallRequest) => Promise<InstallAnswer>, previous?: UpdateView['said']) => {
    const c = await LocalCore.open({ dataDir, now: clock, appVersion: '1.0.0-rc.6', network: { fetch: (u, i) => fetch(u, i as RequestInit) }, update: { target: 'linux-appimage', place: place(), keys: KEYS, ...(install ? { install } : {}), ...(previous ? { previous } : {}) } });
    opened.push(c);
    return c;
  };

  it('checks, downloads, backs every database up and only then hands the checked file to the main process', async () => {
    list([release('1.0.0-rc.7', { notes: 'rc.7 notes' })]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    const asked: InstallRequest[] = [];
    const core = await open(dir, async (r) => { asked.push(r); });
    await core.importPdf(syntheticPdf([['Kept through the update', 'A synthetic page.']], { title: 'Kept through the update' }), 'Kept.pdf');
    const titles = (c: LocalCore) => c.getSnapshot().works.map((w) => w.work.title);
    const before = titles(core);
    expect(before).toHaveLength(1);
    expect(core.getSnapshot().update).toMatchObject({ running: '1.0.0-rc.6', channel: 'prerelease', chosen: null, auto: false, offer: null, keys: true });
    await expect(core.updateInstall()).rejects.toThrow(/no downloaded update/);
    expect((await core.updateCheck()).offer).toEqual({ version: '1.0.0-rc.7', notes: 'rc.7 notes', fileName: 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage', size: 'AppImage of 1.0.0-rc.7'.length, ready: false });
    expect(core.getSnapshot().update?.lastCheck).not.toBeNull();
    expect((await core.updateDownload()).offer?.ready).toBe(true);
    const v = await core.updateInstall();
    expect(v.said).toMatchObject({ kind: 'started', text: expect.stringMatching(/^Installing ResearchBase 1\.0\.0-rc\.7\. ResearchBase closes and starts again when it is done\. A backup made before it is at .*backup-2027-/) });
    expect(asked).toEqual([{ path: path.join(dir, 'updates', 'ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage'), target: 'linux-appimage', sha256: sha(Buffer.from('AppImage of 1.0.0-rc.7')), size: 22, version: '1.0.0-rc.7' }]);
    // The backup is one an earlier version restores: the library, app.db and the PDF, the PDF linked, not copied.
    // Named as every backup, so that the restore of the version before lists it; update.json says which update it came before.
    const name = fs.readdirSync(path.join(dir, 'backups')).find((n) => fs.existsSync(path.join(dir, 'backups', n, 'update.json')))!;
    expect(name).toMatch(/^backup-/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'backups', name, 'update.json'), 'utf8'))).toMatchObject({ before: '1.0.0-rc.7', from: '1.0.0-rc.6' });
    const { summary, entries } = readManifest(path.join(dir, 'backups', name), name);
    expect(summary.files).toBe(1);
    const file = entries.find((e) => e.path.startsWith('files/'))!;
    expect(fs.statSync(path.join(dir, 'backups', name, file.path)).ino).toBe(fs.statSync(path.join(dir, 'workspaces', fs.readdirSync(path.join(dir, 'workspaces'))[0]!, 'files', file.path.slice(6, 8), file.path.slice(6))).ino);
    core.close();
    opened.length = 0;
    stageRestore(dir, name, clock());
    expect(await applyPendingRestore(dir, clock())).toMatchObject({ restored: { files: 1 } });
    const again = await LocalCore.open({ dataDir: dir, now: clock });
    opened.push(again);
    expect(titles(again)).toEqual(before);
  });

  it('says what failed and installs nothing when the main process cannot start it; follows the chosen channel', async () => {
    list([release('1.0.0-rc.7')]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    let failure = 'The installer could not be started. Nothing was installed.';
    const core = await open(dir, async () => { throw new Error(failure); });
    await core.updateCheck();
    await core.updateDownload();
    expect((await core.updateInstall()).said).toMatchObject({ kind: 'failed', text: expect.stringMatching(/^The installer could not be started\. Nothing was installed\. The backup made before it is at /) });
    // A failure whose outcome is not known is not said to have installed nothing (review R7-4-09).
    failure = 'The package system could not finish installing the update.';
    const said = (await core.updateInstall()).said;
    expect(said?.text).toMatch(/^The package system could not finish installing the update\. The backup made before it is at /);
    expect(said?.text).not.toMatch(/Nothing was installed/);
    await core.updateSettings({ updates: { channel: 'stable', auto: false } });
    expect(await core.updateCheck()).toMatchObject({ channel: 'stable', chosen: 'stable', offer: null, said: { kind: 'current', text: 'ResearchBase 1.0.0-rc.6 is the newest version in the stable channel.' } });
  });

  it('says where the person finishes it themselves, and how the update before this start ended', async () => {
    list([release('1.0.0-rc.7')]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    const core = await open(dir, async () => ({ guide: 'Drag it into Applications.' }), { kind: 'failed', text: 'The update to 1.0.0-rc.7 did not take place.' });
    expect(core.getSnapshot().update?.said).toEqual({ kind: 'failed', text: 'The update to 1.0.0-rc.7 did not take place.' });
    await core.updateCheck();
    await core.updateDownload();
    expect((await core.updateInstall()).said).toMatchObject({ kind: 'guided', text: expect.stringMatching(/^Drag it into Applications\. A backup made before it is at .*backup-2027-/) });
  });

  it('copies each group’s database into the backup before an update, and not the group’s own earlier copies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    const core = await open(dir);
    const made: string[] = [];
    for (const rel of [['groups', 'g1', 'workspace.db'], ['folder-groups', 'f1', 'workspace', 'workspace.db'], ['groups', 'g1', 'backups', 'workspace.db'], ['groups', 'g1', 'backups', 'group-schema3-x.db']]) {
      const f = path.join(dir, ...rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const db = openDatabase(f);
      db.exec(`create table mark(a); insert into mark values ('${rel.join('/')}')`);
      db.close();
      made.push(f);
    }
    const { dir: at } = await core.backupBeforeUpdate('1.0.0-rc.7');
    const copied = fs.readdirSync(path.join(at, 'group-databases'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(path.join(at, 'group-databases'), path.join(f.parentPath, f.name)).split(path.sep).join('/')).sort();
    expect(copied).toEqual(['folder-groups/f1/workspace/workspace.db', 'groups/g1/workspace.db']);
    const db = openDatabase(path.join(at, 'group-databases', 'groups', 'g1', 'workspace.db'));
    expect(db.prepare('select a from mark').get()).toEqual({ a: 'groups/g1/workspace.db' });
    db.close();
  });

  it('tells how the update before this start ended in a notice, which leads to the updates when it failed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    const failed = await open(dir, undefined, { kind: 'failed', text: 'The update to 1.0.0-rc.7 did not take place.' });
    expect(failed.getSnapshot().notices).toEqual([expect.objectContaining({ kind: 'warning', text: 'The update to 1.0.0-rc.7 did not take place.', go: 'updates' })]);
    failed.close();
    opened.length = 0;
    const done = await open(dir, undefined, { kind: 'current', text: 'ResearchBase was updated from 1.0.0-rc.6 to 1.0.0-rc.7.' });
    expect(done.getSnapshot().notices.filter((n) => n.text.startsWith('ResearchBase was updated'))).toEqual([expect.objectContaining({ kind: 'success' })]);
    expect(done.getSnapshot().notices.find((n) => n.text.startsWith('ResearchBase was updated'))?.go).toBeUndefined();
  });

  it('has no updater without one given, and refuses plainly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    const core = await LocalCore.open({ dataDir: dir, now: clock });
    opened.push(core);
    expect(core.getSnapshot().update).toBeUndefined();
    await expect(core.updateCheck()).rejects.toThrow(/has no updater/);
  });
});

describe('automatic checks (ADR 0064 §1, REQ-UPD-01)', () => {
  afterEach(() => { vi.useRealTimers(); });
  /** The service with an updater that answers from a list, no network. */
  const service = (o: { auto: boolean; offers: (string | null)[]; notCopied?: string[] }) => {
    const settings = { channel: null, auto: o.auto };
    let last: string | null = null;
    let told: string | null = null;
    const tells: string[] = [];
    let checks = 0;
    const updater = {
      page: 'https://example.invalid/releases',
      check: async () => {
        const v = o.offers[Math.min(checks++, o.offers.length - 1)];
        if (v === 'later') return { kind: 'later', why: 'GitHub could not be reached. Try again later.', page: 'https://example.invalid/releases' };
        return v ? { kind: 'offer', offer: { version: v, tag: `v${v}`, notes: '', keyId: 'owner', file: { name: `f-${v}`, sha256: 'a'.repeat(64), size: 1 }, asset: { name: `f-${v}`, url: 'https://example.invalid/f', size: 1 } } } : { kind: 'current', running: '1.0.0-rc.6', channel: 'prerelease' };
      },
      download: async (offer: unknown) => ({ kind: 'ready', path: '/updates/f', offer }),
    } as unknown as Updater;
    const s = new UpdateService({
      install: async () => undefined,
      updater, running: '1.0.0-rc.6', target: 'linux-appimage', keys: true, settings: () => settings,
      lastCheck: () => last, setLastCheck: (at) => { last = at; }, now: () => new Date(Date.now()).toISOString(),
      backup: async () => ({ dir: 'b', notCopied: o.notCopied ?? [] }), changed: () => undefined, log: () => undefined,
      told: () => told, tell: (v) => { told = v; tells.push(v); },
    });
    return { s, settings, tells, checks: () => checks };
  };

  it('says which group’s copy the backup before an update left out (review R7-3b-05)', async () => {
    const { s } = service({ auto: false, offers: ['1.0.0-rc.7'], notCopied: ['groups/g/workspace.db'] });
    await s.check();
    await s.download();
    expect((await s.install()).said?.text).toContain('A backup made before it is at b (without a group’s copy on this computer, which could not be read: groups/g/workspace.db; its group holds it).');
    const plain = service({ auto: false, offers: ['1.0.0-rc.7'] }).s;
    await plain.check();
    await plain.download();
    expect((await plain.install()).said?.text).toMatch(/A backup made before it is at b\.$/);
  });

  it('says whether the last check reached GitHub (review R7-3b-04)', async () => {
    const { s } = service({ auto: false, offers: ['later', '', 'later'] });
    expect(s.view.lastCheckMissed).toBe(false);
    expect((await s.check()).lastCheckMissed).toBe(true);
    expect((await s.check()).lastCheckMissed).toBe(false);
    expect((await s.check()).lastCheckMissed).toBe(true);
  });

  it('checks a few minutes after the start and then once a day, and tells of each new version once', async () => {
    vi.useFakeTimers();
    const { s, tells, checks } = service({ auto: true, offers: ['1.0.0-rc.7', '1.0.0-rc.7', '1.0.0-rc.8'] });
    s.start();
    await vi.advanceTimersByTimeAsync(FIRST_AUTO_CHECK_MS - 1000);
    expect(checks()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect([checks(), tells]).toEqual([1, ['1.0.0-rc.7']]);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect([checks(), tells]).toEqual([2, ['1.0.0-rc.7']]);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect([checks(), tells]).toEqual([3, ['1.0.0-rc.7', '1.0.0-rc.8']]);
    s.stop();
  });

  it('checks nothing when automatic checks are off, and stops when they are turned off', async () => {
    vi.useFakeTimers();
    const off = service({ auto: false, offers: ['1.0.0-rc.7'] });
    off.s.start();
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);
    expect(off.checks()).toBe(0);
    const on = service({ auto: true, offers: ['1.0.0-rc.7'] });
    on.s.start();
    on.settings.auto = false;
    on.s.start();
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);
    expect(on.checks()).toBe(0);
  });

  it('turning them on in the settings starts them at once, in a whole core', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-update-core-'));
    dirs.push(dir);
    const core = await LocalCore.open({ dataDir: dir, appVersion: '1.0.0-rc.6', network: { fetch: (u, i) => fetch(u, i as RequestInit) }, update: { target: 'linux-appimage', place: place(), keys: KEYS } });
    try {
      const started = vi.spyOn(UpdateService.prototype, 'start');
      await core.updateSettings({ updates: { channel: null, auto: true } });
      expect(started).toHaveBeenCalledTimes(1);
      expect(core.getSnapshot().update?.auto).toBe(true);
      started.mockRestore();
    } finally {
      core.close();
    }
  });
});
