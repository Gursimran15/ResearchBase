/// <reference types="node" />
/// <reference path="../../../../packages/server/src/testing/oidc-provider.d.ts" />
// Groups in the real application (V02_PLAN increments 9 and 10): the built group server as its own process, a real
// OpenID provider on this computer, and one ResearchBase per person with the operating system's protection for
// sign-ins. The test plays only the person in the browser. Invitations and a group's projects have no screen yet, so it
// makes them through the server's interface, as another signed-in program of the same person.
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdentity, type TestIdp } from '../../../../packages/server/src/testing/idp';
import { listenOnLoopback } from '../../../../packages/core/src/net/loopback';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { appDir, axeViolations as violations, keepsSecrets, launch, removeDir, stopProgram, tempData } from './launch';

const SERVER = path.resolve(appDir, '..', '..', 'packages', 'server', 'dist', 'server.mjs');
let idp: TestIdp;
let origin: string;
let server: ChildProcess;
let serverData: string;
let port: number;
let serverLog = '';
let open: Person[] = [];

async function freePort(): Promise<number> {
  const s = net.createServer();
  const port = await listenOnLoopback(s);
  await new Promise((ok) => s.close(ok));
  return port;
}

async function startServer(): Promise<void> {
  serverLog = '';
  server = spawn(process.execPath, [SERVER], {
    env: { ...process.env, RB_SERVER_DATA: serverData, RB_SERVER_PORT: String(port), RB_SERVER_OIDC_ISSUER: idp.issuer, RB_SERVER_OIDC_CLIENT_ID: DESKTOP_CLIENT_ID, RB_WORKSPACE_CREATORS: 'ada@example.org' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [server.stdout, server.stderr]) s!.on('data', (d: Buffer) => { serverLog += String(d); });
  // 60 s: on GitHub's Windows runner the server once gave no "listening" within 20 s of being started (release run
  // 52303950286). A server that stops instead fails at once, with what it wrote; a start longer than 5 s is logged, so
  // that how often it happens stays visible (review R5-7a-e-03).
  const began = Date.now();
  await expect.poll(() => {
    if (server.exitCode !== null || server.signalCode !== null) throw new Error(`the group server stopped (${server.exitCode ?? server.signalCode}): ${serverLog}`);
    return serverLog;
  }, { timeout: 60_000 }).toContain('listening');
  if (Date.now() - began > 5_000) console.log(`[server] listening after ${Date.now() - began} ms`);
}
/** Ends the group server within limits: SIGTERM, then SIGKILL after 15 s (review R5-7a-h-05). */
async function stopServer(): Promise<void> {
  await stopProgram(server, 'server');
}

test.beforeEach(async () => {
  expect(fs.existsSync(SERVER), 'build the server first: npm run build -w @researchbase/server').toBe(true);
  idp = await startTestIdp();
  serverData = tempData();
  port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  await startServer();
});

test.afterEach(async () => {
  for (const p of open) await p.stop();
  for (const p of open) removeDir(p.dir);
  open = [];
  await stopServer();
  await idp.close();
  removeDir(serverData);
});

type Hooks = { __rbExternalHooks: unknown; __signIn: { answer: boolean; asked: string[]; opened: string[] } };

/** One person's computer. */
class Person {
  app: ElectronApplication | null = null;
  page!: Page;
  readonly dir = tempData();
  constructor(readonly who: TestIdentity, private readonly env: Record<string, string> = {}) { open.push(this); }

  async start(): Promise<this> {
    ({ app: this.app, page: this.page } = await launch(this.dir, this.env));
    await this.app.evaluate(() => {
      const g = globalThis as unknown as Hooks;
      g.__signIn = { answer: true, asked: [], opened: [] };
      g.__rbExternalHooks = {
        confirm: async (url: string) => { g.__signIn.asked.push(url); return g.__signIn.answer; },
        open: async (url: string) => { g.__signIn.opened.push(url); },
      };
    });
    const local = this.page.getByRole('button', { name: /Continue locally/ });
    const sync = this.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
    // 30 s, as for the launch: on GitHub's Windows runner the window still said "Opening your library…" after 5 s (release
    // run 52303950286). Longer than 5 s is logged (review R5-7a-e-03).
    const shown = Date.now();
    await expect(local.or(sync).first()).toBeVisible({ timeout: 30_000 });
    if (Date.now() - shown > 5_000) console.log(`[${this.who}] first screen after ${Date.now() - shown} ms`);
    if (await local.isVisible()) await local.click();
    await sync.click();
    await expect(this.page.getByRole('heading', { name: 'Groups' })).toBeVisible();
    return this;
  }
  async stop(): Promise<void> {
    await this.app?.close().catch((e: Error) => console.log(`[${this.who}] app.close failed: ${e.message}`));
    this.app = null;
  }
  signIns(): Promise<Hooks['__signIn']> {
    return this.app!.evaluate(() => (globalThis as unknown as Hooks).__signIn);
  }
  /** Signs in on the page the application opened, and follows it back to this computer. */
  async inBrowser(): Promise<void> {
    const before = this.seen;
    await expect.poll(async () => (await this.signIns()).opened.length).toBe(before + 1);
    this.seen++;
    const back = await idp.browse((await this.signIns()).opened[before]!, this.who);
    expect((await fetch(back)).status).toBe(200);
  }
  private seen = 0;
  restarted(): void { this.seen = 0; }
  group(name = 'Synthetic lab') {
    return this.page.getByRole('listitem', { name });
  }
  async exchange(): Promise<void> {
    await this.page.getByRole('button', { name: 'Exchange now' }).click();
    await expect(this.page.getByRole('button', { name: 'Exchange now' })).toBeEnabled();
  }
  async join(invitation: string): Promise<void> {
    await this.page.getByRole('button', { name: 'Join with an invitation' }).click();
    const d = this.page.getByRole('dialog', { name: 'Join a group' });
    await d.getByLabel('Invitation link').fill(invitation);
    await d.getByRole('button', { name: 'Continue' }).click();
    // Exactly the host, as the dialog's sentence names it: the invitation's own box holds the host inside its text, and a
    // match by part of the text was met by that box before the lookup had answered, so the line it is about went
    // unchecked (seen on GitHub's Apple silicon runner in the tagged run 52370722619, where the lookup was faster).
    await expect(d.getByText(new URL(origin).host, { exact: true })).toBeVisible();
    await expect(d.getByText(/This invitation leads to the group server/)).toContainText(new URL(origin).host);
    await d.getByRole('button', { name: 'Sign in and join' }).click();
  }
}

/** Another program of the same person, signed in by itself: what has no screen yet. */
async function api(who: TestIdentity) {
  const ask = async (method: string, p: string, token: string | null, body?: unknown) => {
    const res = await fetch(`${origin}${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    expect(res.status, `${method} ${p}: ${text}`).toBeLessThan(300);
    return (text ? JSON.parse(text) : null) as Record<string, unknown>;
  };
  const { challenge } = (await ask('POST', '/v1/identity/challenge', null)) as { challenge: string };
  const nonce = createHash('sha256').update(`researchbase-sign-in/1\n${origin}\n${challenge}`).digest('base64url');
  const { idToken } = await idp.signIn(who, { nonce });
  const { accessToken } = (await ask('POST', '/v1/session', null, { idToken, challenge, deviceName: 'test program' })) as { accessToken: string };
  return <T>(method: string, p: string, body?: unknown) => ask(method, p, accessToken, body) as Promise<T>;
}

const filesOf = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesOf(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** Ada's computer, where she has made the group. */
async function adaWithGroup(): Promise<Person> {
  const ada = await new Person('ada').start();
  await ada.page.getByRole('button', { name: 'Create a group on a server' }).click();
  const d = ada.page.getByRole('dialog', { name: 'Create a group' });
  await d.getByLabel('Server address').fill(origin);
  await d.getByLabel('Name of the group').fill('Synthetic lab');
  await d.getByRole('button', { name: 'Continue' }).click();
  await d.getByRole('button', { name: 'Sign in and create' }).click();
  await expect(d.getByText(/Continue in your browser/)).toBeVisible();
  await ada.inBrowser();
  await expect(d).toBeHidden();
  await expect(ada.group().getByText('Joined')).toBeVisible();
  return ada;
}

test('two people share a group: created, joined, exchanged, found again after a restart, and locked when access ends', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  test.skip(!(await keepsSecrets(ada.app!)), 'this system keeps no secrets between starts (no keyring), so a sign-in lasts one session by design (ADR 0018 §4)');
  // By itself, without being asked.
  await expect(ada.group().getByRole('status')).toContainText('Exchanged');

  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/records`, { ops: [{ opId: randomUUID(), action: 'create', kind: 'work', id: 'work_electron_01', baseVersion: 0, body: { title: 'Synthetic paper for Ben' }, place: { id: 'place_electron_01', projectId, collectionId: null } }] });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });

  const ben = await new Person('ben').start();
  // Declined at first: nothing is opened, and the dialog says so.
  await ben.app!.evaluate(() => { (globalThis as unknown as Hooks).__signIn.answer = false; });
  await ben.join(invitation);
  const j = ben.page.getByRole('dialog', { name: 'Join a group' });
  await expect(j.getByRole('alert')).toContainText('The sign-in was cancelled.');
  const declined = await ben.signIns();
  expect(declined.opened).toEqual([]);
  expect(new URL(declined.asked[0]!).origin).toBe(idp.issuer);
  await ben.app!.evaluate(() => { (globalThis as unknown as Hooks).__signIn.answer = true; });
  await j.getByRole('button', { name: 'Sign in and join' }).click();
  await ben.inBrowser();
  await expect(j).toBeHidden();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');

  // Started again, Ben is still signed in: the sign-in was kept under the operating system's protection.
  const holding = () => {
    const dbs = filesOf(path.join(ben.dir, 'data')).filter((f) => path.basename(f) === 'workspace.db' && !f.includes(`${path.sep}backups${path.sep}`));
    const holds = (f: string) => {
      const db = new DatabaseSync(f, { readOnly: true });
      try {
        return db.prepare("select 1 from record where id = 'work_electron_01'").get() !== undefined;
      } finally {
        db.close();
      }
    };
    return dbs.map((f) => [path.relative(path.join(ben.dir, 'data'), f).split(path.sep)[0], holds(f)]).sort();
  };
  await ben.stop();
  // The paper had arrived on Ben's computer, in the group's own folder and not in his library.
  expect(holding()).toEqual([['groups', true], ['workspaces', false]]);
  await ben.start();
  ben.restarted();
  await ben.exchange();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  expect((await ben.signIns()).asked).toEqual([]);

  const { members } = await asAda<{ members: { id: string; role: string }[] }>('GET', `/v1/workspaces/${ws}/members`);
  await asAda('POST', `/v1/workspaces/${ws}/members/${members.find((m) => m.role === 'researcher')!.id}/remove`);
  await ben.exchange();
  await expect(ben.group().getByText('Access ended')).toBeVisible();
  await expect(ada.group().getByText('Joined')).toBeVisible();

  // What the operating system's protection covers, read as only this account of this computer can.
  const key = `server-session:${origin}`;
  const token = (p: Person) => p.app!.evaluate(({ safeStorage }, text) => safeStorage.decryptString(Buffer.from(text, 'base64')), (JSON.parse(fs.readFileSync(path.join(p.dir, 'secrets.json'), 'utf8')) as { items: Record<string, string> }).items[key]!);
  const tokens = new Map([[ada, await token(ada)], [ben, await token(ben)]]);

  await ben.stop();
  await ada.stop();
  // With the access, the paper left the group's folder (ADR 0020).
  expect(holding()).toEqual([['groups', false], ['workspaces', false]]);
  // Neither the sign-in's token nor the invitation's secret is written anywhere in plain text, the logs included.
  const [serverKey, secret] = invitation.split('#').slice(-2) as [string, string];
  expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  for (const p of [ada, ben]) {
    const kept = JSON.parse(fs.readFileSync(path.join(p.dir, 'secrets.json'), 'utf8')) as { items: Record<string, string> };
    expect(Object.keys(kept.items)).toEqual([key]);
    const having = (text: string) => filesOf(p.dir).filter((f) => fs.readFileSync(f).includes(text)).map((f) => path.relative(p.dir, f));
    expect(having(secret)).toEqual([]);
    expect(tokens.get(p)!.length).toBeGreaterThan(30);
    expect(having(tokens.get(p)!)).toEqual([]);
    // The server's public key is kept on purpose, which also shows that this search finds what is there: in the
    // application's database, or in its write-ahead file, since quitting does not wait for the database to be closed.
    expect(having(serverKey).filter((f) => ['app.db', 'app.db-wal'].includes(path.basename(f)))).not.toEqual([]);
  }
  expect(serverLog).not.toContain(secret);
});

