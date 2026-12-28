/// <reference types="node" />
// Running a group server oneself (step 9 of the Run 3 plan, D-114), in the real application: the test follows the
// steps that *Create a group* shows, runs the commands as shown in PowerShell, and signs in as the person would in
// Microsoft Edge with the code the trial server printed. It needs nothing the steps do not say, besides a free port 8787.
import { chromium, expect, test, type ElectronApplication } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { axeViolations, launch, removeDir, tempData } from './launch';

// The commands shown are for PowerShell on Windows and for a POSIX shell elsewhere (ADR 0056 §7): each is run by its own.
const shell = (command: string): [string, string[]] => process.platform === 'win32'
  ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]]
  : ['bash', ['-c', command]];
test.skip(process.env.RB_PACKAGED === '1', 'run against the unpacked build, whose server files are those just built');

type Hooks = { __rbExternalHooks: unknown; __opened: string[] };
let running: { app?: ElectronApplication; child?: ChildProcess; dirs: string[] } = { dirs: [] };
test.afterEach(async () => {
  await running.app?.close().catch(() => undefined);
  // Only the processes this test started: the shell and the server it runs.
  if (running.child?.pid) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(running.child.pid), '/T', '/F'], { stdio: 'ignore' });
    else try { process.kill(-running.child.pid, 'SIGTERM'); } catch { /* already ended */ }
  }
  for (const d of running.dirs) removeDir(d);
  running = { dirs: [] };
});

/**
 * The person in the browser: Microsoft Edge, as on Windows by default, opens the trial's sign-in page; the code is
 * typed and sent, and the browser must reach ResearchBase's own address on this computer (review M53-B-01: a rule of
 * the page that stops the way back is seen only in a real browser).
 */
async function signInWithCode(start: string, code: string): Promise<void> {
  const browser = await chromium.launch({ channel: 'msedge' });
  try {
    const page = await browser.newPage();
    await page.goto(start);
    await expect(page.getByText('Enter the sign-in code that the trial server shows in its window.')).toBeVisible();
    await page.getByLabel('Sign-in code').fill(code);
    const back = page.waitForRequest((r) => r.isNavigationRequest() && new URL(r.url()).pathname === '/callback', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Sign in' }).click();
    const r = await back;
    expect(new URL(r.url()).searchParams.get('code')).toBeTruthy();
    expect((await r.response())?.status()).toBe(200);
  } finally {
    await browser.close();
  }
}

test('a working group on this computer, made only by following the steps shown (D-114)', async () => {
  const dataDir = tempData();
  // A name PowerShell would read as commands and variables unless the value is quoted literally (review M53-B-03).
  const groupDir = path.join(tempData(), "Trial $(Write-Output x) `group' $HOME folder");
  running.dirs.push(dataDir, path.dirname(groupDir));
  const { app, page } = await launch(dataDir);
  running.app = app;
  await app.evaluate(() => {
    const g = globalThis as unknown as Hooks;
    g.__opened = [];
    g.__rbExternalHooks = { confirm: async () => true, open: async (url: string) => { g.__opened.push(url); } };
  });
  const local = page.getByRole('button', { name: /Continue locally/ });
  const sync = page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
  await expect(local.or(sync).first()).toBeVisible();
  if (await local.isVisible()) await local.click();
  await sync.click();
  await page.getByRole('button', { name: 'Create a group on a server' }).click();
  const d = page.getByRole('dialog', { name: 'Create a group' });
  await d.getByLabel('No, I want to run one').check();
  await expect(d.getByLabel('At Cloudflare, prepared by ResearchBase (recommended for a group)')).toBeChecked();
  await d.getByLabel('Only this computer, to try it').check();

  // The guide is usable without a mouse or with a screen reader: no serious violation (as ux.spec.ts checks the areas).
  expect(await axeViolations(page)).toEqual([]);

  // Step 1: Node.js, as the check shown says.
  const check = await d.getByLabel('Node check').textContent();
  const version = spawnSync(...shell(check!), { encoding: 'utf8' }).stdout.trim();
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  expect(major! > 22 || (major === 22 && minor! >= 13), `Node ${version}`).toBe(true);

  // Step 2: the trial server, by the command shown, in a folder of the test's own.
  await d.getByLabel('Folder').fill(groupDir);
  const command = (await d.getByLabel('Trial command').textContent())!;
  expect(command).toContain(path.join('packages', 'server', 'dist', 'trial.mjs'));
  let out = '';
  // Its own process group off Windows, so that the teardown ends the shell and the server together.
  const child = spawn(...shell(command), { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  running.child = child;
  for (const s of [child.stdout, child.stderr]) s.on('data', (b: Buffer) => { out += String(b); });
  await expect.poll(() => out, { timeout: 30_000 }).toMatch(/Sign-in code:\s+\d{4}-\d{4}/);
  const code = /Sign-in code:\s+(\d{4}-\d{4})/.exec(out)![1]!;
  expect(out).toContain('Address of the server:  http://127.0.0.1:8787');
  expect(fs.readdirSync(groupDir).length, 'the group lies in the folder of exactly that name').toBeGreaterThan(0);

  // Step 3: the check from the application.
  await expect(d.getByLabel('Address of the server')).toHaveValue('http://127.0.0.1:8787');
  await d.getByRole('button', { name: 'Check the server' }).click();
  await expect(d.getByText('A ResearchBase group server answers at http://127.0.0.1:8787, and people can sign in there.'), `${out}\n${await d.getByRole('alert').allTextContents()}`).toBeVisible();

  // The group, with the sign-in in the browser and the code from the server's window.
  await d.getByLabel('Name of the group').fill('Trial group');
  await d.getByRole('button', { name: 'Sign in and create' }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as Hooks).__opened.length)).toBe(1);
  const opened = (await app.evaluate(() => (globalThis as unknown as Hooks).__opened))[0]!;
  expect(new URL(opened).origin).toBe('http://127.0.0.1:8788');
  await signInWithCode(opened, code);
  await expect(d).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('listitem', { name: 'Trial group' })).toBeVisible();
  if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'trial-group.png') });
});

test('each wrong entry while setting up a server is said with its remedy (D-114)', async () => {
  const dataDir = tempData();
  running.dirs.push(dataDir);
  const { app, page } = await launch(dataDir);
  running.app = app;
  const local = page.getByRole('button', { name: /Continue locally/ });
  const sync = page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
  await expect(local.or(sync).first()).toBeVisible();
  if (await local.isVisible()) await local.click();
  await sync.click();
  await page.getByRole('button', { name: 'Create a group on a server' }).click();
  const d = page.getByRole('dialog', { name: 'Create a group' });
  await d.getByLabel('No, I want to run one').check();
  await d.getByLabel('Only this computer, to try it').check();
  // Nothing runs on a port this test found free.
  const free = await new Promise<number>((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => ok(port)); }); });
  const address = d.getByLabel('Address of the server');
  await address.fill(`http://127.0.0.1:${free}`);
  await d.getByRole('button', { name: 'Check the server' }).click();
  await expect(d.getByRole('alert')).toContainText(`Nothing answers at http://127.0.0.1:${free}. Start the server with the command shown`);
  await address.fill('http://rb.example.org');
  await d.getByRole('button', { name: 'Check the server' }).click();
  await expect(d.getByRole('alert')).toContainText('other computers can reach: they reach one over https:// only');
  await address.fill('https://rb.invalid');
  await d.getByRole('button', { name: 'Check the server' }).click();
  await expect(d.getByRole('alert')).toContainText('No computer is known by the name rb.invalid.', { timeout: 30_000 });
});
