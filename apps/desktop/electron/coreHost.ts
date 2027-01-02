// Entry of the core's utility process (ADR 0008). Opens the local core, answers each window's port and pushes the
// projection's deltas. Runs with --disallow-code-generation-from-strings.
import fs from 'node:fs';
import os from 'node:os';
import { servingPlace } from './servingPlace';
import path from 'node:path';
import { LocalCore } from '@researchbase/core/service/localCore';
import { dispatch } from '@researchbase/core/service/rpc';
import { storageSelfCheck } from '@researchbase/core/db/selfcheck';
import { APP_MIGRATIONS, WORKSPACE_MIGRATIONS } from '@researchbase/core/db/migrations';
import { explain } from './fatalMessage';
import { oneDrive } from '@researchbase/adapters-microsoft/oneDrive';
import { ProcessExtractor, type SupervisorRequest } from '@researchbase/core/pdf/extractor';
import type { MessagePortMain } from 'electron';
import { HostClient } from './hostRequests';
import { TARGET_SUFFIX, type UpdateTarget } from '@researchbase/domain/update/version';
import type { UpdateView } from '@researchbase/domain/update/view';

interface ParentPort {
  on(event: 'message', listener: (e: { data: unknown; ports: MessagePortMain[] }) => void): void;
  postMessage(message: unknown): void;
}
const parent = (process as unknown as { parentPort: ParentPort }).parentPort;

// What only main can do for the core: keep sign-ins, open the system browser (hostRequests.ts).
const host = new HostClient((m) => parent.postMessage(m));

const SLOW_MS = Number(process.env.RB_SLOW_MS ?? 200);
let core: LocalCore | null = null;
const ports = new Set<MessagePortMain>();
// stderr goes to main, which writes it to the log file in the data folder.
// A plain string is a record of something done (a restore's outcome); anything else is an error.
const log = (e: unknown) => process.stderr.write(typeof e === 'string' ? `core: ${e}\n` : `core error: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}\n`);
// The extractor process is started and stopped by main when the core asks; its port comes back through main.
// Its time limit can be shortened by main for tests of an unpacked build only (review M2-06).
const extractorOpts: { killAfterMs?: number } = {};
const extractor = new ProcessExtractor((req: SupervisorRequest) => parent.postMessage(req), extractorOpts);

/** Tests only: what would go to another computer goes to the test's own program, which sees for whom it was. */
function standIn(url: string, port: number): string {
  const u = new URL(url);
  return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? url : `http://127.0.0.1:${port}/${u.host}${u.pathname}${u.search}`;
}

async function init(dataDir: string, deviceLabel: string, appVersion: string, zoteroPort?: number, offline = false, servicesPort?: number, microsoftApp?: { clientId: string; tenant: string }, serverFiles?: string, zoteroAttemptMs?: number, update?: { target: UpdateTarget | null; previous?: UpdateView['said']; testKey?: string }): Promise<void> {
  const check = await storageSelfCheck();
  if (!check.ok) {
    const failed = Object.entries(check.checks).filter(([, c]) => !c.ok).map(([k]) => k).join(', ');
    parent.postMessage({ type: 'fatal', reason: 'self-check', message: `The storage self-check failed (${failed}). ResearchBase will not open your data with this build.` });
    return;
  }
  // Node's fetch for the gateway's routes; the gateway decides what may be sent (packages/core/src/net/gateway.ts).
  // Tests only (TC-OFF-01, unpacked builds): every connection fails as on a computer without a network.
  const send = offline
    ? async () => { throw new TypeError('fetch failed (offline test)'); }
    : (url: string, init: unknown) => fetch(servicesPort ? standIn(url, servicesPort) : url, init as RequestInit);
  // Said in the log, so a test can make sure no real request is possible before it asks for one.
  if (offline) process.stderr.write('core: every network connection is refused for this test run (RB_TEST_OFFLINE)\n');
  if (servicesPort) process.stderr.write('core: the services outside are answered by a stand-in on this computer for this test run (RB_TEST_SERVICES_PORT)\n');
  core = await LocalCore.open({
    dataDir, deviceLabel, appVersion, extractor, log,
    // PDFs from elsewhere go by a connection of the core's own, to the internet only (publicFetch.ts); tests answer them too.
    network: { fetch: send, ...(offline || servicesPort ? { files: send } : {}) },
    // Optional, and the only place where the application meets the Microsoft adapter (REQ-MS-03).
    backupPlace: oneDrive,
    ...(microsoftApp ? { microsoftApp } : {}),
    ...(serverFiles ? { serverFiles } : {}),
    host: { secrets: host.secrets, openBrowser: (url, signal) => host.openSignInPage(url, signal), chooseFolder: (purpose) => host.chooseFolder(purpose), deviceKey: host.deviceKey, folderKeys: host.folderKeys },
    // Tests only, from an unpacked build (main.ts): a synthetic Zotero on another port of localhost.
    ...(zoteroPort ? { zoteroBase: `http://localhost:${zoteroPort}/api/` } : {}),
    ...(zoteroAttemptMs ? { zoteroAttemptMs } : {}),
    // Only whether Zotero's program file is there, for the words of the connection check (Run 4 W2.1); nothing is read.
    zoteroInstalled: zoteroInstalled,
    // Serving to an AI application on this computer (ADR 0051): from the application's own folder, beside the vault.
    serving: servingPlace(path.dirname(dataDir), os.homedir(), __dirname),
    // The updater (ADR 0064): main says how this copy was installed and how the update before this start ended, and
    // alone starts an installer.
    update: { target: update?.target ?? null, install: (r) => host.installUpdate(r), ...(update?.previous ? { previous: update.previous } : {}), ...(update?.testKey ? { keys: [{ id: 'test', publicKey: update.testKey }] } : {}) },
  });
  core.onDelta((delta) => { for (const p of ports) p.postMessage({ t: 'delta', delta }); });
  // A restore was asked for (REQ-GEN-10): main is told after the answer has left, and stops this process with 'stop';
  // the next core does the restore before it opens the library.
  core.onRestartRequested(() => { setTimeout(() => parent.postMessage({ type: 'restart-requested' }), 50); });
  parent.postMessage({ type: 'ready', sqlite: check.sqlite, formats: { app: APP_MIGRATIONS.length, workspace: WORKSPACE_MIGRATIONS.length } });
}