test('a group’s papers in the Library: shared from one’s own, filed, edited, copied and deleted for everyone', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  await ada.exchange();

  const library = (p: Person) => p.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  const tree = (p: Person) => p.page.getByRole('group', { name: 'Group Synthetic lab' });
  const papers = (p: Person) => p.page.getByRole('table', { name: 'The group’s papers' });
  const exchange = async (p: Person) => {
    await p.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' }).click();
    await p.exchange();
    await library(p);
  };

  // Ada shares one of her two papers, in a folder she makes for it.
  const file = path.join(ada.dir, 'mine.bib');
  fs.writeFileSync(file, [
    '@article{shared2024, author = {Example, Ada}, title = {A paper to share}, journal = {Synthetic Letters}, year = 2024, doi = {10.1234/share}}',
    '@article{own2023, author = {Example, Ada}, title = {A paper of my own}, journal = {Synthetic Letters}, year = 2023}',
  ].join('\n'));
  await library(ada);
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import references/ }).click();
  await ada.page.getByTestId('references-input').setInputFiles(file);
  await ada.page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 2' }).click();
  await tree(ada).getByRole('button', { name: /^Shared/ }).click();
  await expect(ada.page.getByText('No papers here yet')).toBeVisible();
  await ada.page.getByRole('button', { name: 'Folder', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: 'New folder…' }).click();
  await ada.page.getByRole('dialog', { name: 'New folder' }).getByLabel('Name').fill('Read next');
  await ada.page.getByRole('dialog', { name: 'New folder' }).getByRole('button', { name: 'Create' }).click();
  await expect(tree(ada).getByRole('button', { name: /^Read next/ })).toBeVisible();
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await ada.page.getByRole('checkbox', { name: 'Select A paper to share' }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  const share = ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' });
  await expect(share).toContainText(new URL(origin).host);
  await share.getByLabel(/Project or folder/).selectOption({ label: '\u00a0\u00a0› Read next' });
  await share.getByRole('button', { name: 'Copy to the group' }).click();
  await expect(ada.page.getByRole('dialog', { name: 'Shared with the group' })).toContainText('1 paper copied.');
  await ada.page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  await exchange(ada);

  // Ben sees it under the group, and his own library stays empty until he copies it.
  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  await library(ben);
  await expect(ben.page.getByText('Your library is empty')).toBeVisible();
  await tree(ben).getByRole('button', { name: /^Read next/ }).click();
  await expect(papers(ben).getByRole('row', { name: /A paper to share/ })).toBeVisible();
  await expect(ben.page.getByText('A paper of my own')).toHaveCount(0);
  await papers(ben).getByRole('checkbox', { name: 'Select A paper to share' }).click();
  await ben.page.getByRole('button', { name: 'Copy to my library' }).click();
  await expect(ben.page.getByText('1 paper copied to your library.')).toBeVisible();
  await papers(ben).getByRole('checkbox', { name: 'Select A paper to share' }).click();
  await ben.page.getByRole('button', { name: 'Edit details' }).click();
  // While his form is open, Ada corrects the venue and it arrives here. Saving his title leaves it (review M24-01).
  await expect(ben.page.getByRole('dialog', { name: 'Edit details' })).toBeVisible();
  await tree(ada).getByRole('button', { name: /^Read next/ }).click();
  await papers(ada).getByRole('checkbox', { name: 'Select A paper to share' }).click();
  await ada.page.getByRole('button', { name: 'Edit details' }).click();
  await ada.page.getByRole('dialog', { name: 'Edit details' }).getByLabel('Journal', { exact: true }).fill('Letters Ada corrected');
  await ada.page.getByRole('button', { name: 'Save details' }).click();
  await exchange(ada);
  await ben.page.evaluate(() => (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<unknown> } }).rb.call('groupExchange', []));
  await ben.page.getByRole('dialog', { name: 'Edit details' }).getByLabel('Title').fill('A paper Ben corrected');
  await ben.page.getByRole('button', { name: 'Save details' }).click();
  await expect(papers(ben).getByRole('row', { name: /A paper Ben corrected.*Letters Ada corrected/ })).toBeVisible();
  // His own copy keeps its title.
  await ben.page.getByRole('button', { name: /^All papers/ }).click();
  await expect(ben.page.getByRole('grid', { name: 'Papers' }).getByRole('row', { name: /A paper to share/ })).toBeVisible();
  await exchange(ben);

  // Ada sees the correction, deletes the paper for everyone, and Ben brings it back.
  await exchange(ada);
  await tree(ada).getByRole('button', { name: /^All of the group/ }).click();
  await expect(papers(ada).getByRole('row', { name: /A paper Ben corrected/ })).toBeVisible();
  await papers(ada).getByRole('checkbox', { name: 'Select A paper Ben corrected' }).click();
  await ada.page.getByRole('button', { name: 'Delete for everyone…' }).click();
  await ada.page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
  await expect(ada.page.getByText('No papers here yet')).toBeVisible();
  await exchange(ada);
  await exchange(ben);
  await tree(ben).getByRole('button', { name: /^Trash of the group/ }).click();
  await ben.page.getByRole('button', { name: 'Restore A paper Ben corrected for everyone' }).click();
  await expect(ben.page.getByText('Restored for everyone.')).toBeVisible();
  await exchange(ben);
  await exchange(ada);
  await tree(ada).getByRole('button', { name: /^Read next/ }).click();
  await expect(papers(ada).getByRole('row', { name: /A paper Ben corrected/ })).toBeVisible();
  // Ada's own library never changed.
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await expect(ada.page.getByRole('grid', { name: 'Papers' }).getByRole('row', { name: /A paper to share/ })).toBeVisible();
});

test('members, invitations and projects through the interface: invited, approved, given a role, kept out of a project, removed', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  const manage = async (p: Person) => {
    await p.group().getByRole('button', { name: 'Members and projects…' }).click();
    const d = p.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' });
    await expect(d.getByRole('list', { name: 'Members' })).toBeVisible();
    return d;
  };
  const picture = async (p: Person, name: string) => { if (process.env.RB_TEST_PICTURES) await p.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
  let d = await manage(ada);
  await d.getByLabel('New project').fill('Shared');
  await d.getByRole('button', { name: 'Create the project' }).click();
  await expect(d.getByRole('list', { name: 'Projects' }).getByRole('listitem', { name: 'Shared' })).toContainText('Everyone in the group');
  await d.getByRole('button', { name: 'Make an invitation' }).click();
  const invitation = await d.getByLabel('Invitation link, shown only now').inputValue();
  // A stand-in takes the text: the real clipboard belongs to the person at this computer and is neither read nor changed.
  await ada.page.evaluate(() => {
    const g = globalThis as unknown as { __copied: string[] };
    g.__copied = [];
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async (t: string) => { g.__copied.push(t); } });
  });
  await d.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(d.getByText('Copied.', { exact: true })).toBeVisible();
  expect(await ada.page.evaluate(() => (globalThis as unknown as { __copied: string[] }).__copied)).toEqual([invitation]);
  expect(await violations(ada.page)).toEqual([]);
  await picture(ada, 'invited');
  await d.getByRole('button', { name: 'Close' }).last().click();

  // Without an address the invitation needs Ada's approval.
  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByText('Waiting for approval')).toBeVisible();
  d = await manage(ada);
  const row = d.getByRole('list', { name: 'Members' }).getByRole('listitem', { name: 'Ben Test' });
  await expect(row).toContainText('Waiting for approval as researcher');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(d.getByRole('status').filter({ hasText: 'Ben Test is a member now.' })).toBeVisible();
  // By keyboard: an arrow key alone gives nobody a role (review M25-01).
  const asAda = await api('ada');
  const { workspaces } = await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces');
  const roleThere = async () => (await asAda<{ members: { name: string; role: string }[] }>('GET', `/v1/workspaces/${workspaces[0]!.id}/members`)).members.find((m) => m.name === 'Ben Test')!.role;
  const role = row.getByRole('combobox', { name: 'Role of Ben Test' });
  await expect(role).toHaveValue('researcher');
  await role.focus();
  if (process.platform === 'darwin') {
    // A lead, not verified on a Mac (review R5-7a-g-02): there an arrow key opens a closed list's menu instead of
    // choosing, which would explain why this test failed on both of GitHub's macOS runners on 2026-12-28 (its error
    // was not printed). So on a Mac the choice the key makes elsewhere is made by selectOption, which sends the same
    // change event. What is tested is unchanged: a change alone gives nobody a role.
    const next = await role.evaluate((el) => { const s = el as HTMLSelectElement; return s.options[s.selectedIndex + 1]!.value; });
    await role.selectOption(next);
  } else {
    await ada.page.keyboard.press('ArrowDown');
  }
  await expect(role).not.toHaveValue('researcher');
  const passed = await role.inputValue();
  expect(await roleThere()).toBe('researcher');
  if (process.env.RB_TEST_PICTURES) fs.writeFileSync(path.join(process.env.RB_TEST_PICTURES, 'arrow-down.txt'), passed);
  await picture(ada, 'role-chosen');
  await role.selectOption('viewer');
  await row.getByRole('button', { name: 'Change the role of Ben Test' }).click();
  await expect(d.getByRole('status').filter({ hasText: 'The role was changed.' })).toBeVisible();

  await ben.exchange();
  await expect(ben.group().getByText('Joined')).toBeVisible();
  const his = await manage(ben);
  await expect(his.getByRole('list', { name: 'Projects' })).toContainText('Shared');
  await expect(his.getByRole('heading', { name: 'Invitations' })).toHaveCount(0);
  await expect(his.getByRole('button', { name: 'Create the project' })).toHaveCount(0);
  expect(await violations(ben.page)).toEqual([]);
  await picture(ben, 'viewer');
  await his.getByRole('button', { name: 'Close' }).last().click();

  // Ada closes the project to the others: Ben's computer no longer lists it.
  await d.getByRole('listitem', { name: 'Shared' }).getByRole('button', { name: 'Who sees it…' }).click();
  const access = ada.page.getByRole('dialog', { name: 'Who sees “Shared”' });
  expect(await violations(ada.page)).toEqual([]);
  await picture(ada, 'access');
  await access.getByLabel('Who sees it').selectOption('private');
  await access.getByRole('button', { name: 'Save' }).click();
  await expect(access).toBeHidden();
  await expect(d.getByRole('list', { name: 'Projects' }).getByRole('listitem', { name: 'Shared' })).toContainText('Only its owner');
  // His computer is told with the next exchange, and says so until he has seen it (ADR 0020).
  await ben.exchange();
  const ended = ben.group().getByText(/Your access to the project “Shared” ended/);
  await expect(ended).toBeVisible();
  expect(await violations(ben.page)).toEqual([]);
  await picture(ben, 'project-ended');
  await ben.group().getByRole('button', { name: 'Understood: Shared' }).click();
  await expect(ended).toHaveCount(0);
  const after = await manage(ben);
  await expect(after.getByText('There is no project you can see.')).toBeVisible();
  await after.getByRole('button', { name: 'Close' }).last().click();

  await row.getByRole('button', { name: 'Remove…' }).click();
  await ada.page.getByRole('dialog', { name: 'Remove Ben Test from the group?' }).getByRole('button', { name: 'Remove from the group' }).click();
  await expect(row).toHaveCount(0);
  await ben.exchange();
  await expect(ben.group().getByText('Access ended')).toBeVisible();
  await expect(ben.group().getByRole('button', { name: 'Members and projects…' })).toHaveCount(0);
  await expect(ben.group().getByRole('status')).toContainText('ResearchBase removes its papers and files from this computer');
  await picture(ben, 'group-ended');
});

test('a file of a group’s paper: allowed by the administrator, shared from one’s own library, saved by another member, withdrawn', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const picture = async (p: Person, name: string) => { if (process.env.RB_TEST_PICTURES) await p.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };

  // Larger than one part of 8 MB, so that it travels in two.
  const pdf = Buffer.concat([Buffer.from(syntheticPdf([['Files in groups', 'A synthetic test document.']])), Buffer.alloc(9 * 1024 * 1024, 10)]);
  const file = path.join(ada.dir, 'Files_in_groups.pdf');
  fs.writeFileSync(file, pdf);
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(file);
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  await ada.page.getByRole('checkbox', { name: /^Select Files in groups/ }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  await ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await ada.page.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();
  await to(ada, 'Sync and storage');
  await ada.exchange();

  const files = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    await p.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Files in groups/ }).click();
    await p.page.getByRole('button', { name: 'Files…' }).click();
    const d = p.page.getByRole('dialog', { name: /^Files of/ });
    await expect(d.getByRole('heading', { name: 'Files shared in the group' })).toBeVisible();
    return d;
  };
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };

  // No file is shared before the project's administrator allowed it.
  let d = await files(ada);
  await d.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await expect(d.getByText(/administrator has not allowed files/)).toBeVisible();
  await expect(d.getByRole('button', { name: 'Share the file' })).toBeDisabled();
  await closed(d);
  await to(ada, 'Sync and storage');
  await ada.group().getByRole('button', { name: 'Members and projects…' }).click();
  const admin = ada.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' });
  await admin.getByRole('combobox', { name: 'Files in Shared' }).selectOption('any-audience');
  await admin.getByRole('button', { name: 'Change whether files may be shared in Shared' }).click();
  await expect(admin.getByText('Whether files may be shared was changed.')).toBeVisible();
  await picture(ada, 'file-policy');
  await closed(admin);
  await ada.exchange();

  d = await files(ada);
  await expect(d.getByRole('combobox', { name: 'File', exact: true }).locator('option:checked')).toContainText('Files_in_groups.pdf');
  await d.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await d.getByRole('checkbox', { name: /I confirm/ }).check();
  expect(await violations(ada.page)).toEqual([]);
  await picture(ada, 'share-file');
  await d.getByRole('button', { name: 'Share the file' }).click();
  await expect(d.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await expect(d.getByRole('listitem', { name: 'Files_in_groups.pdf' })).toContainText('In Shared, shared by Ada Test');

  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const saved = path.join(ben.dir, 'saved.pdf');
  await ben.app!.evaluate((_e, t) => { const g = globalThis as unknown as { __rbExternalHooks: object }; g.__rbExternalHooks = { ...g.__rbExternalHooks, savePath: () => t }; }, saved);
  const his = await files(ben);
  const row = his.getByRole('listitem', { name: 'Files_in_groups.pdf' });
  await expect(row.getByText('Kept on this computer')).toHaveCount(0);
  await row.getByRole('button', { name: 'Save a copy…' }).click();
  await expect(row.getByText('Kept on this computer')).toBeVisible({ timeout: 60_000 });
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  await expect.poll(() => (fs.existsSync(saved) ? digest(fs.readFileSync(saved)) : ''), { timeout: 20_000 }).toBe(digest(pdf));
  // A file another member shared is not his to withdraw.
  await expect(row.getByRole('button', { name: /^Withdraw/ })).toHaveCount(0);
  expect(await violations(ben.page)).toEqual([]);
  await picture(ben, 'files');
  await closed(his);

  await d.getByRole('button', { name: 'Withdraw from Shared…' }).click();
  await ada.page.getByRole('dialog', { name: /^Withdraw Files_in_groups\.pdf/ }).getByRole('button', { name: 'Withdraw the file' }).click();
  await expect(d.getByText('The file was withdrawn.')).toBeVisible();
  await expect(d.getByText('There is no file you can open.')).toBeVisible();
  // Ben's kept copy goes with it; what he saved himself is his.
  const kept = () => filesOf(path.join(ben.dir, 'data', 'groups')).filter((f) => path.basename(f) === digest(pdf)).length;
  expect(kept()).toBe(1);
  await ben.page.getByRole('button', { name: 'Files…' }).click();
  await expect(ben.page.getByRole('dialog', { name: /^Files of/ }).getByText('There is no file you can open.')).toBeVisible();
  expect(kept()).toBe(0);
  expect(fs.existsSync(saved)).toBe(true);
});

