/// <reference types="node" />
// Encrypted copies of backups in OneDrive, in the application itself (REQ-MS-01, REQ-MS-04; TC-MS-02, 03). Microsoft's sign-in
// and Graph are stand-ins of this test on this computer, made from the documentation: this does not show that Microsoft answers
// so. Only an unpacked build can be given stand-ins.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FakeGraph } from '../../../../packages/adapters-microsoft/src/testing';
import { launch, removeDir, tempData } from './launch';

const APP = '11111111-2222-3333-4444-555555555555';
const TENANT = '99999999-2222-3333-4444-555555555555';
const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
test.skip(process.env.RB_PACKAGED === '1', 'the packaged application takes no stand-ins');

let fake: FakeGraph;
let nonce: string;
let server: http.Server;
let dirs: string[];
let keys: string;
let running: ElectronApplication[];

const idToken = () => {
  const now = Math.floor(Date.now() / 1000);
  return `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, tid: TENANT, aud: APP, sub: 's', nonce, iat: now, exp: now + 3600, preferred_username: 'ada@example.org' })}.c2ln`;
};

test.beforeEach(async () => {
  [fake, dirs, running, nonce] = [new FakeGraph(), [], [], ''];
  keys = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-keys-'));
  server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => {
      void (async () => {
        const [, host, rest] = /^\/([a-z.]+)(\/.*)$/.exec(req.url!)!;
        const body = Buffer.concat(parts);
        if (host === 'login.microsoftonline.com') {
          const answer = { token_type: 'Bearer', scope: 'Files.ReadWrite.AppFolder', expires_in: 3600, access_token: fake.token, refresh_token: 'refresh-secret', id_token: idToken() };
          return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
        }
        const init = { method: req.method!, headers: req.headers as Record<string, string>, ...(body.length ? { body } : {}) } as never;
        const r = await (host === 'graph.microsoft.com' ? fake.graph : fake.link)(`https://${host}${rest}`, init);
        res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
      })().catch((e: Error) => res.writeHead(500).end(e.message));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
test.afterEach(async () => {
  for (const a of running) await a.close().catch(() => undefined);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  for (const d of [...dirs, keys]) removeDir(d);
});

async function computer(env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; dataDir: string }> {
  const dataDir = tempData();
  dirs.push(dataDir);
  const { app, page } = await launch(dataDir, { RB_TEST_SERVICES_PORT: String((server.address() as AddressInfo).port), ...env });
  running.push(app);
  await app.evaluate((_e, to) => {
    const g = globalThis as unknown as { __opened: string[]; __rbExternalHooks: unknown };
    g.__opened = [];
    g.__rbExternalHooks = { confirm: async () => true, open: async (url: string) => { g.__opened.push(url); }, savePath: () => to };
  }, path.join(keys, 'key.txt'));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  return { app, page, dataDir };
}
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const settings = async (page: Page, section: string) => {
  await button(page, 'Settings').first().click();
  await button(page, section).click();
};
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
const call = <T>(page: Page, m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => {
  const r = await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]);
  if (!r.ok) throw new Error(`${mm as string}: ${r.error?.message}`);
  return r.value;
}, [m, a] as const) as Promise<T>;
interface Snap { workspaces: { id: string }[]; projects: { name: string }[] }
const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);

async function signIn(app: ElectronApplication, page: Page, own = true): Promise<void> {
  await settings(page, 'Zotero and Microsoft');
  if (own) {
    await page.getByLabel('Application identifier').fill(APP);
    await page.getByRole('form', { name: 'Registration at Microsoft' }).getByRole('button', { name: 'Save' }).click();
  }
  await button(page, 'Sign in with Microsoft…').click();
  // The browser: it comes back to the address ResearchBase named.
  await expect.poll(async () => (await opened(app)).length).toBe(1);
  const url = new URL((await opened(app))[0]!);
  expect(url.origin).toBe('https://login.microsoftonline.com');
  expect(url.searchParams.get('client_id')).toBe(APP);
  nonce = url.searchParams.get('nonce')!;
  const back = new URL(url.searchParams.get('redirect_uri')!);
  expect(back.hostname).toBe('localhost');
  await new Promise<void>((ok, no) => {
    http.get({ host: '127.0.0.1', port: back.port, path: `${back.pathname}?code=c&state=${encodeURIComponent(url.searchParams.get('state')!)}`, headers: { host: back.host } }, (r) => { r.resume(); ok(); }).on('error', no);
  });
  await expect(page.getByText('Signed in as ada@example.org')).toBeVisible();
}
const saveKey = async (page: Page) => {
  await button(page, 'Save the backup key…').click();
  await expect(page.getByText(/Keep it where the copies are not/)).toBeVisible();
};
const onDisk = (dir: string, word: string) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name)).includes(word)).map((e) => e.name);

