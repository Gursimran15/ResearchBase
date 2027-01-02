/// <reference types="node" />
// The rehearsal of an update on an installed package (ADR 0064 §9.6, REQ-UPD-03 and 05, TC-UPD-03; the plan's UP-7 and UP-8). A rehearsal build
// (version 0.0.0-rehearsal, with a test key and the port of a stand-in compiled in; electron/package.mjs)
// has been installed as a person installs it. Here it makes a library, updates itself through its own window to this
// run's real release files, signed for the rehearsal with the test key, and the library is checked in the new version.
//
//   RB_REHEARSAL_EXE          the installed rehearsal build's program (its test variant, which the driver can reach)
//   RB_REHEARSAL_FILES        the folder of this run's release files, as the release run made them
//   RB_REHEARSAL_SIGNING_KEY  the test key's private half (PEM), made for this run only
//   RB_REHEARSAL_PORT         the port compiled into the rehearsal build
//   RB_REHEARSAL_UNTIL        `installed` (the default): install, start the new version and check the library; only on
//                             GitHub's runners (CI=true), never on a person's computer. `downloaded`: stop once the
//                             checked file is downloaded, as a run on a developer's computer does.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createPrivateKey } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { releaseFileName, type UpdateTarget } from '../../../../packages/domain/src/update/version';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { dataRoot } from '../../electron/paths';
import { launch, removeDir, tempDataAtHome } from './launch';
import { releaseStandIn, signedRelease, type ReleaseStandIn, type Served } from './updateStandIn';

const EXE = process.env.RB_REHEARSAL_EXE;
const FILES = process.env.RB_REHEARSAL_FILES;
const UNTIL = process.env.RB_REHEARSAL_UNTIL ?? 'installed';
const TITLE = 'Kept across the update';

test.skip(!EXE || !FILES, 'a rehearsal needs an installed rehearsal build and the run’s release files (RB_REHEARSAL_EXE, RB_REHEARSAL_FILES)');
test.setTimeout(15 * 60_000);

let dataDir = '';
let app: ElectronApplication | null = null;
let page: Page;
let server: ReleaseStandIn | null = null;
test.afterEach(async ({}, info) => {
  // A failed rehearsal keeps the program's log with its results (review R7-6e-04): synthetic data, a throwaway machine.
  const log = dataDir ? path.join(dataDir, 'logs', 'researchbase.log') : '';
  if (info.status !== info.expectedStatus && log && fs.existsSync(log)) fs.copyFileSync(log, info.outputPath('researchbase.log'));
  await app?.close().catch(() => {});
  await server?.close();
  if (dataDir) removeDir(dataDir);
});

/**
 * The release's version, from its packages' names, and every file of the run's folder but the rehearsal's: the server's
 * files and the sums too, as a release carries them, signed as the owner's tool signs them (review R7-3-01).
 */
function releaseFiles(): { version: string; files: Record<string, Served> } {
  const names = fs.readdirSync(FILES!).filter((n) => fs.statSync(path.join(FILES!, n)).isFile() && !n.includes('rehearsal'));
  const versions = new Set(names.filter((n) => n.startsWith('ResearchBase-')).map((n) => /^ResearchBase-(\d+\.\d+\.\d+(?:-(?:rc|beta|alpha)\.\d+)?)-/.exec(n)?.[1]));
  expect([...versions], 'the folder holds the files of one version').toHaveLength(1);
  return { version: [...versions][0]!, files: Object.fromEntries(names.map((n) => [n, { path: path.join(FILES!, n) }])) };
}

/** How this system's installed build is installed, and its install button, as the window says them (Updates.tsx). */
function expectedKind(): { target: UpdateTarget; words: string; button: string } {
  if (process.platform === 'win32') {
    return UNTIL === 'installed' ? { target: 'windows-installer', words: 'Windows, installed with the installer', button: 'Install and restart' }
      : { target: 'windows-zip', words: 'Windows, unpacked from the ZIP', button: 'Show the new version…' };
  }
  const mac = { button: 'Open the new version…' };
  if (process.platform === 'darwin') return process.arch === 'arm64' ? { target: 'mac-arm64', words: 'macOS, Apple silicon', ...mac } : { target: 'mac-x64', words: 'macOS, Intel', ...mac };
  return { target: 'linux-appimage', words: 'Linux, the AppImage', button: 'Install and restart' };
}