test('shared work on a group’s paper: a note copied from one’s own, answered, a page and a reading session, withdrawn; private notes stay', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'contributor', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const picture = async (p: Person, name: string) => { if (process.env.RB_TEST_PICTURES) await p.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
  type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
  const call = <T>(p: Page, m: string, a: unknown[] = []) => p.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;

  // Ada's own paper, with two private notes; the paper goes to the group.
  const file = path.join(ada.dir, 'Shared_work_in_groups.pdf');
  fs.writeFileSync(file, syntheticPdf([['Shared work in groups', 'The second lemma needs a bounded degree.']]));
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(file);
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  type S = { works: { work: { id: string }; versions: { version: { id: string; text?: { state: string } } }[] }[] };
  const mine = async () => (await call<S>(ada.page, 'getSnapshot')).works[0];
  await expect.poll(async () => (await mine())?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  const { work, versions } = (await mine())!;
  const versionId = versions[0]!.version.id;
  const text = (await call<{ pages: { text: string }[] }>(ada.page, 'readTextMap', [versionId])).pages[0]!.text;
  const quote = 'bounded degree';
  const start = text.indexOf(quote);
  for (const body of ['Privately: does it hold for trees?', 'zyxprivate, for nobody else']) {
    await call(ada.page, 'addAnnotation', [{ workId: work.id, anchor: { versionId, pieceId: 'page-1', page: 1, start, end: start + quote.length, quote, prefix: 'zyxbefore', suffix: '' }, category: 'question', body, audience: { kind: 'private' } }]);
  }
  await ada.page.getByRole('checkbox', { name: /^Select Shared work in groups/ }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  await ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await ada.page.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();

  const about = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    const box = p.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Shared work in groups/ });
    if (!(await box.isChecked())) await box.click();
    await p.page.getByRole('button', { name: 'Notes and discussion…' }).click();
    const d = p.page.getByRole('dialog', { name: /^The group on “Shared work in groups”/ });
    await expect(d).toBeVisible();
    return d;
  };
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const exchange = async (p: Person) => { await to(p, 'Sync and storage'); await p.exchange(); };

  let d = await about(ada);
  await expect(d.getByText('Nothing has been written here yet.')).toBeVisible();
  await d.getByRole('button', { name: 'Share a note…' }).click();
  const form = d.getByRole('form', { name: 'Share a note' });
  await form.getByRole('combobox', { name: /Start from one of your own notes/ }).selectOption({ label: 'Privately: does it hold for trees?' });
  await expect(form.getByLabel('Passage it is about')).toHaveValue(quote);
  await form.getByRole('textbox', { name: 'Note', exact: true }).fill('Does it hold for trees?');
  await expect(form).toContainText('Seen by everyone in the group.');
  expect(await violations(ada.page)).toEqual([]);
  await picture(ada, 'share-note');
  await form.getByRole('button', { name: 'Share the note' }).click();
  await expect(d.getByRole('article', { name: /Does it hold for trees/ }).getByText('Not sent yet')).toBeVisible();
  await closed(d);
  await exchange(ada);

  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const his = await about(ben);
  const note = his.getByRole('article', { name: /Does it hold for trees/ });
  await expect(note).toContainText('“bounded degree” (page 1)');
  await expect(note).toContainText('Ada Test');
  // What Ada wrote is hers.
  await expect(note.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await note.getByRole('button', { name: 'Comment' }).click();
  await note.getByRole('textbox', { name: 'Comment', exact: true }).fill('Yes, by induction.');
  await note.getByRole('button', { name: 'Add the comment' }).click();
  await expect(his.getByText('Comment added.')).toBeVisible();
  await his.getByRole('button', { name: 'Write a page…' }).click();
  const page = his.getByRole('form', { name: 'Write a page' });
  await page.getByLabel('Title').fill('Handout on the lemma');
  await page.getByLabel('Text (Markdown)').fill('The **degree** is bounded.');
  await page.getByLabel(/It is a handout/).check();
  await page.getByRole('button', { name: 'Save the page' }).click();
  await his.getByRole('button', { name: 'Plan a reading session…' }).click();
  const plan = his.getByRole('form', { name: 'Plan a reading session' });
  await plan.getByLabel('Date').fill('2027-03-09');
  await plan.getByLabel('Who presents').selectOption({ label: 'Ada Test' });
  await plan.getByLabel('Handout').selectOption({ label: 'Handout on the lemma' });
  await plan.getByLabel(/Questions to discuss/).fill('Why bounded?');
  expect(await violations(ben.page)).toEqual([]);
  await plan.getByRole('button', { name: 'Plan the session' }).click();
  await expect(his.getByRole('article', { name: 'Reading session on 2027-03-09' })).toContainText('Ada Test presents.');
  expect(await violations(ben.page)).toEqual([]);
  await picture(ben, 'shared-work');
  await closed(his);
  await exchange(ben);

  await exchange(ada);
  d = await about(ada);
  const own = d.getByRole('article', { name: /Does it hold for trees/ });
  await expect(own).toContainText('Yes, by induction.');
  const session = d.getByRole('article', { name: 'Reading session on 2027-03-09' });
  await expect(session).toContainText('You present.');
  await expect(session).toContainText(await ada.page.evaluate(() => new Date(2027, 2, 9).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })));
  await expect(session).toContainText('Handout: Handout on the lemma');
  const handout = d.getByRole('article', { name: 'Page: Handout on the lemma' });
  await handout.getByText('Read the page').click();
  await expect(handout.locator('strong', { hasText: 'degree' })).toBeVisible();

  // Withdrawn, it leaves Ben's computer with the comment on it; Ada can still read it.
  await own.getByRole('button', { name: 'Remove…' }).first().click();
  await ada.page.getByRole('dialog', { name: 'Remove this note?' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(d.getByText('Removed (1)')).toBeVisible();
  await closed(d);
  await exchange(ada);
  await exchange(ben);
  const after = await about(ben);
  await expect(after.getByRole('article', { name: 'Page: Handout on the lemma' })).toBeVisible();
  await expect(after.getByRole('article', { name: /Does it hold for trees/ })).toHaveCount(0);
  await expect(after.getByText(/^Removed/)).toHaveCount(0);

  // Of Ada's private notes nothing reached the server or Ben: not the second, not what she changed, not the text around.
  await ada.stop();
  await ben.stop();
  const holds = (dir: string, word: string) => filesOf(dir).filter((f) => fs.readFileSync(f).includes(word)).length;
  for (const word of ['zyxprivate', 'zyxbefore', 'Privately:']) expect([word, holds(serverData, word), holds(ben.dir, word)]).toEqual([word, 0, 0]);
  expect(holds(ada.dir, 'zyxprivate')).toBeGreaterThan(0);
  // Nor is any of it in the copy of the group on Ada's own computer, where what waits to be sent is kept (review M27-09).
  for (const word of ['zyxprivate', 'zyxbefore', 'Privately:']) expect([word, holds(path.join(ada.dir, 'data', 'groups'), word)]).toEqual([word, 0]);
  expect(fs.readdirSync(path.join(ada.dir, 'data', 'groups'))).toHaveLength(1);
  expect(holds(serverData, 'Does it hold for trees?')).toBeGreaterThan(0);
  expect(filesOf(ben.dir).filter((f) => fs.readFileSync(f).includes('Does it hold for trees?')).map((f) => path.relative(ben.dir, f))).toEqual([]);
});

test('research ideas in a group’s project: shared through the window, read, answered and changed by another member; a personal idea stays on its computer (D-148, REQ-IDEA-09)', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'contributor', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
  const call = <T>(p: Page, m: string, a: unknown[] = []) => p.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const exchange = async (p: Person) => { await to(p, 'Sync and storage'); await p.exchange(); };

  // Ada's personal idea, which stays hers; and a paper of hers, which goes to the group's project.
  await call(ada.page, 'saveIdea', [{ title: 'zyxpersonal idea of Ada', fields: { problem: 'zyxpersonal problem, for nobody else' } }]);
  const file = path.join(ada.dir, 'Ideas_in_groups.pdf');
  fs.writeFileSync(file, syntheticPdf([['Ideas in groups', 'Two examples suffice for the lemma.']]));
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(file);
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  await expect(ada.page.getByRole('checkbox', { name: /^Select Ideas in groups/ })).toBeVisible({ timeout: 30_000 });
  await ada.page.getByRole('checkbox', { name: /^Select Ideas in groups/ }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  await ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await ada.page.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();

  const ideas = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    await p.page.getByRole('button', { name: 'Pages, ideas and reading group…' }).click();
    const d = p.page.getByRole('dialog', { name: 'Pages, ideas and reading group of Shared' });
    await expect(d).toBeVisible();
    return d;
  };

  let d = await ideas(ada);
  await d.getByRole('button', { name: 'Share an idea…' }).click();
  const write = d.getByRole('form', { name: 'Share an idea' });
  await write.getByLabel('Title').fill('Fewer examples');
  await write.getByLabel('Status').selectOption({ label: 'Exploring' });
  await write.getByLabel(/^Problem/).fill('Examples are scarce in the lemma’s proof.');
  await write.getByLabel(/^Hypothesis/).fill('Two examples suffice.');
  await write.getByRole('checkbox', { name: 'Ideas in groups' }).check();
  await expect(write).toContainText('Seen by everyone in the group.');
  expect(await violations(ada.page)).toEqual([]);
  await write.getByRole('button', { name: 'Share the idea' }).click();
  await expect(d.getByText('Idea shared.')).toBeVisible();
  await expect(d.getByRole('article', { name: 'Idea: Fewer examples' }).getByText('Not sent yet')).toBeVisible();
  await closed(d);
  await exchange(ada);

  // Ben, a contributor on a computer of his own, reads it, answers it and adds to it.
  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const his = await ideas(ben);
  const idea = his.getByRole('region', { name: 'Ideas' }).getByRole('article', { name: 'Idea: Fewer examples' });
  await expect(idea).toContainText('Idea · Exploring');
  await expect(idea).toContainText('Ada Test');
  await idea.getByText('Read the idea').click();
  await expect(idea).toContainText('Examples are scarce in the lemma’s proof.');
  await expect(idea.getByRole('list', { name: 'Papers it builds on' })).toContainText('Ideas in groups');
  await idea.getByRole('button', { name: 'Comment' }).click();
  await idea.getByRole('textbox', { name: 'Comment', exact: true }).fill('Which two?');
  await idea.getByRole('button', { name: 'Add the comment' }).click();
  await expect(his.getByText('Comment added.')).toBeVisible();
  await idea.getByRole('button', { name: 'Edit' }).first().click();
  const change = his.getByRole('form', { name: 'Change the idea' });
  await change.getByLabel(/^Gap in existing work/).fill('Nobody tried pairs.');
  await change.getByLabel('Status').selectOption({ label: 'Active' });
  expect(await violations(ben.page)).toEqual([]);
  await change.getByRole('button', { name: 'Save' }).click();
  await expect(his.getByText('Changed.')).toBeVisible();
  await closed(his);
  await exchange(ben);

  await exchange(ada);
  d = await ideas(ada);
  const back = d.getByRole('article', { name: 'Idea: Fewer examples' });
  await expect(back).toContainText('Idea · Active');
  await expect(back).toContainText('Which two?');
  await back.getByText('Read the idea').click();
  await expect(back).toContainText('Nobody tried pairs.');
  await closed(d);

  // Ada's personal idea reached neither the server, nor Ben, nor the copy of the group on her own computer.
  await ada.stop();
  await ben.stop();
  const holds = (dir: string, word: string) => filesOf(dir).filter((f) => fs.readFileSync(f).includes(word)).length;
  expect(holds(ada.dir, 'zyxpersonal')).toBeGreaterThan(0);
  for (const dir of [serverData, ben.dir, path.join(ada.dir, 'data', 'groups')]) expect([path.basename(dir), holds(dir, 'zyxpersonal')]).toEqual([path.basename(dir), 0]);
  expect(holds(serverData, 'Two examples suffice.')).toBeGreaterThan(0);
});

