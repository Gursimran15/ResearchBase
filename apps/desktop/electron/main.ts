// ResearchBase main process (D-49, ADR 0008): windows, security policy and port brokering only. No database, file
// or network work happens here; the core runs in a utility process and talks to each window over its own port.
import { app, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, protocol, safeStorage, screen, session, shell, utilityProcess, type MenuItemConstructorOptions, type OpenDialogOptions, type Session, type UtilityProcess, type WebContents } from 'electron';
import fs from 'node:fs';
import inspector from 'node:inspector';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataRoot, looksCloudSynced } from './paths';
import { LogFile } from './logFile';
import { answerHost, type FolderPurpose, type HostRequest } from './hostRequests';
import { SecretVault } from './secretVault';
import { DeviceKeys } from './deviceKeys';
import { FolderKeys } from './folderKeys';
import { fitWindow } from './windowSize';
import { spawn, spawnSync } from 'node:child_process';
import { TARGET_SUFFIX, type UpdateTarget } from '@researchbase/domain/update/version';
import { checkDownloaded, fileDigest, installDeb, installKindOf, MAC_GUIDE, readMarker, replaceAppImage, UpdateInstallError, WINDOWS_INSTALLER_ARGS, writeMarker, ZIP_GUIDE, type InstallAsk, type RunResult } from './updateInstall';
import { addToMenu, followMovedAppImage, menuPlaces, menuState, removeFromMenu } from './linuxMenu';
import { appImageRestart, relaunchArgs, sandboxOff, sandboxQuestion } from './sandboxNotice';
import { PUBLIC_REPOSITORY } from '@researchbase/core/update/releases';
import os from 'node:os';

const ORIGIN = 'app://rb';
const PARTITION = 'rb-ui'; // no "persist:" prefix: the renderer session lives in memory only
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm', '.map': 'application/json',
};
/** PDF.js's resources (character maps, standard fonts, decoders), served under app://rb/pdfjs/ for the reader. */
const PDFJS_MIME: Record<string, string> = { '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.js': 'text/javascript; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

app.setName('ResearchBase');

// Release build: no remote debugging (SECURITY.md, review M1-05). The release and test builds share one archive; only
// the test build's binary lets the Node inspector start (EnableNodeCliInspectArguments), which Playwright needs
// together with the remote-debugging port. A packaged start with a debugging switch and no inspector is refused.
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'];
if (app.isPackaged && !inspector.url() && DEBUG_SWITCHES.some((s) => app.commandLine.hasSwitch(s))) {
  for (const s of DEBUG_SWITCHES) app.commandLine.removeSwitch(s);
  process.stderr.write('ResearchBase: remote debugging is not available in this build.\n');
  app.exit(2);
}
// K-47: Playwright starts a packaged build without its loader, so the window is made while the driver is still
// connecting; when the window's first page commits as the driver attaches to it, the driver misses that navigation and
// its launch never completes. For a development build the loader holds the ready event until the driver calls
// `__playwright_run()`. With RB_WAIT_FOR_DRIVER=1 (only the tests set it) and the Node inspector listening, which only
// the test build's binary allows, the window is made once the driver has called that function, as the loader does,
// or after DRIVER_WAIT_MS without it, logged. The release build has no inspector, so it never waits.
const DRIVER_WAIT_MS = 20_000;
const driverGate = (() => {
  if (process.env.RB_WAIT_FOR_DRIVER !== '1' || !inspector.url()) return null;
  const g = globalThis as { __playwright_run?: () => unknown };
  if (typeof g.__playwright_run === 'function') return null; // Playwright's loader is present and holds ready itself
  return new Promise<boolean>((resolve) => {
    g.__playwright_run = () => resolve(true);
    setTimeout(() => resolve(false), DRIVER_WAIT_MS).unref();
  });
})();
// WebRTC is not used. Without a proxy, this policy sends no UDP at all, so no address can leak through STUN.
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');

const root = dataRoot();
const logFile = new LogFile(path.join(root, 'logs', 'researchbase.log'), 2 * 2 ** 20);
let startupLogged = false;
/** Appends to the log in the data folder (logFile.ts). */
/**
 * The application the project registered at Microsoft, so that OneDrive needs no identifier from the person (U-30):
 * `microsoft-app.json` beside the bundles, written when the package is made (electron/package.mjs). An unpacked build
 * for tests takes it from `RB_TEST_MICROSOFT_APP` instead. Without either, the person names a registration of their own.
 */
/**
 * A rehearsal build's stand-in and test key (ADR 0064 §9.6): `rehearsal.json` in the archive, written by
 * electron/package.mjs only for the version 0.0.0-rehearsal, which is never published. Protected as the rest of
 * the archive is (the integrity fuse); an unpacked build has none.
 */
const rehearsal = ((): { publicKey: string; port: number } | null => {
  if (!app.isPackaged) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'rehearsal.json'), 'utf8')) as { publicKey?: unknown; port?: unknown };
    const ok = typeof v.publicKey === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(v.publicKey) && Number.isInteger(v.port) && (v.port as number) > 1024 && (v.port as number) < 65536;
    return ok && app.getVersion() === '0.0.0-rehearsal' ? { publicKey: v.publicKey as string, port: v.port as number } : null;
  } catch {
    return null;
  }
})();