/** Every file of the library but its databases, with its SHA-256: the PDFs and whatever else it keeps. */
function libraryFiles(): Map<string, string> {
  const data = path.join(dataDir, 'data');
  const app = new DatabaseSync(path.join(data, 'app.db'), { readOnly: true });
  const id = (app.prepare("select id from workspace where kind = 'personal'").get() as { id: string }).id;
  app.close();
  const root = path.join(data, 'workspaces', id);
  const out = new Map<string, string>();
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const p = path.join(e.parentPath, e.name);
    if (!e.isFile() || /\.db(-wal|-shm|-journal)?$/.test(e.name) || path.relative(root, p).split(path.sep).includes('backups')) continue;
    out.set(path.relative(root, p), createHash('sha256').update(fs.readFileSync(p)).digest('hex'));
  }
  return out;
}

/** The settings the library keeps in app.db, and a kept key's entry in the file of secrets (review R7-3-04). */
function keptSettings(): { crossrefMailto: unknown; openalexKey: unknown; secret: unknown } {
  const app = new DatabaseSync(path.join(dataDir, 'data', 'app.db'), { readOnly: true });
  try {
    const s = JSON.parse((app.prepare("select value from setting where key = 'settings'").get() as { value: string }).value) as { crossrefMailto?: string; discoveryKeys?: { openalex?: boolean } };
    // The vault's file: { v: 1, items: { <name>: <encrypted, in base64> } } (electron/secretVault.ts).
    const secrets = JSON.parse(fs.readFileSync(path.join(dataDir, 'secrets.json'), 'utf8')) as { v?: number; items?: Record<string, unknown> };
    return { crossrefMailto: s.crossrefMailto, openalexKey: s.discoveryKeys?.openalex, secret: secrets.v === 1 ? secrets.items?.['discovery-key:openalex'] : undefined };
  } finally {
    app.close();
  }
}

function titles(): string[] {
  const data = path.join(dataDir, 'data');
  const app = new DatabaseSync(path.join(data, 'app.db'), { readOnly: true });
  const id = (app.prepare("select id from workspace where kind = 'personal'").get() as { id: string }).id;
  app.close();
  const db = new DatabaseSync(path.join(data, 'workspaces', id, 'workspace.db'), { readOnly: true });
  try {
    return (db.prepare('select title from work_fts').all() as { title: string }[]).map((r) => r.title);
  } finally {
    db.close();
  }
}

const logText = () => {
  const f = path.join(dataDir, 'logs', 'researchbase.log');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
};