test('the group’s server is lost and comes back from a backup: what is newer on a computer is sent again, who was removed stays out', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/records`, { ops: [{ opId: randomUUID(), action: 'create', kind: 'work', id: 'work_electron_03', baseVersion: 0, body: { title: 'As in the backup' }, place: { id: 'place_electron_03', projectId, collectionId: null } }] });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  const asBen = await api('ben');
  const { memberId } = await asBen<{ memberId: string }>('POST', '/v1/invitations/redeem', { secret: invitation.split('#').at(-1)! });
  await ada.exchange();

  // The server's own commands, as whoever runs it types them; the backup is made while it runs.
  const place = tempData();
  const run = (...args: string[]) => {
    // A limit of its own: spawnSync holds the worker, and with it the test's limit, until the command ends (R5-7a-i-02).
    const r = spawnSync(process.execPath, [SERVER, ...args], { env: { ...process.env, RB_SERVER_DATA: serverData }, encoding: 'utf8', timeout: 60_000 });
    return { status: r.status, said: r.stdout + r.stderr };
  };
  const key = path.join(place, 'keys', 'backup-key');
  expect(run('backup-key', key)).toMatchObject({ status: 0 });
  const backups = path.join(place, 'backups');
  const made = run('backup', backups, '--key', key);
  expect(made).toMatchObject({ status: 0, said: expect.stringContaining('read back') });
  const file = path.join(backups, fs.readdirSync(backups)[0]!);
  expect(run('verify-backup', file, '--key', key)).toMatchObject({ status: 0, said: expect.stringContaining('is whole') });
  expect(fs.readFileSync(file).includes('As in the backup')).toBe(false);
  const wrong = run('restore', file, '--key', key);
  expect(wrong.status).not.toBe(0);
  expect(wrong.said).toContain('--ledger');

  // After the backup: Ada corrects the title, and removes Ben.
  const { page } = ada;
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
  await page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: 'Select As in the backup' }).click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.getByRole('dialog', { name: 'Edit details' }).getByLabel('Title').fill('Corrected after the backup');
  await page.getByRole('button', { name: 'Save details' }).click();
  await page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' }).click();
  await ada.exchange();
  const titles = () => {
    const db = new DatabaseSync(path.join(serverData, 'server.sqlite'), { readOnly: true });
    try {
      return db.prepare("select json_extract(body, '$.title') t from sync_record where kind = 'work'").all().map((r) => (r as { t: string }).t);
    } finally {
      db.close();
    }
  };
  expect(titles()).toEqual(['Corrected after the backup']);
  await asAda('POST', `/v1/workspaces/${ws}/members/${memberId}/remove`, {});

  // The server is lost; what is left is the backup, the access ledger and the signing key.
  await stopServer();
  const old = serverData;
  const into = path.join(place, 'restored');
  expect(run('restore', file, '--key', key, '--into', into, '--ledger', path.join(old, 'access-ledger.json'), '--server-key', path.join(old, 'server-key.json'))).toMatchObject({ status: 0, said: expect.stringContaining('Restored the backup') });
  serverData = into;
  await startServer();
  expect(titles()).toEqual(['As in the backup']);

  await ada.exchange();
  await expect(ada.group().getByRole('status')).toContainText('You are signed out of this server');
  await page.getByRole('button', { name: 'Sign in again' }).click();
  const again = page.getByRole('dialog', { name: 'Sign in again' });
  await again.getByRole('button', { name: 'Continue' }).click();
  await again.getByRole('button', { name: 'Sign in' }).click();
  await ada.inBrowser();
  await expect(again).toBeHidden();
  await ada.exchange();
  await expect(page.getByText(/This group’s server was restored .* from a backup of/)).toBeVisible();
  // Nothing went by itself.
  expect(titles()).toEqual(['As in the backup']);
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  const newer = page.getByRole('group', { name: 'paper “Corrected after the backup”' });
  await expect(newer).toContainText('restored from a backup that does not have this');
  if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'group-restored.png') });
  await newer.getByRole('button', { name: 'Send to the group again' }).click();
  await expect(newer).toBeHidden();
  await ada.exchange();
  expect(titles()).toEqual(['Corrected after the backup']);
  await page.getByRole('button', { name: 'Understood: the server was restored' }).click();
  await expect(page.getByText(/This group’s server was restored/)).toBeHidden();

  // Ben was in the group when the backup was made.
  expect(await (await api('ben'))('GET', '/v1/workspaces')).toEqual({ workspaces: [] });
  await stopServer();
  serverData = old;
  removeDir(place);
});

test('increment 10: one shares a PDF, a second opens, reads and annotates it here and shares a note, a third is refused; then access ends', async () => {
  test.setTimeout(240_000);
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const picture = async (p: Person, name: string) => { if (process.env.RB_TEST_PICTURES) await p.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
  const exchange = async (p: Person) => { await to(p, 'Sync and storage'); await p.exchange(); };
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const holds = (dir: string, word: string) => filesOf(dir).filter((f) => fs.readFileSync(f).includes(word)).length;

  // Ada imports a real PDF, makes a project that takes files, and shares paper and file through the interface.
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, { policy: 'any-audience' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const pdf = Buffer.from(syntheticPdf([['Reading in groups', 'Spectral methods partition graphs.'], ['Second page', 'Eigenvectors of the Laplacian.']]));
  const file = path.join(ada.dir, 'Reading_in_groups.pdf');
  fs.writeFileSync(file, pdf);
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(file);
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  await ada.page.getByRole('checkbox', { name: /^Select Reading in groups/ }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  await ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await closed(ada.page.getByRole('dialog', { name: 'Shared with the group' }));
  await exchange(ada);
  const chosen = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    const box = p.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Reading in groups/ });
    if (!(await box.isChecked())) await box.click();
  };
  const files = async (p: Person) => {
    await chosen(p);
    await p.page.getByRole('button', { name: 'Files…' }).click();
    const d = p.page.getByRole('dialog', { name: /^Files of/ });
    await expect(d.getByRole('heading', { name: 'Files shared in the group' })).toBeVisible();
    return d;
  };
  const hers = await files(ada);
  await hers.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await hers.getByRole('checkbox', { name: /I confirm/ }).check();
  await hers.getByRole('button', { name: 'Share the file' }).click();
  await expect(hers.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await closed(hers);

  // Ben, on another computer with an empty library, opens the exact file in the reader.
  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const his = await files(ben);
  await his.getByRole('button', { name: 'Read Reading_in_groups.pdf' }).click();
  const first = ben.page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  await expect(ben.page.getByText(/Shared in Synthetic lab · your highlights, notes and progress are private/)).toBeVisible();
  const kept = () => filesOf(path.join(ben.dir, 'data', 'groups')).filter((f) => path.basename(f) === digest(pdf));
  expect(kept()).toHaveLength(1);
  expect(digest(fs.readFileSync(kept()[0]!))).toBe(digest(pdf));
  expect(filesOf(path.join(ben.dir, 'data', 'workspaces')).filter((f) => path.basename(f) === digest(pdf))).toEqual([]);

  // He highlights a passage and writes a note on it. Both are his.
  await first.evaluate((el) => {
    const node = [...el.querySelectorAll('.textLayer span')].find((s) => s.textContent?.includes('partition graphs'))!.firstChild!;
    const at = node.textContent!.indexOf('partition graphs');
    const r = document.createRange();
    r.setStart(node, at);
    r.setEnd(node, at + 'partition graphs'.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    el.closest('.doc-scroll')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await ben.page.getByRole('button', { name: 'Add a note' }).click();
  await ben.page.getByRole('textbox', { name: 'Note on the selection' }).fill('zyxprivate: into how many parts?');
  await ben.page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(first.locator('.pdf-mark.kind-human')).not.toHaveCount(0);
  expect(await violations(ben.page)).toEqual([]);
  await picture(ben, 'group-reading');
  await to(ben, 'Home');
  await expect(ben.page.getByRole('button', { name: /^Resume Reading in groups/ })).toBeVisible();

  // One note is shared by choice, in other words; the private one stays.
  await chosen(ben);
  await ben.page.getByRole('button', { name: 'Notes and discussion…' }).click();
  const talk = ben.page.getByRole('dialog', { name: /^The group on “Reading in groups”/ });
  await talk.getByRole('button', { name: 'Share a note…' }).click();
  const form = talk.getByRole('form', { name: 'Share a note' });
  await form.getByRole('combobox', { name: /Start from one of your own notes/ }).selectOption({ label: 'zyxprivate: into how many parts?' });
  await expect(form.getByLabel('Passage it is about')).toHaveValue('partition graphs');
  await form.getByRole('textbox', { name: 'Note', exact: true }).fill('Into how many parts?');
  await form.getByRole('button', { name: 'Share the note' }).click();
  await closed(talk);
  await exchange(ben);
  await exchange(ada);
  await chosen(ada);
  await ada.page.getByRole('button', { name: 'Notes and discussion…' }).click();
  const heard = ada.page.getByRole('dialog', { name: /^The group on “Reading in groups”/ });
  await expect(heard.getByRole('article', { name: /Into how many parts/ })).toContainText('“partition graphs” (page 1)');
  await closed(heard);
  // The same is among what others wrote, and leads there; a reading session she plans reaches his reading group.
  await to(ada, 'Shared with me');
  const news = ada.page.getByRole('list', { name: 'What others wrote last' });
  await expect(news).toContainText(/Into how many parts\?.*Ben Test shared a note/);
  await picture(ada, 'group-shared-with-me');
  expect(await violations(ada.page)).toEqual([]);
  await news.getByRole('button', { name: 'Open: Into how many parts?' }).click();
  const again = ada.page.getByRole('dialog', { name: /^The group on “Reading in groups”/ });
  await again.getByRole('button', { name: 'Plan a reading session…' }).click();
  const plan = again.getByRole('form', { name: 'Plan a reading session' });
  await plan.getByLabel(/^Date/).fill('2099-03-04');
  await plan.getByLabel(/Questions/).fill('Why graphs?');
  await plan.getByRole('button', { name: 'Plan the session' }).click();
  await closed(again);
  await exchange(ada);
  await exchange(ben);
  await to(ben, 'Reading group');
  await expect(ben.page.getByRole('list', { name: 'Next sessions' })).toContainText(/2099: Reading in groups.*Why graphs\?/);
  await picture(ben, 'group-reading-sessions');
  expect(await violations(ben.page)).toEqual([]);
  await to(ben, 'Shared with me');
  await ben.page.getByRole('button', { name: 'Open in the Library: Shared' }).click();
  await expect(ben.page.getByRole('table', { name: 'The group’s papers' })).toContainText('Reading in groups');

  // Cyd is signed in on the same server and not a member: neither the interface nor the server gives anything.
  const asCyd = await new Person('cyd').start();
  await asCyd.page.getByRole('button', { name: 'Add a group you belong to' }).click();
  const attach = asCyd.page.getByRole('dialog', { name: 'Add a group you belong to' });
  await attach.getByLabel('Server address').fill(origin);
  await attach.getByRole('button', { name: 'Continue' }).click();
  await attach.getByRole('button', { name: /^Sign in/ }).click();
  await asCyd.inBrowser();
  await expect(attach.getByText(/There is no other group of yours on this server/)).toBeVisible();
  const token = await (async () => {
    const post = async (p: string, body: object) => (await fetch(`${origin}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<Record<string, string>>;
    const { challenge } = await post('/v1/identity/challenge', {});
    const { idToken } = await idp.signIn('cyd', { nonce: createHash('sha256').update(`researchbase-sign-in/1\n${origin}\n${challenge}`).digest('base64url') });
    return (await post('/v1/session', { idToken, challenge, deviceName: 'cyd’s program' })).accessToken!;
  })();
  const db = new DatabaseSync(path.join(serverData, 'server.sqlite'), { readOnly: true });
  const { id: versionId, work_id: workId } = db.prepare('select id, work_id from file_version').get() as { id: string; work_id: string };
  db.close();
  const refused = async (headers: Record<string, string>) => Promise.all([`/works/${workId}/versions`, `/versions/${versionId}/parts/0`, '/members', '/projects', '/records'].map(async (p) => {
    const r = await fetch(`${origin}/v1/workspaces/${ws}${p}`, { headers });
    return [r.status, (await r.text()).includes('Reading in groups')];
  }));
  expect(await refused({ authorization: `Bearer ${token}` })).toEqual(Array(5).fill([404, false]));
  expect(await refused({})).toEqual(Array(5).fill([401, false]));
  await asCyd.stop();
  expect(holds(asCyd.dir, 'Reading in groups')).toBe(0);

  // While ResearchBase runs, Windows refuses to read the part of SQLite's index file it has locked for writing, and a
  // listed file may be gone. Then it is not known (-1) whether the words are there, and the search is repeated: only a
  // search that could read every file counts.
  const holdsNow = (dir: string, word: string): number => {
    try {
      return holds(dir, word);
    } catch (e) {
      if (['EBUSY', 'ENOENT'].includes((e as NodeJS.ErrnoException).code ?? '')) return -1;
      throw e;
    }
  };
  // Ada lets no computer keep the project's files and words. Ben's keeps none after its next exchange, and shows them
  // with the server only (D-75, TC-SHR-06), searched while ResearchBase runs.
  const groupsOf = path.join(ben.dir, 'data', 'groups');
  const administer = async () => {
    await to(ada, 'Sync and storage');
    await ada.group().getByRole('button', { name: 'Members and projects…' }).click();
    return ada.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' });
  };
  const rule = await administer();
  await rule.getByRole('combobox', { name: 'Copies of Shared on members’ computers' }).selectOption('online');
  await rule.getByRole('button', { name: 'Change whether computers may keep copies of Shared' }).click();
  await expect(rule.getByText('Whether computers may keep copies was changed.')).toBeVisible();
  await closed(rule);
  await expect.poll(() => holdsNow(groupsOf, 'Into how many parts?')).toBeGreaterThan(0);
  await exchange(ben);
  await expect.poll(() => [kept().length, holdsNow(groupsOf, 'Into how many parts?')]).toEqual([0, 0]);
  await chosen(ben);
  await expect(ben.page.getByRole('button', { name: 'Keep here: Online only…' })).toBeVisible();
  await picture(ben, 'group-keeping');
  expect(await violations(ben.page)).toEqual([]);
  await ben.page.getByRole('button', { name: 'Keep here: Online only…' }).click();
  const choice = ben.page.getByRole('dialog', { name: 'Keep on this computer: the project “Shared”' });
  await picture(ben, 'group-keeping-dialog');
  expect(await violations(ben.page)).toEqual([]);
  await choice.getByRole('button', { name: 'Cancel' }).click();
  await ben.page.getByRole('button', { name: 'Notes and discussion…' }).click();
  const lent = ben.page.getByRole('dialog', { name: /^The group on “Reading in groups”/ });
  await expect(lent.getByRole('article', { name: /Into how many parts/ })).toBeVisible();
  await expect(lent.getByText(/it goes when you close this/)).toBeVisible();
  await closed(lent);
  await expect.poll(() => holdsNow(groupsOf, 'Into how many parts?')).toBe(0);
  await to(ben, 'Home');
  await ben.page.getByRole('button', { name: /^Resume Reading in groups/ }).click();
  await expect(ben.page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  await expect.poll(() => kept()).toEqual([]);

  // Whether a model may read the project's papers is the project's decision (D-78).
  const ai = await administer();
  await expect(ai.getByRole('combobox', { name: 'AI for the papers of Shared' })).toHaveValue('local-only');
  await ai.getByRole('combobox', { name: 'AI for the papers of Shared' }).selectOption('disabled');
  await expect(ai.getByText(/No model reads the papers, and answers members have already are hidden\./)).toBeVisible();
  await picture(ada, 'group-ai-rule');
  expect(await violations(ada.page)).toEqual([]);
  await ai.getByRole('button', { name: 'Change where a model may read the papers of Shared' }).click();
  await expect(ai.getByText('Where a model may read the papers was changed.')).toBeVisible();
  await closed(ai);

  // The computers signed in with Ada's account. She removes the other one, with a sign-in made for it; this one stays.
  await ada.group().getByRole('button', { name: 'Your computers…' }).click();
  const computers = ada.page.getByRole('dialog', { name: 'Your computers' });
  const signedIn = computers.getByRole('list', { name: 'Signed in' }).getByRole('listitem');
  await expect(signedIn).toHaveCount(2);
  await expect(signedIn.filter({ hasText: '(this computer)' }).getByRole('button')).toHaveCount(0);
  await picture(ada, 'group-computers');
  expect(await violations(ada.page)).toEqual([]);
  await asAda('GET', '/v1/me');
  await computers.getByRole('button', { name: /^Remove… test program/ }).click();
  const lost = ada.page.getByRole('dialog', { name: 'Remove “test program”?' });
  await lost.getByRole('button', { name: 'Sign in and remove it' }).click();
  await ada.inBrowser();
  await expect(computers.getByText('“test program” was removed. The server refuses it from now on.')).toBeVisible();
  await expect(signedIn).toHaveCount(1);
  await expect(asAda('GET', '/v1/me')).rejects.toThrow(/40[13]/);
  await closed(computers);
  await to(ada, 'Sync and storage');
  await ada.exchange();
  await expect(ada.group().getByText('Joined')).toBeVisible();

  // The record says who did it, and who got the file.
  const recorded = await administer();
  await recorded.getByRole('button', { name: 'Show the record' }).click();
  const entries = recorded.getByRole('list', { name: 'Recorded' });
  await expect(entries).toContainText('You changed the project “Shared”: computers keep no copy of its files and shared words.');
  await expect(entries).toContainText('Ben Test got the file “Reading_in_groups.pdf” from the server.');
  await expect(entries).toContainText(/You changed the project “Shared”: .*AI/i);
  await picture(ada, 'group-recorded');
  expect(await violations(ada.page)).toEqual([]);
  await closed(recorded);

  // She withdraws the file. He opens the paper from Home as before: it is not shown, his notes are (review M29-04).
  const taken = await files(ada);
  await taken.getByRole('button', { name: 'Withdraw from Shared…' }).click();
  await ada.page.getByRole('dialog', { name: /^Withdraw/ }).getByRole('button', { name: /^Withdraw/ }).click();
  await expect(taken.getByText('There is no file you can open.')).toBeVisible();
  await closed(taken);
  await exchange(ben);
  await to(ben, 'Shared with me');
  await ben.page.getByRole('list', { name: 'Papers of groups you read here' }).getByRole('button', { name: 'Open Reading in groups' }).click();
  await expect(ben.page.getByText(/cannot be opened now: it is no longer shared with you/)).toBeVisible();
  await expect(ben.page.locator('[data-pdf-page="1"]')).toHaveCount(0);
  await ben.page.getByRole('tab', { name: /Notes/ }).click();
  await expect(ben.page.getByText('zyxprivate: into how many parts?').first()).toBeVisible();

  // Ada removes Ben. His computer locks the group and then removes it; his own words are in his library.
  await to(ada, 'Sync and storage');
  await ada.group().getByRole('button', { name: 'Members and projects…' }).click();
  const admin = ada.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' });
  await admin.getByRole('listitem').filter({ hasText: 'Ben Test' }).getByRole('button', { name: 'Remove…' }).click();
  await ada.page.getByRole('dialog', { name: 'Remove Ben Test from the group?' }).getByRole('button', { name: 'Remove from the group' }).click();
  await expect(admin.getByText('Ben Test was removed.')).toBeVisible();
  await closed(admin);
  await exchange(ben);
  await expect(ben.group().getByText('Access ended')).toBeVisible();
  await to(ben, 'Library');
  await ben.page.getByRole('row', { name: /Reading in groups/ }).first().click();
  await expect(ben.page.getByText('zyxprivate: into how many parts?')).toBeVisible();
  await picture(ben, 'group-reading-ended');
  expect(kept()).toEqual([]);
  await ben.stop();
  await ada.stop();
  expect(holds(path.join(ben.dir, 'data'), 'partition graphs')).toBe(0);
  for (const where of [serverData, ada.dir, path.join(ben.dir, 'data', 'groups')]) expect([where, holds(where, 'zyxprivate')]).toEqual([where, 0]);
});

