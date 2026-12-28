/**
 * A group whose server has no sign-in provider (ADR 0052 §1-3, TC-SYN-06): the built application, its main process
 * holding each computer's key under the operating system's protection, and the built server started with
 * `RB_SIGN_IN=key`. No browser is opened, no account is made anywhere else. Only synthetic people and data.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { listenOnLoopback } from '../../../../packages/core/src/net/loopback';
import { keyProtection } from '../../../../packages/core/src/service/systemWords';
import { invitationLink } from '../../../../packages/domain/src/policy/membership';
import { appDir, axeViolations, keepsSecrets, launch, removeDir, tempData } from './launch';

const SERVER = path.resolve(appDir, '..', '..', 'packages', 'server', 'dist', 'server.mjs');
const CREATOR_CODE = 'synthetic-creator-code-for-a-test-only';
let origin: string;
let server: ChildProcess;
let serverData: string;
let serverLog = '';
let open: Person[] = [];

async function freePort(): Promise<number> {
  const s = net.createServer();
  const port = await listenOnLoopback(s);
  await new Promise((ok) => s.close(ok));
  return port;
}

test.beforeEach(async () => {
  expect(fs.existsSync(SERVER), 'build the server first: npm run build -w @researchbase/server').toBe(true);
  serverData = tempData();
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  serverLog = '';
  server = spawn(process.execPath, [SERVER], {
    env: { ...process.env, RB_SERVER_DATA: serverData, RB_SERVER_PORT: String(port), RB_SIGN_IN: 'key', RB_CREATOR_CODE: createHash('sha256').update(CREATOR_CODE).digest('hex') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [server.stdout, server.stderr]) s!.on('data', (d: Buffer) => { serverLog += String(d); });
  await expect.poll(() => serverLog, { timeout: 20_000 }).toContain('listening');
});

test.afterEach(async () => {
  for (const p of open) await p.stop();
  for (const p of open) removeDir(p.dir);
  open = [];
  const gone = new Promise((r) => server.once('exit', r));
  if (server.exitCode === null && server.signalCode === null && server.kill()) await gone;
  removeDir(serverData);
});

type Hooks = { __rbExternalHooks: unknown; __opened: string[] };

/** One person's computer. Any page the application would open in the browser is recorded, and none should be. */
class Person {
  app: ElectronApplication | null = null;
  page!: Page;
  readonly dir = tempData();
  constructor(readonly name: string) { open.push(this); }

  async start(): Promise<this> {
    ({ app: this.app, page: this.page } = await launch(this.dir));
    await this.app.evaluate(() => {
      const g = globalThis as unknown as Hooks;
      g.__opened = [];
      g.__rbExternalHooks = { confirm: async () => true, open: async (url: string) => { g.__opened.push(url); } };
    });
    const local = this.page.getByRole('button', { name: /Continue locally/ });
    const sync = this.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
    await expect(local.or(sync).first()).toBeVisible();
    if (await local.isVisible()) await local.click();
    await sync.click();
    await expect(this.page.getByRole('heading', { name: 'Groups' })).toBeVisible();
    return this;
  }
  async stop(): Promise<void> {
    await this.app?.close().catch((e: Error) => console.log(`[${this.name}] app.close failed: ${e.message}`));
    this.app = null;
  }
  opened(): Promise<string[]> {
    return this.app!.evaluate(() => (globalThis as unknown as Hooks).__opened);
  }
  group(name = 'Synthetic lab') {
    return this.page.getByRole('listitem', { name });
  }
  /** The files of the key, wherever the application keeps them under its data folder. */
  keyFiles(): string[] {
    const all = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)]));
    return all(this.dir).filter((f) => /^device-keys\.bin/.test(path.basename(f)));
  }
}