function microsoftRegistration(): { clientId: string; tenant: string } | null {
  let text: string | undefined;
  if (!app.isPackaged) text = process.env.RB_TEST_MICROSOFT_APP;
  else {
    try {
      text = fs.readFileSync(path.join(app.getAppPath(), 'microsoft-app.json'), 'utf8');
    } catch {
      return null;
    }
  }
  if (!text) return null;
  try {
    const v = JSON.parse(text) as { clientId?: unknown; tenant?: unknown };
    return typeof v.clientId === 'string' && v.clientId ? { clientId: v.clientId, tenant: typeof v.tenant === 'string' && v.tenant ? v.tenant : 'common' } : null;
  } catch {
    return null;
  }
}

function log(source: string, text: string): void {
  logFile.write(source, text);
  if (!app.isPackaged) process.stderr.write(`[${source}] ${text.endsWith('\n') ? text : `${text}\n`}`);
}
/** Sign-ins to group servers (D-50), beside the data folder and not in it, so no backup or copy of it carries one. */
const protection = {
  // On Linux without a secret service Chromium would only scramble the text with a fixed key: that is no protection.
  available: () => app.isReady() && safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  encrypt: (text: string) => safeStorage.encryptString(text),
  decrypt: (data: Buffer) => safeStorage.decryptString(data),
};
const vault = new SecretVault(path.join(root, 'secrets.json'), protection, (text) => log('main', text));
/** This computer's keys for group servers without a provider (ADR 0052): beside the vault, in a file of their own. */
const deviceKeys = new DeviceKeys(root, protection, (text) => log('main', text));
const folderKeys = new FolderKeys(root, protection, (text) => log('main', text));
app.setPath('userData', path.join(root, 'electron'));
app.setPath('sessionData', path.join(root, 'electron', 'session'));
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // The print session's own scheme (D-63): one report page, served from memory, nothing else (review M20-01).
  { scheme: 'rb-print', privileges: { standard: true, secure: true } },
]);

const uiDir = app.isPackaged ? path.join(__dirname, 'ui') : path.join(__dirname, '..', 'dist');
const pdfjsDir = path.join(__dirname, 'pdfjs');
let core: UtilityProcess | null = null;
let coreReady = false;
let quitting = false;
/** The core was asked to end with the program, and how long it may take. */
let stopping = false;
const STOP_MS = 3_000;
/** The core was stopped to restore a backup and is started again (REQ-GEN-10). */
let restarting = false;
/** Why the core cannot serve the interface; kept here and shown again on every page load (review M1-04). */
type FatalReason = 'self-check' | 'newer-schema' | 'migration' | 'open-failed' | 'core-stopped';
let fatal: { reason: FatalReason; message: string } | null = null;
let extractor: UtilityProcess | null = null;
const windows = new Set<BrowserWindow>();
/** Windows whose page has loaded but has no port yet, because the core was not ready. */
const waiting = new Set<BrowserWindow>();
const stats = { blockedRequests: [] as string[], blockedNavigations: 0, deniedWindows: 0, deniedPermissions: [] as string[], coreExits: [] as number[], coreRestarts: 0, extractorStarts: 0, updateInstalls: [] as { target: string; file: string }[], coreGiven: null as null | { servicesPort: boolean; updateTestKey: boolean; updateTarget: string | null }, downloads: [] as { name: string; state: string }[], printLoaded: [] as string[], printed: [] as { pages: number; bytes: number }[] };
(globalThis as { __rbStats?: typeof stats }).__rbStats = stats;

/**
 * How this copy was installed (ADR 0064 §9.7), and how the update before this start ended. An unpacked build for tests
 * may be given a kind (RB_TEST_UPDATE_TARGET); it then only records what it would install (`stats.updateInstalls`).
 */
/**
 * This version of ResearchBase. An unpacked build is started from `dist-electron/`, where Electron reports its own version;
 * it takes the application's from its package.json instead.
 */
const appVersion = app.isPackaged ? app.getVersion() : ((): string => {
  try {
    return String((JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version?: unknown }).version ?? app.getVersion());
  } catch {
    return app.getVersion();
  }
})();
const testUpdateTarget = !app.isPackaged && process.env.RB_TEST_UPDATE_TARGET && process.env.RB_TEST_UPDATE_TARGET in TARGET_SUFFIX ? (process.env.RB_TEST_UPDATE_TARGET as UpdateTarget) : null;
const updateTarget: UpdateTarget | null = testUpdateTarget ?? installKindOf({ packaged: app.isPackaged, platform: process.platform, arch: process.arch, execPath: process.execPath, env: process.env, exists: (p) => fs.existsSync(p) });
const updateMarker = path.join(root, 'data', 'update-started.json');
/** A public key to check updates with in tests of an unpacked build; a packaged build takes its keys from the build only (§9.2). */
const testUpdateKey = rehearsal?.publicKey ?? (!app.isPackaged && /^[A-Za-z0-9+/]{43}=$/.test(process.env.RB_TEST_UPDATE_KEY ?? '') ? process.env.RB_TEST_UPDATE_KEY! : null);
/** How the last update ended, read once this start holds the single-instance lock (review R7-3-09). */
let updatePrevious: ReturnType<typeof readMarker> = null;
// Which version started, and how the last update ended: in the log, where a person or the rehearsal (§9.6) reads them.
log('main', `startup: ResearchBase ${appVersion}${updateTarget ? ` (${updateTarget})` : ''}${rehearsal ? ', a REHEARSAL build' : ''}`);
/** A checked Windows installer, started once the core has stopped (§9.7). */
let pendingInstaller: { file: string; sha256: string } | null = null;