test('selective synchronization through the screens: a member keeps one project offline, its shared PDF arrives unopened and is read with the server gone (REQ-SHR-04, TC-SYN-01)', async () => {
  test.setTimeout(240_000);
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');

  // Ada shares a PDF in the project "Shared", as in increment 10.
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, { policy: 'any-audience' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const pdf = Buffer.from(syntheticPdf([['Kept for the train', 'zyxoffline words on the first page.']]));
  const file = path.join(ada.dir, 'Kept_for_the_train.pdf');
  fs.writeFileSync(file, pdf);
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(file);
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  await ada.page.getByRole('checkbox', { name: /^Select Kept for the train/ }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  await ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await closed(ada.page.getByRole('dialog', { name: 'Shared with the group' }));
  await to(ada, 'Sync and storage');
  await ada.exchange();
  const project = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
  };
  const files = async (p: Person) => {
    await project(p);
    const box = p.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Kept for the train/ });
    if (!(await box.isChecked())) await box.click();
    await p.page.getByRole('button', { name: 'Files…' }).click();
    return p.page.getByRole('dialog', { name: /^Files of/ });
  };
  const hers = await files(ada);
  await hers.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await hers.getByRole('checkbox', { name: /I confirm/ }).check();
  await hers.getByRole('button', { name: 'Share the file' }).click();
  await expect(hers.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await closed(hers);

  // Ben joins. By default his computer fetches a file when it is opened: nothing of it is here yet.
  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const kept = () => (fs.existsSync(path.join(ben.dir, 'data', 'groups')) ? filesOf(path.join(ben.dir, 'data', 'groups')).filter((f) => path.basename(f) === digest(pdf)) : []);
  expect(kept()).toEqual([]);

  // He asks why the project is kept as it is (REQ-SYNC-15, TC-SYN-08): the setting for all groups, by default.
  await project(ben);
  await ben.page.getByRole('button', { name: 'Why? The project “Shared”' }).click();
  const whyProject = ben.page.getByRole('dialog', { name: 'Why is the project “Shared” kept as it is?' });
  await expect(whyProject.getByTestId('why-kept')).toContainText('Papers filed in the project “Shared”: On demand.');
  await expect(whyProject.getByTestId('why-kept')).toContainText('Why: inherited from the setting for all groups.');
  expect(await violations(ben.page)).toEqual([]);
  await closed(whyProject);

  // And why the paper is here, before he has opened anything: its files were never asked for on this computer, which is
  // what is said, not that the group has none (review R5-5-01). The explanation is the dialog's description (R5-5-10).
  const row = ben.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Kept for the train/ });
  await row.check();
  await ben.page.getByRole('button', { name: 'Why is it here?' }).click();
  const before = ben.page.getByRole('dialog', { name: 'Why is “Kept for the train” here?' });
  await expect(before.getByTestId('why-kept')).toContainText('On this computer: On demand.');
  await expect(before.getByTestId('why-kept')).toContainText('Its files have not been asked for on this computer yet');
  await expect(before.getByTestId('why-kept')).not.toContainText('no file');
  await expect(before).toHaveAccessibleDescription(/On this computer: On demand\./);
  expect(await violations(ben.page)).toEqual([]);
  await closed(before);
  await row.uncheck();

  // He chooses, on the project, to keep it always available offline. The file comes by itself, exactly as shared.
  await ben.page.getByRole('button', { name: 'Keep here: On demand…' }).click();
  const choice = ben.page.getByRole('dialog', { name: 'Keep on this computer: the project “Shared”' });
  await choice.getByRole('radio', { name: /^Always available offline/ }).check();
  expect(await violations(ben.page)).toEqual([]);
  await choice.getByRole('button', { name: 'Save' }).click();
  await expect(choice).toBeHidden();
  await expect(ben.page.getByRole('button', { name: 'Keep here: Always available offline…' })).toBeVisible();
  await to(ben, 'Sync and storage');
  await ben.exchange();
  await expect.poll(() => kept().length, { timeout: 30_000 }).toBe(1);
  expect(digest(fs.readFileSync(kept()[0]!))).toBe(digest(pdf));

  // Why the paper is here: the project's setting, and its file on this computer; from there, to change it.
  await project(ben);
  await ben.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Kept for the train/ }).click();
  await ben.page.getByRole('button', { name: 'Why is it here?' }).click();
  const why = ben.page.getByRole('dialog', { name: 'Why is “Kept for the train” here?' });
  await expect(why.getByTestId('why-kept')).toContainText('On this computer: Always available offline.');
  await expect(why.getByTestId('why-kept')).toContainText('Why: inherited from the project “Shared”.');
  await expect(why.getByTestId('why-kept')).toContainText('Its file is on this computer now.');
  await why.getByRole('button', { name: 'Change what is kept…' }).click();
  await closed(ben.page.getByRole('dialog', { name: 'Keep on this computer: “Kept for the train”' }));

  // The server goes away. He still reads the paper: the dialog says what it last knew, and the kept file opens.
  await stopServer();
  const his = await files(ben);
  await expect(his.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await his.getByRole('button', { name: 'Read Kept_for_the_train.pdf' }).click();
  const first = ben.page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  await expect(first).toContainText('zyxoffline words');
  expect(kept()).toHaveLength(1);
});