test('a group without a sign-in provider: created with the creator’s code, joined from a link, approved with the check code read out', async () => {
  test.setTimeout(240_000);
  // Ada creates the group with the code the server's administrator gave her.
  const ada = await new Person('Ada').start();
  await ada.page.getByRole('button', { name: 'Create a group on a server' }).click();
  const c = ada.page.getByRole('dialog', { name: 'Create a group' });
  await c.getByLabel('Server address').fill(origin);
  await c.getByLabel('Name of the group').fill('Synthetic lab');
  await c.getByRole('button', { name: 'Continue' }).click();
  await expect(c.getByRole('radio', { name: /This computer/ })).toBeChecked();
  await c.getByLabel('Creator’s code').fill('not-the-code');
  await c.getByLabel('Your name, as the group will see it').fill('Ada');
  await c.getByRole('button', { name: 'Create' }).click();
  if (!(await keepsSecrets(ada.app!))) {
    // A computer without the system's protection, such as Linux without a keyring, keeps no key for a group and says
    // so in its own system's words (ADR 0052, D-130); the rest of this test needs a computer that keeps one.
    await expect(c.getByRole('alert')).toContainText(`${keyProtection(process.platform)} is not available here`);
    // Joining says why too, before anything is sent (review R4-W5S2-05). Looking at an invitation redeems nothing.
    await c.getByRole('button', { name: 'Cancel' }).click();
    const { key } = (await (await fetch(`${origin}/v1/server-key`)).json()) as { key: string };
    await ada.page.getByRole('button', { name: 'Join with an invitation' }).click();
    const look = ada.page.getByRole('dialog', { name: 'Join a group' });
    await look.getByLabel('Invitation link').fill(invitationLink({ origin, serverKey: key, secret: randomBytes(32).toString('base64url') }));
    await look.getByRole('button', { name: 'Continue' }).click();
    await expect(look.getByRole('alert')).toContainText(`${keyProtection(process.platform)} is not available here`);
    await expect(look.getByRole('button', { name: 'Sign in and join' })).toBeDisabled();
    test.skip(true, 'this system keeps no keys for groups (no keyring): the refusal was checked, the rest needs one (ADR 0052)');
  }
  await expect(c.getByRole('alert')).toContainText('not the one the server was given');
  // The key's own dialogs, the check code and the approval form, scanned where they are open (review R4-W5S2-07).
  expect(await axeViolations(ada.page)).toEqual([]);
  await c.getByLabel('Creator’s code').fill(CREATOR_CODE);
  await c.getByRole('button', { name: 'Create' }).click();
  await expect(c).toBeHidden();
  await expect(ada.group().getByText('Joined')).toBeVisible();

  // Her invitation, made on her screen without an address.
  await ada.group().getByRole('button', { name: 'Members and projects…' }).click();
  const admin = ada.page.getByRole('dialog', { name: /Synthetic lab/ });
  await admin.getByRole('button', { name: 'Make an invitation' }).click();
  const invitation = await admin.getByLabel('Invitation link, shown only now').inputValue();
  expect(invitation).toContain(origin);
  await admin.getByRole('button', { name: 'Close' }).first().click();

  // Ben joins with the link and a name; he waits, and his screen shows the check code.
  const ben = await new Person('Ben').start();
  await ben.page.getByRole('button', { name: 'Join with an invitation' }).click();
  const j = ben.page.getByRole('dialog', { name: 'Join a group' });
  await j.getByLabel('Invitation link').fill(invitation);
  await j.getByRole('button', { name: 'Continue' }).click();
  await expect(j.getByText(/no account anywhere else is needed/)).toBeVisible();
  await j.getByLabel('Your name, as the group will see it').fill('Ben');
  expect(await axeViolations(ben.page)).toEqual([]);
  await j.getByRole('button', { name: 'Join' }).click();
  await expect(j).toBeHidden();
  await expect(ben.group().getByText('Waiting for approval')).toBeVisible();
  const code = (await ben.group().getByRole('group', { name: /Read this check code/ }).locator('strong.mono').innerText()).trim();
  expect(code).toMatch(/^\d{4}-\d{4}-\d{4}-\d{4}$/);
  expect(await axeViolations(ben.page)).toEqual([]);

  // Ada approves him with the code he reads out; a wrong one is refused.
  await ada.group().getByRole('button', { name: 'Members and projects…' }).click();
  const row = admin.getByRole('listitem', { name: 'Ben' });
  await expect(row.getByText(/Joined with their computer/)).toBeVisible();
  await row.getByRole('button', { name: 'Approve…' }).click();
  const typed = row.getByLabel(/read you the check code/);
  await typed.fill('0000-0000-0000-0000');
  await row.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(admin.getByRole('alert')).toContainText('not the check code');
  expect(await axeViolations(ada.page)).toEqual([]);
  await typed.fill(code);
  await row.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(admin.getByRole('status')).toContainText('Ben is a member now.');

  // Ben's computer learns it at its next exchange.
  await ben.page.getByRole('button', { name: 'Exchange now' }).click();
  await expect(ben.group().getByText('Joined')).toBeVisible();
  expect(await ada.opened()).toEqual([]);
  expect(await ben.opened()).toEqual([]);

  // The key is kept under the operating system's protection: its file holds no key in plain text.
  const files = ben.keyFiles();
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) {
    const text = fs.readFileSync(f).toString('latin1');
    expect(text).not.toContain('privateKey');
    expect(text).not.toContain('"keys"');
  }

  // Started again, Ben is still in the group, without signing in.
  await ben.stop();
  await ben.start();
  await expect(ben.group().getByText('Joined')).toBeVisible();
});