/** Installs a downloaded update that the core checked (§9.4): checked again here, then started or shown. */
async function installUpdate(ask: InstallAsk): Promise<string | null> {
  const file = await checkDownloaded(ask, { dir: path.join(root, 'data', 'updates'), target: updateTarget });
  const guide = ask.target === 'mac-arm64' || ask.target === 'mac-x64' ? MAC_GUIDE : ask.target === 'windows-zip' ? ZIP_GUIDE : null;
  if (testUpdateTarget) {
    stats.updateInstalls.push({ target: ask.target, file: path.basename(file) });
    return guide;
  }
  // The note the next start reads. Written only once the update is done or handed over; if it cannot be written, the
  // update still goes on and the next start only cannot say how it ended: never said as "nothing was installed" (review R7-4b-07).
  const marker = () => {
    try {
      writeMarker(updateMarker, { version: ask.version, from: appVersion, at: new Date().toISOString() });
    } catch (e) {
      log('main', `update: the note of this update could not be written (${(e as Error).message}); the next start cannot say how it ended`);
    }
  };
  const quitSoon = () => setTimeout(() => { quitting = true; app.quit(); }, 300);
  switch (ask.target) {
    case 'windows-installer':
      marker();
      pendingInstaller = { file, sha256: ask.sha256 };
      quitSoon();
      return null;
    case 'linux-appimage': {
      const running = process.env.APPIMAGE!;
      await replaceAppImage(file, running, ask.sha256);
      marker();
      restartAppImage(running);
      quitSoon();
      return null;
    }
    case 'mac-arm64':
    case 'mac-x64':
      if (await shell.openPath(file)) shell.showItemInFolder(file);
      return guide;
    case 'windows-zip':
      shell.showItemInFolder(file);
      return guide;
    case 'linux-deb':
      // The system's authorization prompt, then apt-get as root, while this version still runs; Linux keeps a running
      // program's files until it ends. On success the new version is started in its place (ADR 0064 §9.8).
      await installDeb(file, ask.sha256, async (command, args) => {
        const r = await runProgram(command, args);
        log('main', `update: ${command} ended with ${r.error ? (r.error.code ?? r.error.name) : String(r.code)}${r.output.trim() ? `: ${r.output.trim().split('\n').slice(-1)[0]}` : ''}`);
        return r;
      });
      marker();
      app.relaunch({ args: relaunchArgs(process.argv.slice(1)) });
      quitSoon();
      return null;
  }
  throw new UpdateInstallError('not-installed');
}