test('a library is copied, encrypted, to OneDrive, and is had back on another computer with the key file (REQ-MS-01, TC-MS-03)', async () => {
  const a = await computer();
  const { workspaces } = await call<Snap>(a.page, 'getSnapshot');
  await call(a.page, 'createProject', [{ workspaceId: workspaces[0]!.id, name: 'Quokka project', description: '', visibility: 'private' }]);
  await signIn(a.app, a.page);
  await saveKey(a.page);
  const key = fs.readFileSync(path.join(keys, 'key.txt'), 'utf8').split('\n').find((l) => /^[\w-]{43}$/.test(l))!;
  await button(a.page, 'Back up and copy now').click();
  await expect(a.page.getByText(/^Last copy /)).toBeVisible({ timeout: 30_000 });
  const [stored] = [...fake.files.values()];
  expect(Buffer.from(stored!.bytes).includes('Quokka')).toBe(false);
  await button(a.page, 'Show the copies in OneDrive').click();
  await expect(a.page.getByText('on this computer too')).toBeVisible();
  if (process.env.RB_TEST_PICTURES) await a.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'onedrive.png') });
  await a.app.close();
  // Nothing that lets anyone in lies on the disk in the open, also not in a log.
  for (const secret of [key, 'refresh-secret', fake.token, 'tempauth']) expect([secret.slice(0, 6), onDisk(a.dataDir, secret)]).toEqual([secret.slice(0, 6), []]);

  const b = await computer();
  await signIn(b.app, b.page);
  await b.page.getByLabel('Use a key file from another computer').setInputFiles(path.join(keys, 'key.txt'));
  await expect(b.page.getByText('This key is used on this computer now.')).toBeVisible();
  await button(b.page, 'Show the copies in OneDrive').click();
  await button(b.page, /^Bring here/).click();
  await expect(b.page.getByText(/Restore it under Backup and restore/)).toBeVisible();
  const [backup] = await call<{ name: string; problem: string | null }[]>(b.page, 'listBackups');
  expect(backup).toMatchObject({ problem: null });
  await call(b.page, 'restoreBackup', [backup!.name]);
  await expect.poll(async () => (await call<Snap>(b.page, 'getSnapshot').catch(() => null))?.projects.map((p) => p.name) ?? [], { timeout: 30_000 }).toContain('Quokka project');
});

test('a full OneDrive is said and leaves the backup on this computer; signing out forgets the sign-in (TC-MS-02, 03)', async () => {
  const { app, page } = await computer();
  await signIn(app, page);
  await saveKey(page);
  fake.before = (x) => (x.method === 'PUT' ? Response.json({ error: { code: 'quotaLimitReached', message: 'words of the service' } }, { status: 507 }) : null);
  await button(page, 'Back up and copy now').click();
  await expect(page.getByRole('alert')).toHaveText(/no room left at Microsoft/);
  expect(await call<{ problem: string | null }[]>(page, 'listBackups')).toEqual([expect.objectContaining({ problem: null })]);
  expect([fake.files.size, fake.sessions.size]).toEqual([0, 0]);
  await button(page, 'Sign out').click();
  await expect(button(page, 'Sign in with Microsoft…')).toBeVisible();
});

test('with a registration built into the installation, OneDrive asks for no identifier (U-30, step 9 of the Run 3 plan)', async () => {
  const a = await computer({ RB_TEST_MICROSOFT_APP: JSON.stringify({ clientId: APP, tenant: 'common' }) });
  await settings(a.page, 'Zotero and Microsoft');
  await expect(a.page.getByText(/ResearchBase brings its own registration at Microsoft\. You need no identifier/)).toBeVisible();
  // The field for a registration of one's own is folded away, not gone.
  await expect(a.page.getByLabel('Application identifier')).toBeHidden();
  await expect(a.page.getByText('A registration of your own or of your institution')).toBeVisible();
  await signIn(a.app, a.page, false);
  await saveKey(a.page);
  await button(a.page, 'Back up and copy now').click();
  await expect(a.page.getByText(/^Last copy /)).toBeVisible({ timeout: 30_000 });
  expect(fake.files.size).toBe(1);
  if (process.env.RB_TEST_PICTURES) await a.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'onedrive-built-in.png') });
});