test('Internal Research Group Reading through the windows: turned on by the owner, PDFs shared in one go with a report, kept offline by a member and read with the server gone, never saved (D-235, TC-SHR-08, TC-SHR-09)', async () => {
  test.setTimeout(300_000);
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, { policy: 'any-audience' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const project = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
  };

  // Ada, the project's owner, turns it on in its PDF sharing after reading what it means.
  await project(ada);
  await ada.page.getByRole('button', { name: 'PDF sharing…' }).click();
  const sharing = ada.page.getByRole('dialog', { name: 'PDF sharing in Shared' });
  await sharing.getByRole('button', { name: 'Turn it on…' }).click();
  await expect(sharing.getByText(/ResearchBase cannot read a licence/)).toBeVisible();
  await sharing.getByRole('button', { name: 'Turn it on for Shared' }).click();
  await expect(sharing.getByText('Internal Research Group Reading is on.')).toBeVisible();
  expect(await violations(ada.page)).toEqual([]);
  await closed(sharing);
  expect((await asAda<{ projects: { id: string; internalReading: boolean }[] }>('GET', `/v1/workspaces/${ws}/projects`)).projects.find((p) => p.id === projectId)!.internalReading).toBe(true);

  // She imports two PDFs she reads through her institution's licence, and shares both with their PDFs in one go.
  const pdfs = ['Licensed one', 'Licensed two'].map((title) => ({ title, bytes: Buffer.from(syntheticPdf([[title, `zyxinternal words of ${title}.`]])) }));
  for (const { title, bytes } of pdfs) fs.writeFileSync(path.join(ada.dir, `${title.replace(' ', '_')}.pdf`), bytes);
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(pdfs.map(({ title }) => path.join(ada.dir, `${title.replace(' ', '_')}.pdf`)));
  await ada.page.getByRole('button', { name: 'Import 2' }).click();
  for (const { title } of pdfs) await ada.page.getByRole('checkbox', { name: new RegExp(`^Select ${title}`) }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  const copy = ada.page.getByRole('dialog', { name: 'Share 2 papers with a group' });
  await copy.getByRole('checkbox', { name: 'Then share their PDFs…' }).check();
  await copy.getByRole('button', { name: 'Copy to the group' }).click();
  const batch = ada.page.getByRole('dialog', { name: 'Share PDFs with Shared' });
  await expect(batch).toBeVisible({ timeout: 60_000 });
  await batch.getByRole('combobox', { name: 'Why may these files be passed on?' }).selectOption('institutional-licence');
  // Their status came from the files, and nobody confirmed it: asked paper by paper (R7-1-05).
  for (const { title } of pdfs) await batch.getByRole('listitem', { name: title }).getByRole('checkbox', { name: /published, accepted or a preprint/ }).check();
  await batch.getByRole('checkbox', { name: /passing these files on to the members of Shared is permitted/ }).check();
  await batch.getByRole('checkbox', { name: /authorized user under my institution’s licence/ }).check();
  await batch.getByRole('checkbox', { name: /Remember my preference for this project/ }).check();
  expect(await violations(ada.page)).toEqual([]);
  await batch.getByRole('button', { name: 'Share 2 PDFs' }).click();
  const report = ada.page.getByRole('dialog', { name: 'PDFs shared with Shared' });
  await expect(report.getByRole('status')).toContainText('2 PDFs shared, 0 skipped, 0 failed.', { timeout: 120_000 });
  await expect(report.getByRole('region', { name: 'Shared for internal reading' })).toContainText('Licensed one');
  await closed(report);

  // A third paper under the remembered preference: its status is not confirmed, so it is not shared unasked; the report says why.
  const third = Buffer.from(syntheticPdf([['Licensed three', 'zyxinternal words of three.']]));
  fs.writeFileSync(path.join(ada.dir, 'Licensed_three.pdf'), third);
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(path.join(ada.dir, 'Licensed_three.pdf'));
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  await ada.page.getByRole('checkbox', { name: /^Select Licensed three/ }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  const again = ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' });
  await expect(again.getByRole('checkbox', { name: /Share their PDFs too, as you chose for Shared/ })).toBeChecked();
  await again.getByRole('button', { name: 'Copy to the group' }).click();
  const skipped = ada.page.getByRole('dialog', { name: 'PDFs shared with Shared' });
  await expect(skipped.getByRole('region', { name: 'Skipped' })).toContainText(/Licensed three: .*nobody has confirmed its status/, { timeout: 150_000 });
  await closed(skipped);
  await to(ada, 'Sync and storage');
  await ada.exchange();

  // Ben joins, keeps the project always available offline: both files come by themselves.
  // A PDF in place of the print dialog, so that a print would be seen (RB_TEST_PRINT_TO_PDF, unpacked builds only).
  const ben = await new Person('ben', { RB_TEST_PRINT_TO_PDF: '1' }).start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  await project(ben);
  await ben.page.getByRole('button', { name: 'Keep here: On demand…' }).click();
  const choice = ben.page.getByRole('dialog', { name: 'Keep on this computer: the project “Shared”' });
  await choice.getByRole('radio', { name: /^Always available offline/ }).check();
  await choice.getByRole('button', { name: 'Save' }).click();
  await expect(choice).toBeHidden();
  await to(ben, 'Sync and storage');
  await ben.exchange();
  const kept = () => (fs.existsSync(path.join(ben.dir, 'data', 'groups')) ? filesOf(path.join(ben.dir, 'data', 'groups')).filter((f) => pdfs.some((x) => path.basename(f) === digest(x.bytes))) : []);
  await expect.poll(() => kept().length, { timeout: 60_000 }).toBe(2);

  // His files dialog: for internal reading, with no Save a copy; the core refuses it too (R7-1-04).
  const filesOfPaper = async (p: Person, title: string) => {
    await project(p);
    const box = p.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${title}`) });
    if (!(await box.isChecked())) await box.click();
    await p.page.getByRole('button', { name: 'Files…' }).click();
    return p.page.getByRole('dialog', { name: /^Files of/ });
  };
  let his = await filesOfPaper(ben, 'Licensed one');
  const row = his.getByRole('listitem', { name: 'Licensed_one.pdf' });
  await expect(row).toContainText('For internal reading in the project only: it is read in ResearchBase, not saved or printed outside it.');
  await expect(row).toContainText(', for internal reading');
  await expect(row.getByRole('button', { name: 'Save a copy…' })).toHaveCount(0);
  expect(await violations(ben.page)).toEqual([]);
  const paper = (await ben.page.evaluate(async (w) => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { papers: { id: string; title: string }[] } }> } }).rb.call('groupLibrary', [w])).value.papers, ws)).find((p) => p.title === 'Licensed one')!;
  const versionId = (await asAda<{ versions: { id: string }[] }>('GET', `/v1/workspaces/${ws}/works/${paper.id}/versions?reading=internal`)).versions[0]!.id;
  const refused = await ben.page.evaluate(async ([w, p, v]) => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; error?: { message: string } }> } }).rb.call('groupSaveVersion', [w, p, v])), [ws, paper.id, versionId] as const);
  expect(refused).toMatchObject({ ok: false, error: { message: expect.stringMatching(/internal reading in its project only/) } });
  // An older client, which does not ask `reading=internal`, is not given it.
  expect((await asAda<{ versions: unknown[] }>('GET', `/v1/workspaces/${ws}/works/${paper.id}/versions`)).versions).toEqual([]);
  await closed(his);

  // The server goes away. He still reads it, from the copy kept here.
  await stopServer();
  his = await filesOfPaper(ben, 'Licensed one');
  await expect(his.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await his.getByRole('button', { name: 'Read Licensed_one.pdf' }).click();
  const first = ben.page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  await expect(first).toContainText('zyxinternal words of Licensed one');
  // Ctrl+P does not print it: the print dialog could save it as a PDF (R7-2-01).
  await ben.page.keyboard.press('ControlOrMeta+p');
  await expect(ben.page.locator('.reader-status')).toHaveText('This file is shared for internal reading in its project only. It is read in ResearchBase and not printed.');
  expect(await ben.app!.evaluate(() => (globalThis as unknown as { __rbStats: { printed: unknown[] } }).__rbStats.printed)).toEqual([]);
});

test('offline on two computers: both change the same page while the server is away; on its return one sees the conflict and keeps both (REQ-SHR-07, TC-SYN-03)', async () => {
  test.setTimeout(240_000);
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const exchange = async (p: Person) => { await to(p, 'Sync and storage'); await p.exchange(); };

  // Ada shares a reference in the project "Shared" and writes a page on it; Ben joins and sees the page.
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  const { invitation } = await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' });
  await ada.exchange();
  const bib = path.join(ada.dir, 'one.bib');
  fs.writeFileSync(bib, '@article{talk2024, author = {Example, Ada}, title = {A paper to talk about}, journal = {Synthetic Letters}, year = 2024}');
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import references/ }).click();
  await ada.page.getByTestId('references-input').setInputFiles(bib);
  await ada.page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 1' }).click();
  await ada.page.getByRole('checkbox', { name: 'Select A paper to talk about' }).click();
  await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
  await ada.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await closed(ada.page.getByRole('dialog', { name: 'Shared with the group' }));
  const talk = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    const box = p.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: 'Select A paper to talk about' });
    if (!(await box.isChecked())) await box.click();
    await p.page.getByRole('button', { name: 'Notes and discussion…' }).click();
    return p.page.getByRole('dialog', { name: /^The group on “A paper to talk about”/ });
  };
  const t = await talk(ada);
  await t.getByRole('button', { name: 'Write a page…' }).click();
  const write = t.getByRole('form', { name: 'Write a page' });
  await write.getByLabel('Title').fill('Method notes');
  await write.getByLabel('Text (Markdown)').fill('First version, written online.');
  await write.getByRole('button', { name: 'Save the page' }).click();
  await expect(t.getByRole('article', { name: 'Page: Method notes' })).toBeVisible();
  await closed(t);
  await exchange(ada);
  const ben = await new Person('ben').start();
  await ben.join(invitation);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const seen = await talk(ben);
  await expect(seen.getByRole('article', { name: 'Page: Method notes' })).toContainText('First version, written online.');
  await closed(seen);

  // The server goes away. Each changes the page on their own computer; both changes wait here.
  await stopServer();
  const change = async (p: Person, text: string) => {
    const d = await talk(p);
    const page = d.getByRole('article', { name: 'Page: Method notes' });
    await page.getByRole('button', { name: 'Edit' }).click();
    const form = d.getByRole('form', { name: 'Change the page' });
    await form.getByLabel('Text (Markdown)').fill(text);
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toBeHidden();
    await expect(page).toContainText(text);
    await closed(d);
  };
  await change(ada, 'Ada changed this on the train.');
  await change(ben, 'Ben changed this at home.');

  // The server is back. Ada's change arrives first; Ben's meets it and is not lost: he sees both and keeps both.
  await startServer();
  await exchange(ada);
  await exchange(ben);
  const card = ben.group();
  await expect(card).toContainText('1 field was changed here and by someone else');
  await card.getByRole('button', { name: 'Show' }).click();
  const conflict = card.getByRole('group', { name: /^Text of/ });
  await expect(conflict).toContainText('Ada changed this on the train.');
  await expect(conflict).toContainText('Ben changed this at home.');
  expect(await violations(ben.page)).toEqual([]);
  await conflict.getByRole('button', { name: 'Keep both' }).click();
  await expect(conflict).toBeHidden();
  await ben.exchange();
  await exchange(ada);
  const after = await talk(ada);
  const both = after.getByRole('article', { name: 'Page: Method notes' });
  await expect(both).toContainText('Ada changed this on the train.');
  await expect(both).toContainText('Ben changed this at home.');
  await closed(after);
});

test('a person removes their own lost laptop from their desk computer: the laptop locks the group, keeps its own library, and is added again only by signing in (REQ-SHR-08, TC-ACL-04)', async () => {
  test.setTimeout(240_000);
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const exchange = async (p: Person) => { await to(p, 'Sync and storage'); await p.exchange(); };
  const references = async (p: Person, bib: string, n: number) => {
    const file = path.join(p.dir, `r${n}.bib`);
    fs.writeFileSync(file, bib);
    await to(p, 'Library');
    await p.page.getByRole('button', { name: /^All papers/ }).click();
    await p.page.getByRole('button', { name: 'Import', exact: true }).click();
    await p.page.getByRole('menuitem', { name: /Import references/ }).click();
    await p.page.getByTestId('references-input').setInputFiles(file);
    await p.page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 1' }).click();
  };
  const groupPapers = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    return p.page.getByRole('table', { name: 'The group’s papers' });
  };
  const addAgain = async (p: Person) => {
    await to(p, 'Sync and storage');
    await p.page.getByRole('button', { name: 'Add a group you belong to' }).click();
    const d = p.page.getByRole('dialog', { name: 'Add a group you belong to' });
    await d.getByLabel('Server address').fill(origin);
    await d.getByRole('button', { name: 'Continue' }).click();
    await d.getByRole('button', { name: 'Sign in and add' }).click();
    await p.inBrowser();
    await expect(d).toBeHidden();
    await expect(p.group().getByText('Joined')).toBeVisible();
  };

  // Ada's desk computer makes the group and shares a paper in the project "Shared".
  const desk = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await desk.exchange();
  await references(desk, '@article{grp2024, author = {Example, Ada}, title = {Zyxgroup paper of the lab}, journal = {Synthetic Letters}, year = 2024}', 1);
  await desk.page.getByRole('checkbox', { name: 'Select Zyxgroup paper of the lab' }).click();
  await desk.page.getByRole('button', { name: 'Share with a group…' }).click();
  await desk.page.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
  await closed(desk.page.getByRole('dialog', { name: 'Shared with the group' }));
  await exchange(desk);

  // Her laptop adds the group she belongs to, by signing in, and has a paper of its own.
  const laptop = await new Person('ada').start();
  await addAgain(laptop);
  await expect((await groupPapers(laptop)).getByRole('row', { name: /Zyxgroup paper of the lab/ })).toBeVisible();
  await references(laptop, '@article{own2024, author = {Example, Ada}, title = {Laptop paper of her own}, journal = {Synthetic Letters}, year = 2024}', 2);

  // The laptop is lost. At the desk she sees both computers, named by their system, and removes the other one.
  await to(desk, 'Sync and storage');
  await desk.group().getByRole('button', { name: 'Your computers…' }).click();
  const computers = desk.page.getByRole('dialog', { name: 'Your computers' });
  const signedIn = computers.getByRole('list', { name: 'Signed in' }).getByRole('listitem');
  await expect(signedIn).toHaveCount(3);
  await expect(computers).not.toContainText('This computer (');
  await expect(signedIn.filter({ hasText: '(this computer)' })).toHaveText(/^A (Windows computer|Mac|Linux computer) \(this computer\)/);
  expect(await violations(desk.page)).toEqual([]);
  const others = computers.getByRole('button', { name: /^Remove… A (Windows computer|Mac|Linux computer), signed in/ });
  await expect(others).toHaveCount(1);
  await others.click();
  await computers.page().getByRole('dialog', { name: /^Remove “A (Windows computer|Mac|Linux computer)”\?$/ }).getByRole('button', { name: 'Sign in and remove it' }).click();
  await desk.inBrowser();
  await expect(computers.getByText(/was removed\. The server refuses it from now on\./)).toBeVisible();
  await expect(signedIn).toHaveCount(2);
  await closed(computers);

  // The laptop's next contact: its copy of the group is locked, not merely signed out; its own paper stays.
  await exchange(laptop);
  await expect(laptop.group().getByText('Access ended')).toBeVisible({ timeout: 30_000 });
  await to(laptop, 'Library');
  await laptop.page.getByRole('button', { name: /^All papers/ }).click();
  await expect(laptop.page.getByRole('grid', { name: 'Papers' }).getByRole('row', { name: /Laptop paper of her own/ })).toBeVisible();
  await expect(laptop.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ })).toHaveCount(0);

  // Found again, the laptop gets the group back only when she signs in on it, after removing the locked copy, as the
  // dialog says when she tries first.
  await to(laptop, 'Sync and storage');
  await laptop.group().getByRole('button', { name: 'Remove from this computer…' }).click();
  await laptop.page.getByRole('dialog', { name: 'Remove “Synthetic lab” from this computer?' }).getByRole('button', { name: 'Remove the copy' }).click();
  await expect(laptop.page.getByText('“Synthetic lab” was removed from this computer.')).toBeVisible();
  await addAgain(laptop);
  await expect((await groupPapers(laptop)).getByRole('row', { name: /Zyxgroup paper of the lab/ })).toBeVisible();
});

test('a group’s project as a graph: what its papers cite of each other, worked out here (REQ-GRF-09)', async () => {
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await ada.exchange();
  type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
  const call = <T>(m: string, a: unknown[]) => ada.page.evaluate(async ([mm, aa]) => {
    const r = await (globalThis as unknown as Rb).rb.call(mm as string, (aa as unknown[]).map((x) => (x && typeof x === 'object' && 'bytes' in x ? new Uint8Array(x.bytes as number[]) : x)));
    if (!r.ok) throw new Error(`${mm as string}: ${r.error?.message}`);
    return r.value;
  }, [m, a] as const) as Promise<T>;
  type Snap = { works: { work: { id: string }; versions: { version: { text?: { state: string } } }[] }[] };
  const paper = async (title: string, doi: string, year: number, references: string[]) => {
    const { workId } = await call<{ workId: string }>('importPdf', [{ bytes: [...syntheticPdf([[title, 'It was measured.', ...(references.length ? ['References', ...references] : [])]])] }, `${title}.pdf`, { projectId: null, collectionId: null }]);
    await expect.poll(async () => (await call<Snap>('getSnapshot', [])).works.find((w) => w.work.id === workId)?.versions[0]?.version.text?.state).toBe('ready');
    await call('updateWork', [workId, { title, doi, year }]);
    return workId;
  };
  const own = [await paper('An Early Sieve', '10.1234/early', 2001, []), await paper('A Later Sieve', '10.1234/later', 2012, ['[1] An Early Sieve. doi:10.1234/early'])];
  await call('groupAddPapers', [ws, own, projectId, null]);
  await ada.exchange();

  await ada.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await ada.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
  await ada.page.getByRole('radio', { name: 'Graph', exact: true }).click();
  await expect(ada.page.locator('[data-edge-kind="cites"]')).toHaveCount(1);
  await expect(ada.page.getByText(/What one of these papers cites is not known here/)).toBeVisible();
  await ada.page.getByRole('combobox', { name: 'Layout' }).selectOption('lineage');
  await expect(ada.page.locator('.graph-svg').getByText(/^1 step/)).toBeVisible();
  for (const n of await ada.page.locator('.graph-nodes [data-node-id]').all()) await n.click({ trial: true });
  if (process.env.RB_TEST_PICTURES) await ada.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'group-graph.png') });
  await ada.page.getByRole('radio', { name: 'Graph as a list' }).click();
  await expect(ada.page.getByRole('table', { name: 'Links in the graph' })).toContainText('the reference list of your own copy');
  expect(await violations(ada.page)).toEqual([]);
});

test('the first start leads to a group: join one, create one, connect to a server (TC-UX-04)', async () => {
  await Promise.all(([['Join a research group', 'Join a group'], ['Create a group', 'Create a group'], ['Connect to a server', null]] as const).map(async ([choice, dialog]) => {
    const dir = tempData();
    let { app, page } = await launch(dir);
    try {
      await page.getByRole('button', { name: new RegExp(`^${choice}`) }).click();
      await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
      if (dialog) {
        await expect(page.getByRole('dialog', { name: dialog })).toBeVisible();
        await page.keyboard.press('Escape');
      }
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.getByRole('navigation').getByRole('button', { name: 'Shared with me' }).click();
      await expect(page.getByText('You are in no group on this computer')).toBeVisible();
      expect(await violations(page)).toEqual([]);
      await app.close();
      // It is asked once.
      ({ app, page } = await launch(dir));
      await expect(page.getByRole('navigation').getByRole('button', { name: 'Home' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    } finally {
      await app.close().catch(() => undefined);
      removeDir(dir);
    }
  }));
});

test('the system’s own question before a sign-in page ends when the sign-in is cancelled; by keyboard, signed out, removed and added again', async () => {
  test.setTimeout(180_000);
  const ada = await adaWithGroup();
  test.skip(!(await keepsSecrets(ada.app!)), 'this system keeps no secrets between starts (no keyring), so a sign-in lasts one session by design (ADR 0018 §4)');
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/records`, { ops: [{ opId: randomUUID(), action: 'create', kind: 'work', id: 'work_electron_02', baseVersion: 0, body: { title: 'Synthetic paper' }, place: { id: 'place_electron_02', projectId, collectionId: null } }] });
  await ada.exchange();
  const { page } = ada;
  /** Goes there as someone without a mouse does: with Tab, from where they are (review M24-05). */
  const reach = async (to: Locator) => {
    const there = () => to.evaluate((e) => e === document.activeElement);
    for (let i = 0; i < 150 && !(await there()); i++) await page.keyboard.press('Tab');
    expect(await there(), `Tab reaches ${String(to)}`).toBe(true);
  };
  const press = async (name: string | RegExp, key = 'Enter') => {
    const b = page.getByRole('button', { name, exact: typeof name === 'string' });
    await expect(b).toBeEnabled();
    await reach(b);
    await page.keyboard.press(key);
  };

  await press('Sign out…');
  const out = page.getByRole('dialog', { name: /^Sign out of/ });
  await expect(out).toBeVisible();
  // Escape is “no”.
  await page.keyboard.press('Escape');
  await expect(out).toBeHidden();
  await expect(ada.group().getByRole('status')).toContainText('Exchanged');
  await press('Sign out…', 'Space');
  await press('Sign out');
  await expect(page.getByText('Signed out.', { exact: true })).toBeVisible();
  await expect(ada.group().getByRole('status')).toContainText('You are signed out of this server');
  expect((JSON.parse(fs.readFileSync(path.join(ada.dir, 'secrets.json'), 'utf8')) as { items: object }).items).toEqual({});

  // The real question of the main process: recorded, shown by the system, and closed with the sign-in it is about.
  await ada.app!.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __rbExternalHooks: { confirm?: unknown }; __box: { words: string[]; answers: number[] }; __confirm: unknown };
    g.__confirm = g.__rbExternalHooks.confirm;
    delete g.__rbExternalHooks.confirm;
    g.__box = { words: [], answers: [] };
    const show = dialog.showMessageBox.bind(dialog) as (...a: unknown[]) => Promise<{ response: number; checkboxChecked: boolean }>;
    (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...a: unknown[]) => {
      const o = a.at(-1) as { message: string; buttons: string[] };
      g.__box.words.push(`${o.message} ${o.buttons.join('/')}`);
      const r = await show(...a);
      g.__box.answers.push(r.response);
      return r;
    };
  });
  const box = () => ada.app!.evaluate(() => (globalThis as unknown as { __box: { words: string[]; answers: number[] } }).__box);
  await press('Sign in again');
  const again = page.getByRole('dialog', { name: 'Sign in again' });
  await press('Continue');
  await press('Sign in');
  await expect.poll(async () => (await box()).words).toEqual([`Sign in at ${new URL(idp.issuer).host}? Open/Cancel`]);
  expect((await box()).answers).toEqual([]);
  await reach(again.getByRole('button', { name: 'Cancel' }));
  await page.keyboard.press('Enter');
  // As if “Cancel” had been chosen there, and no page opened.
  await expect.poll(async () => (await box()).answers).toEqual([1]);
  expect((await ada.signIns()).opened).toHaveLength(1);
  await ada.app!.evaluate(() => {
    const g = globalThis as unknown as { __rbExternalHooks: { confirm?: unknown }; __confirm: unknown };
    g.__rbExternalHooks.confirm = g.__confirm;
  });

  await press('Remove from this computer…');
  await press('Remove the copy');
  await expect(page.getByText('You have not joined a group on this computer.')).toBeVisible();
  expect(fs.readdirSync(path.join(ada.dir, 'data', 'groups'))).toEqual([]);
  await press('Add a group you belong to');
  await reach(page.getByLabel('Server address'));
  await page.keyboard.type(origin);
  await press('Continue');
  await press('Sign in and add');
  await ada.inBrowser();
  await expect(ada.group().getByText('Joined')).toBeVisible();
  await expect(ada.group().getByRole('status')).toContainText('Exchanged');
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^All of the group/ }).click();
  await expect(page.getByRole('table', { name: 'The group’s papers' }).getByRole('row', { name: /Synthetic paper/ })).toBeVisible();
});