/** Waits until the log says `text`, after the last line that says `after` where given. */
async function waitForLog(text: string, ms: number, after?: string): Promise<void> {
  const until = Date.now() + ms;
  const since = () => (after ? logText().slice(Math.max(0, logText().lastIndexOf(after))) : logText());
  while (!since().includes(text)) {
    if (Date.now() > until) throw new Error(`the log never said “${text}”; its end:\n${logText().slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * Stops the new version, which the driver cannot reach (a release build), by its program's own name: only on GitHub's
 * runner. Never by a pattern on whole command lines: the runner's checkout is in a folder named ResearchBase, so this
 * test's own runner would match it (review R7-6e-01). On Linux the program is `researchbase` (its mount's or unpacked
 * folder's file), on macOS `ResearchBase`; the AppImage's runtime, which holds the mount, is left to end by itself.
 */
function stopNewVersion(): void {
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/F', '/T', '/IM', 'ResearchBase.exe'], { stdio: 'ignore' });
    return;
  }
  const name = process.platform === 'darwin' ? 'ResearchBase' : 'researchbase';
  let found = '';
  try { found = execFileSync('pgrep', ['-x', '-l', name], { encoding: 'utf8' }); } catch { /* none found: pkill says so */ }
  console.log(`stopping the new version, the processes named ${name}:\n${found}`);
  execFileSync('pkill', ['-x', name], { stdio: 'ignore' });
}

test('an installed rehearsal build updates itself through its window to this run’s release, and the library is kept', async () => {
  if (UNTIL === 'installed' && process.env.CI !== 'true') throw new Error('installing is rehearsed only on GitHub’s runners (CI=true); on this computer set RB_REHEARSAL_UNTIL=downloaded');
  const { version, files } = releaseFiles();
  const kind = expectedKind();
  const key = createPrivateKey(fs.readFileSync(process.env.RB_REHEARSAL_SIGNING_KEY!));
  server = await releaseStandIn({ version, port: Number(process.env.RB_REHEARSAL_PORT), notes: `The rehearsal of ${version}.`, files: () => signedRelease(version, files, key) });

  // Installed, it keeps its data where a person's installation does (the runner's is new), so the new version, however
  // the installer starts it, opens the same library. A run on a developer's computer uses a folder of its own.
  if (UNTIL === 'installed') {
    const { RB_DATA_DIR: _, ...env } = process.env;
    dataDir = dataRoot(env);
    if (fs.existsSync(dataDir)) throw new Error(`${dataDir} exists already: the rehearsal starts from no library`);
  } else dataDir = tempDataAtHome();
  ({ app, page } = await launch(dataDir, {}, EXE));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const pdf = path.join(dataDir, `${TITLE}.pdf`);
  fs.writeFileSync(pdf, syntheticPdf([[TITLE, 'A paper the update must keep.']], { title: TITLE }));
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import PDFs…' }).click();
  await page.getByTestId('import-input').setInputFiles(pdf);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect(page.getByRole('row').filter({ hasText: TITLE }).first()).toBeVisible({ timeout: 30_000 });
  // A changed setting and a kept key (encrypted by the system's protection), read again after the update (UP-8).
  const call = async (m: string, a: unknown[]) => {
    const r = await page!.evaluate(async ([mm, aa]) => (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ error?: { message: string } }> } }).rb.call(mm as string, aa as unknown[]), [m, a] as const);
    expect(r.error, `${m}: ${r.error?.message}`).toBeUndefined();
  };
  await call('setCrossrefMailto', ['reader@example.org']);
  await call('setDiscoveryKey', ['openalex', 'synthetic-openalex-key-of-a-rehearsal-01']);

  await page.keyboard.press('F1');
  await page.getByTestId('help-screen').getByRole('button', { name: 'Check for updates' }).click();
  const updates = page.getByTestId('updates');
  await expect(updates.getByTestId('update-rehearsal')).toBeVisible();
  await expect(updates).toContainText(kind.words);
  await expect(updates).toContainText('ResearchBase 0.0.0-rehearsal');
  const running = '0.0.0-rehearsal';
  await updates.getByRole('button', { name: 'Check for updates' }).click();
  const offer = page.getByTestId('update-offer');
  await expect(offer.getByRole('heading', { name: `ResearchBase ${version} is available` })).toBeVisible({ timeout: 60_000 });
  await offer.getByRole('button', { name: /^Download/ }).click();
  const name = releaseFileName(version, kind.target);
  const install = offer.getByRole('button', { name: kind.button, exact: true });
  // Ready when the install button shows; otherwise the last thing the window said is what the failure reports.
  await expect.poll(async () => ((await install.isVisible()) ? 'ready' : ((await page.getByTestId('update-said').textContent().catch(() => null)) ?? 'downloading')),
    { timeout: 10 * 60_000, intervals: [1000] }).toBe('ready');
  expect(createHash('sha256').update(fs.readFileSync(path.join(dataDir, 'data', 'updates', name))).digest('hex'))
    .toBe(createHash('sha256').update(fs.readFileSync(path.join(FILES!, name))).digest('hex'));
  if (UNTIL === 'downloaded') return;

  await expect.poll(() => titles()).toContain(TITLE);
  const before = libraryFiles();
  expect(before.size, 'the library keeps the imported PDF').toBeGreaterThan(0);
  const settingsBefore = keptSettings();
  expect(settingsBefore).toMatchObject({ crossrefMailto: 'reader@example.org', openalexKey: true });
  expect(settingsBefore.secret, 'the key is kept in the file of secrets (the runner’s system protects it)').toBeTruthy();
  const closed = new Promise<void>((r) => app!.process().once('exit', () => r()));
  // The running AppImage, before it is replaced: what .previous must be afterwards.
  const previous = kind.target === 'linux-appimage' ? createHash('sha256').update(fs.readFileSync(EXE!)).digest('hex') : null;
  await install.click();

  if (kind.target === 'windows-installer') {
    // The application closes, the installer replaces it without an uninstall by hand, and starts the new version.
    await closed;
    app = null;
    await waitForLog(`startup: ResearchBase ${version} (windows-installer)`, 5 * 60_000);
    await waitForLog(`update: ResearchBase was updated from ${running} to ${version}.`, 60_000);
  } else if (kind.target === 'mac-arm64' || kind.target === 'mac-x64') {
    // A guided install: the window says what to do, and the test does it as a person would.
    await expect(page.getByTestId('update-said')).toContainText('A backup made before it is at');
    await app.close();
    app = null;
    const bundle = EXE!.replace(/\/Contents\/MacOS\/[^/]+$/, '');
    const dmg = path.join(dataDir, 'data', 'updates', name);
    // The window opened the disk image already; attaching it again answers with where it is mounted.
    const plist = execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-plist', dmg], { encoding: 'utf8' });
    const mount = /<key>mount-point<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
    if (!mount) throw new Error('the disk image was not mounted');
    try {
      fs.rmSync(bundle, { recursive: true, force: true });
      execFileSync('ditto', [path.join(mount, 'ResearchBase.app'), bundle]);
    } finally {
      execFileSync('hdiutil', ['detach', mount], { stdio: 'ignore' });
    }
    const { RB_DATA_DIR: _, ...env } = process.env;
    spawn(EXE!, [], { detached: true, stdio: 'ignore', env }).unref();
    await waitForLog(`startup: ResearchBase ${version} (${kind.target})`, 3 * 60_000);
  } else if (kind.target === 'linux-appimage') {
    // The AppImage takes the new one's place under its own name, keeps itself as .previous, and starts the new one.
    await closed;
    app = null;
    await waitForLog(`startup: ResearchBase ${version} (linux-appimage)`, 3 * 60_000);
    await waitForLog(`update: ResearchBase was updated from ${running} to ${version}.`, 60_000);
    expect(createHash('sha256').update(fs.readFileSync(EXE!)).digest('hex'), 'the AppImage is now the release’s').toBe(createHash('sha256').update(fs.readFileSync(path.join(FILES!, name))).digest('hex'));
    expect(createHash('sha256').update(fs.readFileSync(`${EXE!}.previous`)).digest('hex'), 'the old AppImage is kept beside it').toBe(previous);
  } else {
    throw new Error(`the rehearsal of ${kind.target} is not written yet`);
  }
  // The new version has opened the library (and migrated it if it needed to) before it is stopped.
  await waitForLog('startup: shell shown', 2 * 60_000, `startup: ResearchBase ${version}`);
  stopNewVersion();
  await new Promise((r) => setTimeout(r, 3000));
  expect(titles()).toContain(TITLE);
  const after = libraryFiles();
  for (const [file, digest] of before) expect(after.get(file), `${file} is kept unchanged`).toBe(digest);
  // The setting and the kept key's entry are there as before. Whether the new version can decrypt the key is not shown
  // here (the release build cannot be driven): recorded as not verified (ADR 0064 §9.6).
  expect(keptSettings()).toEqual(settingsBefore);
  const backups = fs.readdirSync(path.join(dataDir, 'data', 'backups')).filter((n) => fs.existsSync(path.join(dataDir, 'data', 'backups', n, 'update.json')));
  expect(backups, 'a backup was made before the update').toHaveLength(1);
});
