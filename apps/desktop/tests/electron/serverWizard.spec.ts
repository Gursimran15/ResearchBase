/**
 * The administrator's wizard in the built application (ADR 0052 §4): the folder comes from the main process's dialog
 * (its test seam), the core writes the server's folder, and once a server answers at the pasted address the wizard
 * creates the group there with this computer's key and the creator's code it kept, then forgets the code. The server
 * here is the built `server.mjs` on this computer, started with the hash the wizard wrote: nothing reaches Cloudflare,
 * and `deploy.mjs` is tested on its own (packages/server, cloudflareDeploy.test.ts). Only synthetic data.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { listenOnLoopback } from '../../../../packages/core/src/net/loopback';
import { keyProtection } from '../../../../packages/core/src/service/systemWords';
import { appDir, axeViolations, keepsSecrets, launch, removeDir, tempData } from './launch';

const SERVER = path.resolve(appDir, '..', '..', 'packages', 'server', 'dist', 'server.mjs');
let app: ElectronApplication | null = null;
let page: Page;
let dataDir: string;
let place: string;
let serverData: string;
let server: ChildProcess | null = null;
let serverLog = '';

async function freePort(): Promise<number> {
  const s = net.createServer();
  const port = await listenOnLoopback(s);
  await new Promise((ok) => s.close(ok));
  return port;
}

test.beforeEach(async () => {
  expect(fs.existsSync(SERVER), 'build the server first: npm run build -w @researchbase/server').toBe(true);
  dataDir = tempData();
  place = tempData();
  serverData = tempData();
  ({ app, page } = await launch(dataDir));
  await app.evaluate((_e, to) => {
    const g = globalThis as unknown as { __rbExternalHooks: unknown; __asked: string[]; __opened: string[] };
    g.__asked = [];
    g.__opened = [];
    g.__rbExternalHooks = { folder: (purpose?: string) => { g.__asked.push(String(purpose)); return to; }, confirm: async () => true, open: async (url: string) => { g.__opened.push(url); } };
  }, place);
  const local = page.getByRole('button', { name: /Continue locally/ });
  const sync = page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
  await expect(local.or(sync).first()).toBeVisible();
  if (await local.isVisible()) await local.click();
  await sync.click();
});

test.afterEach(async ({}, info) => {
  await app?.close().catch(() => undefined);
  const log = path.join(dataDir, 'logs', 'researchbase.log');
  if (info.status !== info.expectedStatus && fs.existsSync(log)) console.log(fs.readFileSync(log, 'utf8').slice(-3000));
  app = null;
  if (server) {
    const gone = new Promise((r) => server!.once('exit', r));
    if (server.exitCode === null && server.signalCode === null && server.kill()) await gone;
    server = null;
  }
  for (const d of [dataDir, place, serverData]) removeDir(d);
});

test('prepares a server for Cloudflare in a chosen folder, and creates the group with this computer’s key at the pasted address', async () => {
  await page.getByRole('button', { name: 'Create a group on a server' }).click();
  const d = page.getByRole('dialog', { name: 'Create a group' });
  await d.getByLabel('No, I want to run one').check();
  await expect(d.getByLabel('At Cloudflare, prepared by ResearchBase (recommended for a group)')).toBeChecked();
  // The administrator's way is usable without a mouse or with a screen reader: no serious violation where it begins.
  expect(await axeViolations(page)).toEqual([]);
  await d.getByLabel('Name of the server').fill('reading-group');
  await d.getByRole('button', { name: 'Choose a folder and prepare…' }).click();
  if (!(await keepsSecrets(app!))) {
    // Without the system's protection (Linux without a keyring) the group's first owner could keep no key, so nothing is
    // prepared and that is said before the folder dialog, not after a deployment (ADR 0052; review R4-3-06).
    await expect(d.getByRole('alert')).toContainText(`${keyProtection(process.platform)}, and that is not available here`);
    expect(await app!.evaluate(() => (globalThis as unknown as { __asked: string[] }).__asked)).toEqual([]);
    expect(fs.readdirSync(place)).toEqual([]);
    test.skip(true, 'this system keeps no keys for groups (no keyring): the refusal before preparing was checked, preparing and creating the group need one (ADR 0052)');
  }
  const dir = path.join(place, 'reading-group');
  await expect(d.getByText(/The folder is ready/)).toContainText(dir);
  expect(await app!.evaluate(() => (globalThis as unknown as { __asked: string[] }).__asked)).toEqual(['server']);

  // What the core wrote, from this installation's files.
  const files = fs.readdirSync(dir).sort();
  expect(files).toEqual(['.gitignore', 'README.txt', 'creator-code.sha256', 'deploy.mjs', 'operator.token', 'package-lock.json', 'package.json', 'server', 'server-key.json', 'settings.json']);
  expect(fs.readdirSync(path.join(dir, 'server')).sort()).toEqual(['THIRD_PARTY_NOTICES.txt', 'VERSION.txt', 'worker.mjs']);
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'server-key.json'), 'utf8'))).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
  const hash = fs.readFileSync(path.join(dir, 'creator-code.sha256'), 'utf8').trim();
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  // In the shell of this system (ADR 0056): PowerShell on Windows, a POSIX shell elsewhere.
  expect(await d.getByLabel('Deploy commands').textContent()).toBe(process.platform === 'win32'
    ? `Set-Location -LiteralPath '${dir.replace(/'/g, "''")}'\nnode deploy.mjs`
    : `cd '${dir.replace(/'/g, `'\\''`)}'\nnode deploy.mjs`);
  // Nor once the folder is ready and the commands are shown.
  expect(await axeViolations(page)).toEqual([]);

  // The server answers at its address with the hash and the key the wizard wrote, as it would at Cloudflare after the
  // script. The wizard pins that key from the folder (ADR 0052 §1), so a server with any other key would get no code.
  fs.mkdirSync(serverData, { recursive: true });
  fs.copyFileSync(path.join(dir, 'server-key.json'), path.join(serverData, 'server-key.json'));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  serverLog = '';
  server = spawn(process.execPath, [SERVER], { env: { ...process.env, RB_SERVER_DATA: serverData, RB_SERVER_PORT: String(port), RB_SIGN_IN: 'key', RB_CREATOR_CODE: hash }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [server.stdout, server.stderr]) s!.on('data', (b: Buffer) => { serverLog += String(b); });
  await expect.poll(() => serverLog, { timeout: 20_000 }).toContain('listening');

  await d.getByLabel('Address of the server').fill(origin);
  await d.getByLabel('Name of the group').fill('Reading group');
  await d.getByLabel('Your name, as the group will see it').fill('Ada');
  await d.getByRole('button', { name: 'Create the group' }).click();
  const done = d.getByRole('region', { name: 'The group was created' });
  await expect(done).toContainText(`The group Reading group was created at ${origin}`, { timeout: 30_000 });
  await expect(done).toContainText('Make a second owner');
  await d.getByRole('button', { name: 'Done' }).click();
  await expect(d).toBeHidden();
  const row = page.getByRole('listitem').filter({ hasText: 'Reading group' });
  await expect(row).toContainText('Joined');

  // The code was used and forgotten: the wizard offers no prepared server waiting for a group, and the folder holds
  // nothing but the hash. No browser was opened.
  await page.getByRole('button', { name: 'Create a group on a server' }).click();
  const again = page.getByRole('dialog', { name: 'Create a group' });
  await again.getByLabel('No, I want to run one').check();
  await expect(again.getByLabel('Name of the server')).toBeVisible();
  await expect(again.getByRole('region', { name: 'Servers you prepared' })).toHaveCount(0);
  expect(await app!.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual([]);
  expect(serverLog).not.toMatch(/\b5\d\d\b.*\/v1\//);
});