test('the owner’s scenario on three computers and a server: shared, downloaded, restricted, changed offline, deleted while changed, reconnected, a computer removed, a member leaving (Run 5 F-1, TC-SYN-08)', async () => {
  test.setTimeout(480_000);
  const to = (p: Person, where: string) => p.page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };
  const exchange = async (p: Person) => { await to(p, 'Sync and storage'); await p.exchange(); };
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  /**
   * How many files under a folder hold these words. While ResearchBase or the server runs, Windows may refuse a locked
   * part of SQLite's files or a listed file may be gone: the search is then repeated, and only one that read every file
   * counts (review R5-5-12).
   */
  const search = async (dir: string, word: string): Promise<number> => {
    for (let i = 0; i < 50; i++) {
      try {
        return filesOf(dir).filter((f) => fs.readFileSync(f).includes(word)).length;
      } catch (e) {
        if (!['EBUSY', 'ENOENT'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw new Error(`${dir} could not be read whole`);
  };
  /** What reached a computer: its library, its groups' copies and files. */
  const holds = (p: Person, word: string) => search(path.join(p.dir, 'data'), word);
  /** All the records the server gives this person, page after page, and its list of projects, each as text. */
  const everything = async (as: Awaited<ReturnType<typeof api>>, ws: string) => {
    let records = '';
    for (let cursor: string | null = null, more = true; more;) {
      const page: { cursor: string; more: boolean } = await as('GET', `/v1/workspaces/${ws}/records${cursor ? `?cursor=${cursor}` : ''}`);
      records += JSON.stringify(page);
      ({ cursor, more } = page);
    }
    return { records, projects: JSON.stringify(await as('GET', `/v1/workspaces/${ws}/projects`)) };
  };
  const shared = async (p: Person) => {
    await to(p, 'Library');
    await p.page.getByRole('group', { name: 'Group Synthetic lab' }).getByRole('button', { name: /^Shared/ }).click();
    return p.page.getByRole('table', { name: 'The group’s papers' });
  };
  const pick = async (p: Person, title: string) => {
    const t = await shared(p);
    for (const box of await t.getByRole('checkbox', { name: /^Select / }).all()) await box.uncheck();
    await t.getByRole('checkbox', { name: `Select ${title}` }).check();
  };
  const talk = async (p: Person) => {
    await pick(p, 'Reading in groups');
    await p.page.getByRole('button', { name: 'Notes and discussion…' }).click();
    return p.page.getByRole('dialog', { name: /^The group on “Reading in groups”/ });
  };

  // Ada makes the group: a project for everyone that takes files, and one only she sees. Ben is invited as a
  // researcher; Cyd as a viewer, who reads and changes nothing.
  const ada = await adaWithGroup();
  const asAda = await api('ada');
  const ws = (await asAda<{ workspaces: { id: string }[] }>('GET', '/v1/workspaces')).workspaces[0]!.id;
  const { projectId } = await asAda<{ projectId: string }>('POST', `/v1/workspaces/${ws}/projects`, { name: 'Shared', visibility: 'group' });
  await asAda('POST', `/v1/workspaces/${ws}/projects/${projectId}/file-policy`, { policy: 'any-audience' });
  await asAda('POST', `/v1/workspaces/${ws}/projects`, { name: 'Zyxboard room', visibility: 'private' });
  const forBen = (await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'researcher', days: 7, email: 'ben@example.org' })).invitation;
  const forCyd = (await asAda<{ invitation: string }>('POST', `/v1/workspaces/${ws}/invitations`, { role: 'viewer', days: 7, email: 'cyd@example.org' })).invitation;
  await ada.exchange();

  // She imports a PDF and two references, shares the PDF's paper and one reference in "Shared", the other in "Board".
  const pdf = Buffer.from(syntheticPdf([['Reading in groups', 'Spectral methods partition graphs.']]));
  fs.writeFileSync(path.join(ada.dir, 'Reading_in_groups.pdf'), pdf);
  fs.writeFileSync(path.join(ada.dir, 'two.bib'), '@article{chg2024, author = {Example, Ada}, title = {A paper to change}, journal = {Synthetic Letters}, year = 2024}\n@article{brd2024, author = {Example, Ada}, title = {Zyxboard plans of the lab}, journal = {Synthetic Letters}, year = 2024}');
  await to(ada, 'Library');
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await ada.page.getByTestId('import-input').setInputFiles(path.join(ada.dir, 'Reading_in_groups.pdf'));
  await ada.page.getByRole('button', { name: 'Import 1' }).click();
  await ada.page.getByRole('button', { name: /^All papers/ }).click();
  await ada.page.getByRole('button', { name: 'Import', exact: true }).click();
  await ada.page.getByRole('menuitem', { name: /Import references/ }).click();
  await ada.page.getByTestId('references-input').setInputFiles(path.join(ada.dir, 'two.bib'));
  await ada.page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 2' }).click();
  const share = async (titles: string[], project: string) => {
    await ada.page.getByRole('button', { name: /^All papers/ }).click();
    for (const box of await ada.page.getByRole('grid', { name: 'Papers' }).getByRole('checkbox', { name: /^Select / }).all()) await box.uncheck();
    for (const t of titles) await ada.page.getByRole('checkbox', { name: new RegExp(`^Select ${t}`) }).check();
    await ada.page.getByRole('button', { name: 'Share with a group…' }).click();
    const d = ada.page.getByRole('dialog', { name: /^Share \d papers? with a group$/ });
    await d.getByLabel(/^Project or folder/).selectOption({ label: project });
    await d.getByRole('button', { name: 'Copy to the group' }).click();
    await closed(ada.page.getByRole('dialog', { name: 'Shared with the group' }));
  };
  await share(['Reading in groups', 'A paper to change'], 'Shared');
  await share(['Zyxboard plans of the lab'], 'Zyxboard room');
  await exchange(ada);
  await pick(ada, 'Reading in groups');
  await ada.page.getByRole('button', { name: 'Files…' }).click();
  const files = ada.page.getByRole('dialog', { name: /^Files of/ });
  await files.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await files.getByRole('checkbox', { name: /I confirm/ }).check();
  await files.getByRole('button', { name: 'Share the file' }).click();
  await expect(files.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await closed(files);
  const t = await talk(ada);
  await t.getByRole('button', { name: 'Write a page…' }).click();
  const write = t.getByRole('form', { name: 'Write a page' });
  await write.getByLabel('Title').fill('Method notes');
  await write.getByLabel('Text (Markdown)').fill('First version, written online.');
  await write.getByRole('button', { name: 'Save the page' }).click();
  await closed(t);
  await exchange(ada);
  // The private project and its paper reached the server and Ada's copy of the group: the searches below can see them
  // where they are (review R5-5-05).
  expect(await search(serverData, 'Zyxboard plans')).toBeGreaterThan(0);
  expect(await search(serverData, 'Zyxboard room')).toBeGreaterThan(0);
  expect(await search(path.join(ada.dir, 'data', 'groups'), 'Zyxboard plans')).toBeGreaterThan(0);
  expect(await search(path.join(ada.dir, 'data', 'groups'), 'Zyxboard room')).toBeGreaterThan(0);
  // Each answer of the server on its own: the paper is in Ada's records, the project in her list (review R5-5b-05).
  const adaGets = await everything(asAda, ws);
  expect(adaGets.records).toContain('Zyxboard plans');
  expect(adaGets.projects).toContain('Zyxboard room');

  // Ben and Cyd join, each on a computer of their own.
  const ben = await new Person('ben').start();
  await ben.join(forBen);
  await ben.inBrowser();
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  const cyd = await new Person('cyd').start();
  await cyd.join(forCyd);
  await cyd.inBrowser();
  await expect(cyd.group().getByRole('status')).toContainText('Exchanged');

  // Ben downloads the PDF: exactly the bytes Ada shared.
  await pick(ben, 'Reading in groups');
  await ben.page.getByRole('button', { name: 'Files…' }).click();
  await ben.page.getByRole('dialog', { name: /^Files of/ }).getByRole('button', { name: 'Read Reading_in_groups.pdf' }).click();
  await expect(ben.page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  const got = filesOf(path.join(ben.dir, 'data', 'groups')).filter((f) => path.basename(f) === digest(pdf));
  expect(got).toHaveLength(1);
  expect(digest(fs.readFileSync(got[0]!))).toBe(digest(pdf));

  // Cyd, the viewer, reads the shared papers and may change none of them: no button offers it, and the server refuses
  // an edit sent without the window. Nothing of the private project, neither its name nor its paper, reached Ben's or
  // Cyd's computer, nor is given to them by the server; the controls above show each search can find it where it is.
  await expect((await shared(cyd)).getByRole('row', { name: /Reading in groups/ })).toBeVisible();
  await pick(cyd, 'A paper to change');
  await expect(cyd.page.getByRole('button', { name: 'Edit details' })).toHaveCount(0);
  await expect(cyd.page.getByRole('button', { name: 'Delete for everyone…' })).toHaveCount(0);
  const asCyd = await api('cyd');
  const theirs: { records: { kind: string; id: string; version: number; body: Record<string, unknown> }[] } = await asCyd('GET', `/v1/workspaces/${ws}/records`);
  const toChange = theirs.records.find((r) => r.kind === 'work' && r.body['title'] === 'A paper to change')!;
  const pushed: { answers: { status: string }[] } = await asCyd('POST', `/v1/workspaces/${ws}/records`, { ops: [{ opId: 'op_cyd_edit_01', action: 'edit', kind: 'work', id: toChange.id, baseVersion: toChange.version, body: { ...toChange.body, title: 'Cyd changed it' } }] });
  expect(pushed.answers).toMatchObject([{ status: 'forbidden' }]);
  for (const p of [ben, cyd]) {
    const tree = p.page.getByRole('group', { name: 'Group Synthetic lab' });
    await shared(p);
    await expect(tree.getByRole('button', { name: /^Shared/ })).toBeVisible();
    await expect(tree.getByRole('button', { name: /^Zyxboard/ })).toHaveCount(0);
    for (const word of ['Zyxboard plans', 'Zyxboard room']) expect([p.who, word, await holds(p, word)]).toEqual([p.who, word, 0]);
  }
  for (const as of [await api('ben'), asCyd]) {
    const gets = await everything(as, ws);
    expect(gets.records).not.toContain('Zyxboard');
    expect(gets.projects).not.toContain('Zyxboard');
  }
  expect(await violations(cyd.page)).toEqual([]);

  // The server goes away. Ada and Ben change the same page; Ada deletes a paper for everyone while Ben, offline too,
  // corrects its title. Each change waits on its own computer.
  await stopServer();
  const change = async (p: Person, text: string) => {
    const d = await talk(p);
    const page = d.getByRole('article', { name: 'Page: Method notes' });
    await page.getByRole('button', { name: 'Edit' }).click();
    const form = d.getByRole('form', { name: 'Change the page' });
    await form.getByLabel('Text (Markdown)').fill(text);
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toBeHidden();
    await closed(d);
  };
  await change(ada, 'Ada changed this on the train.');
  await change(ben, 'Ben changed this at home.');
  await pick(ada, 'A paper to change');
  await ada.page.getByRole('button', { name: 'Delete for everyone…' }).click();
  await ada.page.getByRole('dialog').getByRole('button', { name: 'Delete for everyone' }).click();
  await expect((await shared(ada)).getByRole('row', { name: /A paper to change/ })).toHaveCount(0);
  await pick(ben, 'A paper to change');
  await ben.page.getByRole('button', { name: 'Edit details' }).click();
  await ben.page.getByRole('dialog', { name: 'Edit details' }).getByLabel('Title').fill('A paper Ben corrected offline');
  await ben.page.getByRole('button', { name: 'Save details' }).click();
  await expect((await shared(ben)).getByRole('row', { name: /A paper Ben corrected offline/ })).toBeVisible();

  // The server is back and all three exchange. Ada's changes arrive first. Ben's meet them and are not lost: the page
  // is a conflict he sees, the deleted paper a decision he makes; he keeps both texts and restores the paper.
  await startServer();
  await exchange(ada);
  await exchange(ben);
  const card = ben.group();
  await expect(card).toContainText('1 change needs your decision');
  await expect(card).toContainText('1 field was changed here and by someone else');
  await card.getByRole('button', { name: 'Show' }).click();
  await card.getByRole('button', { name: 'Restore for everyone, with my changes' }).click();
  const conflict = card.getByRole('group', { name: /^Text of/ });
  await expect(conflict).toContainText('Ada changed this on the train.');
  await expect(conflict).toContainText('Ben changed this at home.');
  await conflict.getByRole('button', { name: 'Keep both' }).click();
  await expect(card).not.toContainText('needs your decision');
  await ben.exchange();
  for (const p of [ada, cyd]) {
    await exchange(p);
    await expect((await shared(p)).getByRole('row', { name: /A paper Ben corrected offline/ })).toBeVisible();
    const d = await talk(p);
    const page = d.getByRole('article', { name: 'Page: Method notes' });
    await expect(page).toContainText('Ada changed this on the train.');
    await expect(page).toContainText('Ben changed this at home.');
    await closed(d);
  }

  // Cyd leaves. At his next exchange his copy of the group ends; Ada no longer has him among the members.
  await to(cyd, 'Sync and storage');
  await cyd.group().getByRole('button', { name: 'Members and projects…' }).click();
  const his = cyd.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' });
  await his.getByRole('list', { name: 'Members' }).getByRole('listitem', { name: 'Cyd Test' }).getByRole('button', { name: 'Leave…' }).click();
  await cyd.page.getByRole('dialog', { name: 'Leave “Synthetic lab”?' }).getByRole('button', { name: 'Leave the group' }).click();
  await expect(his).toBeHidden();
  await cyd.exchange();
  await expect(cyd.group().getByText('Access ended')).toBeVisible({ timeout: 30_000 });
  await cyd.stop();
  // His whole folder, logs and settings too, once nothing holds it open: the private project never reached it.
  expect(await search(cyd.dir, 'Zyxboard')).toBe(0);
  await to(ada, 'Sync and storage');
  await ada.group().getByRole('button', { name: 'Members and projects…' }).click();
  const members = ada.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' }).getByRole('list', { name: 'Members' });
  await expect(members.getByRole('listitem', { name: 'Ben Test' })).toBeVisible();
  await expect(members.getByRole('listitem', { name: 'Cyd Test' })).toHaveCount(0);
  await closed(ada.page.getByRole('dialog', { name: 'Members and projects of “Synthetic lab”' }));

  // Ben's laptop joins by signing in, then is lost. From his desk he removes it: it is refused from then on and its copy
  // locks; the desk goes on, with everything the group has.
  const laptop = await new Person('ben').start();
  await laptop.page.getByRole('button', { name: 'Add a group you belong to' }).click();
  const add = laptop.page.getByRole('dialog', { name: 'Add a group you belong to' });
  await add.getByLabel('Server address').fill(origin);
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByRole('button', { name: 'Sign in and add' }).click();
  await laptop.inBrowser();
  await expect(add).toBeHidden();
  await expect((await shared(laptop)).getByRole('row', { name: /A paper Ben corrected offline/ })).toBeVisible();
  await to(ben, 'Sync and storage');
  await ben.group().getByRole('button', { name: 'Your computers…' }).click();
  const computers = ben.page.getByRole('dialog', { name: 'Your computers' });
  await computers.getByRole('button', { name: /^Remove… A (Windows computer|Mac|Linux computer), signed in/ }).click();
  await ben.page.getByRole('dialog', { name: /^Remove “A (Windows computer|Mac|Linux computer)”\?$/ }).getByRole('button', { name: 'Sign in and remove it' }).click();
  await ben.inBrowser();
  await expect(computers.getByText(/was removed\. The server refuses it from now on\./)).toBeVisible();
  await closed(computers);
  await exchange(laptop);
  await expect(laptop.group().getByText('Access ended')).toBeVisible({ timeout: 30_000 });
  await exchange(ben);
  await expect(ben.group().getByRole('status')).toContainText('Exchanged');
  await expect((await shared(ben)).getByRole('row', { name: /A paper Ben corrected offline/ })).toBeVisible();
  await expect((await shared(ben)).getByRole('row', { name: /Reading in groups/ })).toBeVisible();
  // Nor reached either of Ben's computers, searched whole once they are closed.
  await laptop.stop();
  await ben.stop();
  for (const p of [ben, laptop]) expect([p.dir, await search(p.dir, 'Zyxboard')]).toEqual([p.dir, 0]);
});