parent.on('message', (e) => {
  if (host.take(e.data)) return;
  const msg = e.data as { type?: string; dataDir?: string; deviceLabel?: string; appVersion?: string; code?: number | null; extractLimitMs?: number; zoteroPort?: number; zoteroAttemptMs?: number; offline?: boolean; servicesPort?: number; microsoftApp?: { clientId?: unknown; tenant?: unknown }; serverFiles?: unknown; last?: boolean; updateTarget?: unknown; updatePrevious?: { kind?: unknown; text?: unknown }; updateTestKey?: unknown };
  if (msg?.type === 'init' && typeof msg.dataDir === 'string') {
    if (typeof msg.extractLimitMs === 'number' && msg.extractLimitMs >= 100) extractorOpts.killAfterMs = msg.extractLimitMs;
    const port = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 1024 && n < 65536 ? n : undefined);
    const zoteroPort = port(msg.zoteroPort);
    init(msg.dataDir, String(msg.deviceLabel ?? 'This computer'), String(msg.appVersion ?? 'unknown'), zoteroPort, msg.offline === true, port(msg.servicesPort), typeof msg.microsoftApp?.clientId === 'string' ? { clientId: msg.microsoftApp.clientId, tenant: String(msg.microsoftApp.tenant ?? 'common') } : undefined, typeof msg.serverFiles === 'string' ? msg.serverFiles : undefined, typeof msg.zoteroAttemptMs === 'number' && Number.isInteger(msg.zoteroAttemptMs) && msg.zoteroAttemptMs >= 50 && msg.zoteroAttemptMs <= 15_000 ? msg.zoteroAttemptMs : undefined, updateOf(msg)).catch((err) => {
      log(err);
      parent.postMessage({ type: 'fatal', ...explain(err) });
    });
  } else if (msg?.type === 'stop') {
    // Asked by main: the databases are closed before the process ends.
    const end = () => {
      try { core?.close(); } catch (err) { log(err); }
      process.exit(0);
    };
    // With the program the windows are gone: each port closes after the last message that came through it was read.
    if (msg.last !== true || ports.size === 0) end();
    else {
      for (const p of ports) p.on('close', () => { if (ports.size === 0) end(); });
      setTimeout(end, 1_000);
    }
  } else if (msg?.type === 'connect' && e.ports[0] && core) {
    const port = e.ports[0];
    const c = core;
    ports.add(port);
    port.on('message', (m) => {
      const started = performance.now();
      dispatch(c, m.data, log).then((r) => {
        if (r) port.postMessage(r);
        // Slow commands are logged by name and duration only, never with their arguments.
        const ms = performance.now() - started;
        if (ms > SLOW_MS) process.stderr.write(`slow command: ${String((m.data as { method?: unknown })?.method).slice(0, 60)} took ${Math.round(ms)} ms\n`);
      }).catch(log);
    });
    port.on('close', () => ports.delete(port));
    port.start();
    port.postMessage({ t: 'ready', snapshot: c.getSnapshot() });
  } else if (msg?.type === 'extractor:port' && e.ports[0]) {
    extractor.attach(e.ports[0]);
  } else if (msg?.type === 'extractor:exit') {
    extractor.exited(typeof msg.code === 'number' ? msg.code : null);
  }
});

/** Whether Zotero's program is installed in one of its usual places; null where this cannot be told (another system). */
function zoteroInstalled(): boolean | null {
  if (process.platform !== 'win32') return null;
  const places = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
    .filter((p): p is string => typeof p === 'string' && p.length > 0).map((p) => path.join(p, 'Zotero', 'zotero.exe'));
  try { return places.some((p) => fs.existsSync(p)); } catch { return null; }
}

/** What main says of updates in its first message, taken only as one of the known values. */
function updateOf(msg: { updateTarget?: unknown; updatePrevious?: { kind?: unknown; text?: unknown }; updateTestKey?: unknown }): { target: UpdateTarget | null; previous?: UpdateView['said']; testKey?: string } {
  const target = typeof msg.updateTarget === 'string' && msg.updateTarget in TARGET_SUFFIX ? (msg.updateTarget as UpdateTarget) : null;
  const p = msg.updatePrevious;
  const previous = p && (p.kind === 'current' || p.kind === 'failed') && typeof p.text === 'string' ? { kind: p.kind as 'current' | 'failed', text: p.text.slice(0, 500) } : undefined;
  // Main gives a test key to an unpacked build only.
  const testKey = typeof msg.updateTestKey === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(msg.updateTestKey) ? msg.updateTestKey : undefined;
  return { target, ...(previous ? { previous } : {}), ...(testKey ? { testKey } : {}) };
}