/** Starts the AppImage file again once this process has ended (appImageRestart says why not `app.relaunch`). */
function restartAppImage(file: string): void {
  const r = appImageRestart(process.pid, file, process.argv.slice(1));
  try {
    const child = spawn(r.command, r.args, { detached: true, stdio: 'ignore', env: process.env });
    child.on('error', (e: NodeJS.ErrnoException) => log('main', `restart: the AppImage could not be started again (${e.code ?? e.name})`));
    child.unref();
    log('main', 'restart: the AppImage starts again when this process has ended');
  } catch (e) {
    log('main', `restart: the AppImage could not be started again (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** Runs a program to its end, with the last of what it wrote; a failure to start it is its `error`. */
function runProgram(command: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve) => {
    let output = '';
    const take = (b: Buffer) => { output = (output + b.toString('utf8')).slice(-4000); };
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    child.once('error', (error: NodeJS.ErrnoException) => resolve({ code: null, error, output }));
    child.once('close', (code) => resolve({ code, output }));
  });
}

/** The AppImage this start runs from, when it is one (ADR 0065 §3); its menu entry is the person's own. */
const appImageFile = updateTarget === 'linux-appimage' ? process.env.APPIMAGE ?? null : null;
const menuAt = menuPlaces(process.env, os.homedir());
const menuIcons = path.join(process.resourcesPath, 'icons');
/** A file in the data root that says the person declined the offer to add the AppImage to the menu. */
const menuDeclined = path.join(root, 'appimage-menu-declined');

function addAppImageToMenu(win?: BrowserWindow): void {
  if (!appImageFile) return;
  try {
    addToMenu({ places: menuAt, appImage: appImageFile, version: appVersion, iconDir: menuIcons });
    log('main', 'menu: the AppImage was added to the applications menu');
  } catch (e) {
    const opts = { type: 'warning' as const, title: 'ResearchBase', message: 'ResearchBase could not be added to the applications menu.', detail: e instanceof Error ? e.message : String(e) };
    void (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
  }
  setMenu();
}

/** At a start of the AppImage: the entry follows a moved file, and the first start offers to add it (REQ-REL-10). */
async function offerAppImageMenu(win: BrowserWindow): Promise<void> {
  if (!appImageFile) return;
  try {
    if (followMovedAppImage({ places: menuAt, appImage: appImageFile, version: appVersion, iconDir: menuIcons, exists: (p) => fs.existsSync(p) })) log('main', 'menu: the entry now names the AppImage where it was moved');
  } catch (e) {
    log('main', `menu: the entry could not follow the moved AppImage (${e instanceof Error ? e.message : String(e)})`);
  }
  if (menuState(menuAt, appImageFile) !== 'absent' || fs.existsSync(menuDeclined)) return;
  const r = await dialog.showMessageBox(win, {
    type: 'question', title: 'ResearchBase', buttons: ['Add to the menu', 'Not now', 'Do not ask again'], defaultId: 0, cancelId: 1,
    message: 'Add ResearchBase to your applications menu?',
    detail: `The menu will start this AppImage, ${appImageFile}, with its icon. If you move the file, start it once from its new place and the menu follows it. It can be removed from the File menu.`,
  });
  if (r.response === 0) addAppImageToMenu(win);
  else if (r.response === 2) fs.writeFileSync(menuDeclined, '');
}

/**
 * Chromium's sandbox is off at this start (ADR 0065 §6.3): the person is told why, pointed to the .deb, and chooses.
 * Asked before the core and any window start; true to go on.
 */
async function sandboxAllowed(): Promise<boolean> {
  const why = sandboxOff({
    platform: process.platform, packaged: app.isPackaged, argv: process.argv, hasSwitch: (s) => app.commandLine.hasSwitch(s), appImage: !!appImageFile,
    // AppRun's own test, asked only of an AppImage started with the flag.
    userNamespaces: () => spawnSync('unshare', ['-Ur', 'true'], { stdio: 'ignore', timeout: 5000 }).status === 0,
  });
  if (!why) return true;
  const q = sandboxQuestion(why);
  log('main', `startup: Chromium's sandbox is off (${why}); asking the person`);
  const r = await dialog.showMessageBox({ type: 'warning', title: q.title, message: q.message, detail: q.detail, buttons: [...q.buttons], defaultId: 0, cancelId: 2, noLink: true });
  if (r.response === 1) {
    log('main', 'startup: the person chose to start without the sandbox');
    return true;
  }
  if (r.response === 0 && why === 'appimage') await shell.openExternal(`${PUBLIC_REPOSITORY}/releases`);
  if (r.response === 0 && why === 'flag') {
    log('main', 'startup: restarting with the sandbox');
    if (appImageFile) restartAppImage(appImageFile);
    else app.relaunch({ args: relaunchArgs(process.argv.slice(1)) });
    return false;
  }
  log('main', 'startup: not started without the sandbox');
  return false;
}

/** Starts the checked installer detached, after one more check of its digest; the marker says at the next start if it did not. */
async function startInstaller(i: { file: string; sha256: string }): Promise<void> {
  try {
    if ((await fileDigest(i.file)) !== i.sha256) {
      log('main', 'update: the installer changed after it was checked, and was not started');
      return;
    }
    const child = spawn(i.file, [...WINDOWS_INSTALLER_ARGS], { detached: true, stdio: 'ignore' });
    // Most failures to start come as this event, not as a throw (review R7-3-09); the marker says it at the next start.
    child.on('error', (e: NodeJS.ErrnoException) => log('main', `update: the installer could not be started (${e.code ?? e.name})`));
    child.unref();
    log('main', 'update: the installer was asked to start');
  } catch (e) {
    log('main', `update: the installer could not be started (${e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.name) : 'unknown'})`);
  }
}

function setFatal(reason: FatalReason, message: string): void {
  fatal = { reason, message };
  log('main', `fatal (${reason}): ${message}`);
  for (const w of windows) if (!w.isDestroyed()) w.webContents.send('rb:fatal', fatal);
}

function startCore(): void {
  core = utilityProcess.fork(path.join(__dirname, 'core.cjs'), [], {
    serviceName: 'ResearchBase core',
    execArgv: ['--disallow-code-generation-from-strings'],
    stdio: 'pipe',
  });
  const c = core;
  c.stdout?.on('data', (d: Buffer) => log('core', String(d)));
  c.stderr?.on('data', (d: Buffer) => log('core', String(d)));
  // A shorter extraction time limit for tests, honoured only by an unpacked (development) build (review M2-06).
  const testLimit = !app.isPackaged ? Number(process.env.RB_EXTRACT_LIMIT_MS) : NaN;
  // Another loopback port for a synthetic Zotero, for tests on a computer where Zotero runs; honoured only by an
  // unpacked build, and only as a port of localhost.
  const zoteroPort = !app.isPackaged ? Number(process.env.RB_TEST_ZOTERO_PORT) : NaN;
  // Shorter time limits for a synthetic Zotero's slow pages (Run 4 W2); honoured only by an unpacked build.
  const zoteroAttemptMs = !app.isPackaged ? Number(process.env.RB_TEST_ZOTERO_ATTEMPT_MS) : NaN;
  // The core's network refused as if the computer were offline (TC-OFF-01); honoured only by an unpacked build.
  const offline = !app.isPackaged && process.env.RB_TEST_OFFLINE === '1';
  // The scholarly services answered by a program of the test on this port of localhost; honoured only by an unpacked build.
  const servicesPort = rehearsal ? rehearsal.port : !app.isPackaged ? Number(process.env.RB_TEST_SERVICES_PORT) : NaN;
  const microsoftApp = microsoftRegistration();
  // The group server's files that come with the package (electron/package.mjs); an unpacked build has them where they are built.
  const serverFiles = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.resolve(__dirname, '..', '..', '..', 'packages', 'server', 'dist');
  const init = {
    type: 'init', dataDir: path.join(root, 'data'), deviceLabel: deviceLabel(), appVersion,
    ...(Number.isFinite(testLimit) ? { extractLimitMs: testLimit } : {}),
    ...(Number.isInteger(zoteroPort) && zoteroPort > 1024 && zoteroPort < 65536 ? { zoteroPort } : {}),
    ...(Number.isInteger(zoteroAttemptMs) && zoteroAttemptMs >= 50 && zoteroAttemptMs <= 15_000 ? { zoteroAttemptMs } : {}),
    ...(offline ? { offline: true } : {}),
    ...(Number.isInteger(servicesPort) && servicesPort > 1024 && servicesPort < 65536 ? { servicesPort } : {}),
    ...(microsoftApp ? { microsoftApp } : {}),
    ...(fs.existsSync(path.join(serverFiles, 'trial.mjs')) ? { serverFiles } : {}),
    updateTarget, ...(updatePrevious ? { updatePrevious } : {}), ...(testUpdateKey ? { updateTestKey: testUpdateKey } : {}),
  };
  c.postMessage(init);
  // What the core was given to update with, read from the message itself, for the test that a packaged build takes none
  // of a test's (§9.2, reviews R7-3-05 and R7-3b-06).
  stats.coreGiven = { servicesPort: 'servicesPort' in init, updateTestKey: 'updateTestKey' in init, updateTarget: init.updateTarget };
  updatePrevious = null;
  c.on('message', (m: { type?: string; reason?: FatalReason; message?: string; formats?: { app?: unknown; workspace?: unknown } }) => {
    if (m?.type === 'host') {
      void answerHost(m as HostRequest, { secrets: vault, openBrowser: openSignIn, chooseFolder, log: (text) => log('main', text), keys: deviceKeys, folderKeys, installUpdate }).then((a) => { if (core === c) c.postMessage(a); });
    } else if (m?.type === 'ready') {
      // Said, with the data formats this version writes, so a check of an upgrade can compare them with the databases
      // themselves (review R7-4-02).
      log('main', `startup: the core opened the data folder (data formats: app ${String(m.formats?.app)}, library ${String(m.formats?.workspace)})`);
      coreReady = true;
      for (const w of [...waiting]) connect(w);
    }
    else if (m?.type === 'fatal') {
      const detail = m.reason === 'open-failed' ? ` Details are in the log: ${logFile.file}` : '';
      setFatal(m.reason ?? 'open-failed', `${String(m.message ?? 'The core could not start.')}${detail}`);
    } else if (m?.type === 'restart-requested') { restarting = true; c.postMessage({ type: 'stop' }); }
    else if (m?.type === 'extractor:start') startExtractor();
    else if (m?.type === 'extractor:stop') stopExtractor();
  });
  c.on('exit', (code) => {
    stats.coreExits.push(code);
    coreReady = false;
    core = null;
    stopExtractor();
    if (restarting && !quitting) {
      // The new core restores the backup before it opens the library; every window loads again and connects to it.
      restarting = false;
      stats.coreRestarts++;
      log('main', 'core restarted to restore a backup');
      startCore();
      for (const w of windows) if (!w.isDestroyed()) w.webContents.reload();
      return;
    }
    if (!quitting && !fatal) setFatal('core-stopped', `The ResearchBase core stopped unexpectedly (exit code ${code}). Your saved data is safe; restart ResearchBase. Details are in the log: ${logFile.file}`);
  });
}

/**
 * The extractor process reads untrusted PDFs (ADR 0008): started when the core asks, with its own heap limit and no
 * code generation from strings, connected to the core by a port, stopped when idle or over time.
 */
function startExtractor(): void {
  if (!core) return;
  stopExtractor();
  const x = utilityProcess.fork(path.join(__dirname, 'extractor.cjs'), [], {
    serviceName: 'ResearchBase PDF reader',
    execArgv: ['--disallow-code-generation-from-strings', '--max-old-space-size=1536'],
    stdio: 'pipe',
  });
  extractor = x;
  stats.extractorStarts++;
  x.stdout?.on('data', (d: Buffer) => log('extractor', String(d)));
  x.stderr?.on('data', (d: Buffer) => log('extractor', String(d)));
  const { port1, port2 } = new MessageChannelMain();
  x.postMessage({ type: 'port' }, [port1]);
  core.postMessage({ type: 'extractor:port' }, [port2]);
  x.on('exit', (code) => {
    if (extractor === x) extractor = null;
    core?.postMessage({ type: 'extractor:exit', code });
  });
}

function stopExtractor(): void {
  extractor?.kill();
}

function deviceLabel(): string {
  const p = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
  return `This computer (${p})`;
}

/**
 * Gives a window's page exactly one port to the core: when the page has loaded, or later when the core becomes ready.
 * Main keeps no reference to the channel and sees no message on it.
 */
function connect(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (!core || !coreReady) { waiting.add(win); return; }
  waiting.delete(win);
  const { port1, port2 } = new MessageChannelMain();
  core.postMessage({ type: 'connect' }, [port1]);
  win.webContents.postMessage('rb:core-port', null, [port2]);
}

function trusted(contents: WebContents, frameUrl: string | undefined): boolean {
  return [...windows].some((w) => w.webContents === contents) && !!frameUrl && frameUrl.startsWith(`${ORIGIN}/`);
}

let confirming = false;

/**
 * Test seam: the Electron tests replace the confirmation and the browser launch from inside the main process (through
 * Playwright, which needs the test build's inspector). Nothing outside the main process can set it, and the release
 * build has no inspector, so the seam is unreachable there.
 */
interface ExternalHooks { confirm?: (url: string) => Promise<boolean>; open?: (url: string) => Promise<void>; savePath?: (name: string) => string | null; folder?: (purpose?: FolderPurpose) => string | null }
const hooks = (): ExternalHooks => (globalThis as { __rbExternalHooks?: ExternalHooks }).__rbExternalHooks ?? {};

/** Opens an https: or mailto: link in the system browser after the user confirms; one question at a time. */
async function confirmExternal(win: BrowserWindow | null, raw: string): Promise<boolean> {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (!['https:', 'mailto:'].includes(url.protocol)) return false;
  return askAndOpen(win, url, { title: 'Open link', message: 'Open this link in your browser?', detail: url.href.slice(0, 500) });
}

let choosing = false;
const FOLDER_WORDS: Record<FolderPurpose, { title: string; buttonLabel: string }> = {
  backups: { title: 'Choose a folder for copies of your backups', buttonLabel: 'Use this folder' },
  server: { title: 'Choose where to prepare the group server (a folder no cloud service synchronises)', buttonLabel: 'Prepare it here' },
  'server-upgrade': { title: 'Choose the folder of the group server you prepared', buttonLabel: 'Upgrade this server' },
  'group-create': { title: 'Choose a new, empty folder in your Google Drive, OneDrive, SharePoint or other synchronized storage for the group', buttonLabel: 'Create the group here' },
  'group-join': { title: 'Choose the group\u2019s folder, as it was shared with you', buttonLabel: 'Join the group in this folder' },
  'group-recover': { title: 'Choose the folder of your group', buttonLabel: 'Recover the group in this folder' },
};

/** A folder the core asked for (copies of backups, a server to prepare): only this dialog gives it a path. One at a time. */
async function chooseFolder(purpose: FolderPurpose = 'backups'): Promise<string | null> {
  if (choosing) return null;
  choosing = true;
  try {
    const seam = hooks().folder;
    if (seam) return seam(purpose);
    const win = BrowserWindow.getFocusedWindow() ?? [...windows][0] ?? null;
    const opts: OpenDialogOptions = { ...FOLDER_WORDS[purpose], properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  } finally {
    choosing = false;
  }
}

/** A sign-in page the core asked for; `signInPage` has checked its address. The person sees whose page it is first. */
function openSignIn(url: URL, signal: AbortSignal): Promise<boolean> {
  const win = BrowserWindow.getFocusedWindow() ?? [...windows][0] ?? null;
  return askAndOpen(win, url, { title: 'Sign in', message: `Sign in at ${url.host}?`, detail: 'Your browser opens the sign-in page your group server uses. ResearchBase never sees your password.' }, signal);
}

async function askAndOpen(win: BrowserWindow | null, url: URL, words: { title: string; message: string; detail: string }, signal?: AbortSignal): Promise<boolean> {
  if (confirming) return false;
  confirming = true;
  try {
    const opts = { type: 'question' as const, buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1, ...words, ...(signal ? { signal } : {}) };
    const h = hooks();
    const ok = h.confirm ? await h.confirm(url.href) : (win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)).response === 0;
    if (!ok || signal?.aborted) return false;
    await (h.open ?? ((u: string) => shell.openExternal(u)))(url.href);
    return true;
  } finally {
    confirming = false;
  }
}

function createWindow(): BrowserWindow {
  const ses = session.fromPartition(PARTITION);
  // Fitted to the screen's work area, so the bottom of the window is never behind the taskbar (REQ-UX-11).
  const fit = fitWindow(screen.getPrimaryDisplay().workAreaSize);
  const win = new BrowserWindow({
    width: fit.size.width, height: fit.size.height, minWidth: fit.min.width, minHeight: fit.min.height, show: false, title: 'ResearchBase', backgroundColor: '#f7f7f5',
    webPreferences: {
      session: ses,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      // No DevTools in packaged builds, whatever the environment says (review M1-05).
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, spellcheck: false, devTools: !app.isPackaged,
    },
  });
  windows.add(win);
  win.on('closed', () => { windows.delete(win); waiting.delete(win); });
  win.once('ready-to-show', () => { if (process.env.RB_HIDDEN !== '1') win.show(); });
  // Start-up timing for TC-PERF-02 from outside the process (review M2-01): the interface sets its title when the
  // shell has rendered the first projection. Logged once per process, with no content.
  win.webContents.on('page-title-updated', (_e, title) => {
    if (title !== 'ResearchBase' || startupLogged) return;
    startupLogged = true;
    log('main', `startup: shell shown ${Math.round(process.uptime() * 1000)} ms after the process started`);
  });
  win.webContents.on('did-finish-load', () => {
    // A page (first load or reload) either gets the core's port or the reason the core cannot serve it.
    if (fatal) win.webContents.send('rb:fatal', fatal);
    else connect(win);
  });
  void win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

/** Putting text on the clipboard when the person presses “Copy”: the application's own page only. Reading it stays denied. */
const mayCopy = (permission: string, from: string): boolean => permission === 'clipboard-sanitized-write' && URL.canParse(from) && new URL(from).href === `${ORIGIN}/`;

/** Permissions, requests and downloads of a session: nothing leaves the application (applied to every session). */
function lockSession(ses: Session, allow: (url: string) => boolean): void {
  ses.setPermissionRequestHandler((_wc, permission, cb, d) => {
    if (d.isMainFrame && URL.canParse(d.requestingUrl) && mayCopy(permission, new URL('/', d.requestingUrl).href)) return cb(true);
    stats.deniedPermissions.push(permission);
    cb(false);
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => mayCopy(permission, origin));
  ses.setDevicePermissionHandler(() => false);
  ses.webRequest.onBeforeRequest((details, cb) => {
    const ok = allow(details.url);
    if (!ok) {
      // Only the most recent are kept, for the tests that read them (review M2-12).
      stats.blockedRequests.push(details.url.slice(0, 200));
      if (stats.blockedRequests.length > 100) stats.blockedRequests.shift();
    }
    cb({ cancel: !ok });
  });
  ses.on('will-download', (_e, item, wc) => {
    // Only files the interface itself made (exports) are saved, after the user chooses where.
    if (!item.getURL().startsWith('blob:app://rb/')) { item.cancel(); return; }
    const name = item.getFilename().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'export.txt';
    const seam = hooks().savePath?.(name);
    if (seam) item.setSavePath(seam);
    else item.setSaveDialogOptions({ title: 'Save', defaultPath: path.join(app.getPath('documents'), name) });
    item.once('done', (_ev, state) => {
      stats.downloads.push({ name, state });
      if (!wc.isDestroyed()) wc.send('rb:download', { name, state, url: item.getURL() });
    });
  });
}

function hardenSession(): void {
  const ses = session.fromPartition(PARTITION);
  // The default session serves no page; it gets the same refusals, so nothing can use it to reach the network.
  lockSession(session.defaultSession, (url) => !app.isPackaged && url.startsWith('devtools://'));
  ses.protocol.handle('app', (request) => {
    const url = new URL(request.url);
    const rel = decodeURIComponent(url.pathname);
    // /pdfjs/ is PDF.js's resource folder beside the bundles (shipped once, also read by the extractor); everything
    // else is the interface folder. Either way the file must stay inside its folder and have a known type.
    const inPdfjs = rel.startsWith('/pdfjs/');
    const root = inPdfjs ? pdfjsDir : uiDir;
    const file = path.normalize(path.join(root, inPdfjs ? rel.slice('/pdfjs'.length) : rel));
    const ext = path.extname(file).toLowerCase();
    const type = inPdfjs ? (Object.hasOwn(PDFJS_MIME, ext) ? PDFJS_MIME[ext] : undefined) : Object.hasOwn(MIME, ext) ? MIME[ext] : undefined;
    if (url.host !== 'rb' || !file.startsWith(root + path.sep) || !type) return new Response('not found', { status: 404 });
    try {
      const headers: Record<string, string> = { 'content-type': type, 'x-content-type-options': 'nosniff', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin' };
      // Every response carries the policy, not only the page: a dedicated worker (PDF.js's) takes its policy from its
      // own script's response, so without it the worker would run with none (review M7-06).
      headers['content-security-policy'] = CSP;
      return new Response(fs.readFileSync(file), { headers });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });
  lockSession(ses, (url) => url.startsWith(`${ORIGIN}/`) || url.startsWith('blob:app://rb/') || url.startsWith('data:') || (!app.isPackaged && url.startsWith('devtools://')));
}

/**
 * The application menu (review M1-13). Ctrl+W (Cmd+W) is left to the interface, which closes a tab with it; the
 * window closes with Ctrl+Shift+W. Reload and DevTools exist only in development.
 */
function setMenu(): void {
  const mac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        ...(appImageFile
          ? ([
              menuState(menuAt, appImageFile) === 'this'
                ? { label: 'Remove from the applications menu', click: () => { removeFromMenu(menuAt); log('main', 'menu: the AppImage was removed from the applications menu'); setMenu(); } }
                : { label: 'Add to the applications menu', click: (_i: unknown, w: unknown) => addAppImageToMenu(w instanceof BrowserWindow ? w : undefined) },
              { type: 'separator' as const },
            ] satisfies MenuItemConstructorOptions[])
          : []),
        mac ? { role: 'close', accelerator: 'Cmd+Shift+W' } : { role: 'quit', label: 'Exit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        // Shown, not taken: the keys go to the window, which zooms a paper's pages in the reader and the window elsewhere (Run 4 W7).
        { role: 'resetZoom', registerAccelerator: false }, { role: 'zoomIn', registerAccelerator: false }, { role: 'zoomOut', registerAccelerator: false }, { type: 'separator' }, { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ type: 'separator' as const }, { role: 'reload' as const }, { role: 'toggleDevTools' as const }]),
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { label: 'Close window', accelerator: mac ? 'Cmd+Shift+W' : 'Ctrl+Shift+W', click: (_i, w) => w?.close() },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('web-contents-created', (_e, contents) => {
  const block = (e: { preventDefault: () => void }, url: string) => { if (!url.startsWith(`${ORIGIN}/`)) { e.preventDefault(); stats.blockedNavigations++; } };
  contents.on('will-navigate', block);
  contents.on('will-redirect', block);
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // Page script can never open windows or raise native dialogs; external links go through rb.openExternal, which
  // asks the user first.
  contents.setWindowOpenHandler(() => {
    stats.deniedWindows++;
    return { action: 'deny' };
  });
});

ipcMain.handle('rb:open-external', (event, url: unknown) => {
  if (!trusted(event.sender, event.senderFrame?.url) || typeof url !== 'string' || url.length > 2000) return false;
  return confirmExternal(BrowserWindow.fromWebContents(event.sender), url);
});
/**
 * PDF reports (REQ-EXP-05, D-63): the interface sends a self-contained HTML page, which is printed to PDF in a hidden
 * window of its own: no preload, no scripts, a separate in-memory session, and none of the application's windows (so
 * neither the core's port nor these handlers trust it). The page is served from memory on the session's own scheme
 * under a fresh address, and the session lets through that one address and nothing else: no file, no host, no other
 * page (review M20-01; before, a pattern on `file:` paths admitted other files and UNC hosts). Nothing is written to
 * disk. One report at a time, at most 5 MB of HTML, 30 seconds.
 */
export const REPORT_HTML_MAX = 5_000_000;
let printing = false;
let printSessionLocked = false;
/** The page being printed, while it is; its address is the only one the print session lets through. */
let printPage: { url: string; html: string } | null = null;
/** Loads a page in the locked print window and hands the window to `use`; one at a time. */
async function inPrintWindow<T>(html: string, use: (w: BrowserWindow, late: Promise<never>) => Promise<T>): Promise<T> {
  printing = true;
  const url = `rb-print://report/${randomUUID()}`;
  let w: BrowserWindow | null = null;
  try {
    const ses = session.fromPartition('rb-print');
    if (!printSessionLocked) {
      printSessionLocked = true;
      lockSession(ses, (u) => {
        const ok = printPage !== null && u === printPage.url;
        // What the print session let through, for the tests (the most recent only).
        if (ok) stats.printLoaded = [...stats.printLoaded.slice(-19), u.slice(0, 200)];
        return ok;
      });
      ses.protocol.handle('rb-print', (request) =>
        printPage && request.url === printPage.url
          ? new Response(printPage.html, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' } })
          : new Response('not found', { status: 404 }));
    }
    printPage = { url, html };
    w = new BrowserWindow({ show: false, width: 794, height: 1123, webPreferences: { session: ses, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false } });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 60_000); });
    late.catch(() => undefined);
    try {
      await Promise.race([w.loadURL(url), late]);
      return await use(w, late);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    w?.destroy();
    printPage = null;
    printing = false;
  }
}

ipcMain.handle('rb:print-pdf', async (event, html: unknown) => {
  if (!trusted(event.sender, event.senderFrame?.url) || typeof html !== 'string' || html.length > REPORT_HTML_MAX || printing) return null;
  try {
    return await inPrintWindow(html, async (w, late) => new Uint8Array(await Promise.race([w.webContents.printToPDF({ pageSize: 'A4', printBackground: false, generateDocumentOutline: true, generateTaggedPDF: true }), late])));
  } catch (e) {
    log('report', `not printed (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
});

/**
 * Printing a paper or a wiki page (Run 4 W7): the interface sends its pages as a self-contained HTML document (a paper's
 * pages as pictures drawn by PDF.js), which is shown to the system's print dialog from the same locked window as the
 * reports. A test of an unpacked build may ask (`RB_TEST_PRINT_TO_PDF=1`) for a PDF in place of the dialog, which a
 * test cannot press; it records only the number of pages.
 */
export const PRINT_HTML_MAX = 200_000_000;
const printToPdfForTests = !app.isPackaged && process.env.RB_TEST_PRINT_TO_PDF === '1';
ipcMain.handle('rb:print-html', async (event, html: unknown) => {
  if (!trusted(event.sender, event.senderFrame?.url) || typeof html !== 'string' || html.length > PRINT_HTML_MAX || printing) return false;
  try {
    return await inPrintWindow(html, async (w, late) => {
      if (printToPdfForTests) {
        const pdf = await Promise.race([w.webContents.printToPDF({ pageSize: 'A4', printBackground: true }), late]);
        stats.printed.push({ pages: (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length, bytes: pdf.byteLength });
        return true;
      }
      return await new Promise<boolean>((resolve) => w.webContents.print({ silent: false, printBackground: true }, (ok, reason) => { if (!ok && reason !== 'cancelled') log('print', `not printed (${reason})`); resolve(ok); }));
    });
  } catch (e) {
    log('print', `not printed (${e instanceof Error ? e.message : String(e)})`);
    return false;
  }
});

/** Zooms the window that asks: Ctrl+Plus, Ctrl+Minus and Ctrl+0 outside the reader (Run 4 W7). */
ipcMain.handle('rb:zoom-window', (event, dir: unknown) => {
  if (!trusted(event.sender, event.senderFrame?.url)) return;
  const wc = event.sender;
  const level = dir === 0 ? 0 : Math.max(-3, Math.min(5, wc.getZoomLevel() + (dir === 1 ? 0.5 : dir === -1 ? -0.5 : 0)));
  wc.setZoomLevel(level);
});

ipcMain.handle('rb:info', (event) => {
  if (!trusted(event.sender, event.senderFrame?.url)) return null;
  return { version: appVersion, electron: process.versions.electron, platform: process.platform, packaged: app.isPackaged, cloudSyncedData: looksCloudSynced(root) };
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Only the start that holds the lock reads and takes away the marker: a second start, which quits, leaves it.
  updatePrevious = readMarker(updateMarker, appVersion);
  if (updatePrevious) log('main', `update: ${updatePrevious.text}`);
  app.on('second-instance', () => {
    const w = [...windows][0];
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
  void app.whenReady().then(async () => {
    if (!(await sandboxAllowed())) {
      quitting = true;
      app.quit();
      return;
    }
    vault.prepare();
    setMenu();
    hardenSession();
    startCore();
    if (driverGate && !(await driverGate)) log('main', `startup: no test driver called within ${DRIVER_WAIT_MS} ms; the window is made without it`);
    const win = createWindow();
    void offerAppImageMenu(win).catch((e: unknown) => log('main', `menu: ${e instanceof Error ? e.message : String(e)}`));
  });
}

app.on('window-all-closed', () => {
  quitting = true;
  app.quit();
});

// What a window still gave to the core while it closed is saved, and the databases are closed, before the program ends (review M36-10).
// An update's installer is started only once the core has stopped and closed the databases (ADR 0064 §9.7).
app.on('will-quit', (e) => {
  quitting = true;
  stopExtractor();
  const c = core;
  if (!c && !pendingInstaller) return;
  e.preventDefault();
  const then = () => {
    const i = pendingInstaller;
    pendingInstaller = null;
    void (i ? startInstaller(i) : Promise.resolve()).finally(() => app.quit());
  };
  if (!c) { then(); return; }
  const late = setTimeout(() => c.kill(), STOP_MS);
  c.once('exit', () => { clearTimeout(late); then(); });
  if (!stopping) c.postMessage({ type: 'stop', last: true });
  stopping = true;
});
