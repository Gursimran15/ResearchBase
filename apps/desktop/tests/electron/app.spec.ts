/// <reference types="node" />
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
});

test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

async function onboard(p: Page) {
  await p.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
}

test('starts with the real core: a personal library, no simulation, no network', async () => {
  await expect(page).toHaveTitle(/ResearchBase/);
  await expect(page.locator('#root')).not.toContainText('Opening your library');
  const probe = await page.evaluate(() => ({
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    rbKeys: Object.keys((globalThis as unknown as { rb: object }).rb).sort(),
    frozen: Object.isFrozen((globalThis as unknown as { rb: object }).rb),
    rbCore: typeof (globalThis as { __rbCore?: unknown }).__rbCore,
  }));
  expect(probe).toEqual({ require: 'undefined', process: 'undefined', rbKeys: ['call', 'info', 'onEvent', 'openExternal', 'printHtml', 'printPdf', 'zoomWindow'], frozen: true, rbCore: 'undefined' });
  const snap = await page.evaluate(async () => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { workspaces: { kind: string }[]; capabilities: Record<string, boolean>; works: unknown[] } }> } }).rb.call('getSnapshot', [])).value);
  expect(snap.workspaces.map((w) => w.kind)).toEqual(['personal']);
  // Groups can be joined, and none is: nothing is exchanged before the person asks for one.
  expect(snap.capabilities).toMatchObject({ library: true, ai: true, discovery: true, microsoft: true, sync: true, groupWorkspaces: true });
  expect((snap as unknown as { groups: { groups: unknown[] } }).groups.groups).toEqual([]);
  // Microsoft is there to be set up, and nothing of it is (REQ-MS-01).
  expect((snap as unknown as { settings: { microsoft: unknown } }).settings.microsoft).toEqual({ connected: false, onedriveBackup: false, lastError: null, clientId: '', builtIn: false, tenant: 'common', account: null, keyKept: false, keep: 5, lastCopy: null, busy: null });
  // AI is there to be turned on: it is off, and no model server is set (REQ-AI-01).
  expect((snap as unknown as { settings: unknown }).settings).toMatchObject({ aiEnabled: false, aiProvider: { kind: 'none', endpoint: '' } });
  // Searches outside the library can be started by a person; no search service and no agent is set (REQ-GRF-14, REQ-GRF-15).
  expect((snap as unknown as { settings: unknown }).settings).toMatchObject({ webSearch: { kind: 'none', address: '' }, lookupAgent: null });
  expect(snap.works).toEqual([]);
  expect(fs.existsSync(path.join(dataDir, 'data', 'app.db'))).toBe(true);
  const stats = await app.evaluate(() => (globalThis as unknown as { __rbStats: { blockedRequests: string[] } }).__rbStats);
  expect(stats.blockedRequests).toEqual([]);
});

test('imports a PDF through the interface, finds it, and keeps it after a restart', async () => {
  await onboard(page);
  const file = path.join(dataDir, 'Spectral_graph_partitioning.pdf');
  fs.writeFileSync(file, syntheticPdf([['Spectral graph partitioning', 'A synthetic test document.']]));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(file);
  await expect(page.getByRole('list', { name: 'Files to import' })).toContainText('Spectral_graph_partitioning.pdf');
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect(page.getByText('Spectral graph partitioning').first()).toBeVisible();
  const hits = await page.evaluate(async () => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { title: string }[] }> } }).rb.call('search', ['spectral', 10])).value);
  expect(hits.map((h) => h.title)).toEqual(['Spectral graph partitioning']);
  const stored = fs.readdirSync(path.join(dataDir, 'data', 'workspaces'));
  expect(stored).toHaveLength(1);

  await app.close();
  ({ app, page } = await launch(dataDir));
  await expect(page.getByText('Spectral graph partitioning').first()).toBeVisible();
});

test('refuses page-originated network access, navigation and new windows', async () => {
  const r = await page.evaluate(async () => {
    const out: Record<string, string> = {};
    try { await fetch('https://example.com/'); out.fetch = 'allowed'; } catch { out.fetch = 'blocked'; }
    const violations: string[] = [];
    document.addEventListener('securitypolicyviolation', (e) => violations.push(e.violatedDirective));
    const s = document.createElement('script');
    s.textContent = 'window.__inline = 1';
    document.body.appendChild(s);
    await new Promise((res) => setTimeout(res, 100));
    out.inline = (window as unknown as { __inline?: number }).__inline ? 'ran' : 'blocked';
    out.violations = violations.join(',');
    const w = window.open('https://example.com/');
    out.open = w ? 'opened' : 'denied';
    return out;
  });
  expect(r.fetch).toBe('blocked');
  expect(r.inline).toBe('blocked');
  expect(r.violations).toContain('script-src');
  expect(r.open).toBe('denied');
  await page.evaluate(() => { window.location.href = 'https://example.com/'; });
  await page.waitForTimeout(300);
  expect(page.url()).toMatch(/^app:\/\/rb\//);
  const stats = await app.evaluate(() => (globalThis as unknown as { __rbStats: { blockedNavigations: number; deniedWindows: number } }).__rbStats);
  expect(stats.blockedNavigations).toBeGreaterThan(0);
  expect(stats.deniedWindows).toBeGreaterThan(0);
});

test('opens a web link only through the system browser and only after the user confirms', async () => {
  // Main's confirmation and browser launch are replaced through its test seam: the user answers Cancel, then Open.
  await app.evaluate(() => {
    const g = globalThis as unknown as { __asked: string[]; __opened: string[]; __answer: number; __rbExternalHooks: unknown };
    g.__asked = []; g.__opened = []; g.__answer = 1;
    g.__rbExternalHooks = {
      confirm: async (url: string) => { g.__asked.push(url); return g.__answer === 0; },
      open: async (url: string) => { g.__opened.push(url); },
    };
  });
  await expect(page.getByRole('dialog', { name: /Welcome to ResearchBase/ })).toBeVisible();
  const click = (href: string) => page.evaluate((h) => { const a = document.createElement('a'); a.href = h; a.textContent = 'x'; document.body.appendChild(a); a.click(); a.remove(); }, href);
  await click('https://example.org/cancelled');
  await page.waitForTimeout(200);
  await app.evaluate(() => { (globalThis as unknown as { __answer: number }).__answer = 0; });
  await click('https://example.org/opened');
  await click('javascript:alert(1)');
  await click('file:///C:/Windows/win.ini');
  await page.waitForTimeout(300);
  const r = await app.evaluate(() => { const g = globalThis as unknown as { __asked: string[]; __opened: string[] }; return { asked: g.__asked, opened: g.__opened }; });
  expect(r).toEqual({ asked: ['https://example.org/cancelled', 'https://example.org/opened'], opened: ['https://example.org/opened'] });
  expect(page.url()).toMatch(/^app:\/\/rb\//);
});

test('validates calls in the core: unknown methods and bad arguments are refused', async () => {
  const r = await page.evaluate(async () => {
    const rb = (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; error?: { code: string } }> } }).rb;
    return {
      unknown: (await rb.call('close', [])).error?.code,
      proto: (await rb.call('__proto__', [])).error?.code,
      bad: (await rb.call('createProject', [{ workspaceId: '../../x', name: 1 }])).error?.code,
      tooBig: (await rb.call('search', ['x'.repeat(600), 5])).error?.code,
    };
  });
  expect(r).toEqual({ unknown: 'unknown-method', proto: 'unknown-method', bad: 'invalid', tooBig: 'invalid' });
});

test('a reloaded page gets a fresh port and its calls are answered, with no lost or doubled commands', async () => {
  const call = () => page.evaluate(async () => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value: { rev: number } }> } }).rb.call('getSnapshot', [])).ok);
  expect(await call()).toBe(true);
  for (let i = 0; i < 3; i++) {
    await page.reload();
    expect(await call()).toBe(true);
  }
  const ws = await page.evaluate(async () => {
    const rb = (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { workspaces: { id: string }[] } }> } }).rb;
    const id = (await rb.call('getSnapshot', [])).value.workspaces[0]!.id;
    await Promise.all([1, 2, 3].map((n) => rb.call('createProject', [{ workspaceId: id, name: `P${n}`, description: '', visibility: 'private' }])));
    return (await rb.call('getSnapshot', [])).value as unknown as { projects: { name: string }[] };
  });
  expect(ws.projects.map((p) => p.name).sort()).toEqual(['P1', 'P2', 'P3']);
});

test('on Linux the window runs in Chromium’s sandbox: no --no-sandbox, and its renderer in a namespace and under seccomp (D-149, review R5-6j-01)', async () => {
  test.skip(process.platform !== 'linux', 'the namespace and seccomp sandbox is Linux’s');
  const r = await app.evaluate(({ BrowserWindow }) => {
    const fs = (process as unknown as { getBuiltinModule(m: string): typeof import('node:fs') }).getBuiltinModule('node:fs');
    const pid = BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId();
    // /proc/<pid>/status is readable even for a process that is not dumpable, as a sandboxed renderer is.
    const field = (p: number | string, name: string) => (fs.readFileSync(`/proc/${p}/status`, 'utf8').match(new RegExp(`^${name}:\\s*(.*)$`, 'm'))?.[1] ?? '').trim();
    return { argv: process.argv, nspid: field(pid, 'NSpid'), seccomp: field(pid, 'Seccomp') };
  });
  expect(r.argv.filter((a) => /^--no-sandbox$|^--disable-seccomp-filter-sandbox$|^--no-zygote-sandbox$|^--disable-gpu-sandbox$/.test(a))).toEqual([]);
  // In a PID namespace of its own, the renderer has two ids, as Chromium's sandbox (setuid or namespace) gives it.
  expect(r.nspid.split(/\s+/).length).toBeGreaterThan(1);
  // Mode 2: a seccomp-bpf filter. Only the renderer's is asserted: the main process's depends on where the test runs, a
  // container giving it one too (review R5-6k-03).
  expect(r.seccomp).toBe('2');
});

test('window preferences, permissions and string-evaluated code are as specified (TC-SEC-03)', async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    // Present at runtime, missing from Electron's type definitions.
    const wc = BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> };
    const p = wc.getLastWebPreferences();
    return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, nodeIntegrationInWorker: p.nodeIntegrationInWorker, webviewTag: p.webviewTag, webSecurity: p.webSecurity };
  });
  expect(prefs).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, webviewTag: false, webSecurity: true });
  const r = await page.evaluate(async () => {
    const out: Record<string, string> = {};
    const g = globalThis as unknown as { __timer?: number; __fn?: number };
    try { (setTimeout as unknown as (s: string, n: number) => void)('globalThis.__timer = 1', 0); } catch { /* refused */ }
    // Code run directly by page.evaluate goes through CDP, which bypasses the CSP; a timer task runs as the page.
    setTimeout(() => { try { g.__fn = new Function('return 2')() as number; } catch { /* refused */ } }, 0);
    await new Promise((res) => setTimeout(res, 100));
    out.timer = g.__timer ? 'ran' : 'blocked';
    out.fn = g.__fn ? 'ran' : 'blocked';
    out.notification = await Notification.requestPermission();
    try { await navigator.mediaDevices.getUserMedia({ audio: true }); out.media = 'granted'; } catch { out.media = 'denied'; }
    try { await navigator.clipboard.readText(); out.clipboard = 'read'; } catch { out.clipboard = 'denied'; }
    // Only asked, never done: the clipboard belongs to the person at this computer.
    out.copy = (await navigator.permissions.query({ name: 'clipboard-write' as PermissionName })).state;
    const rb = (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; error?: { code: string } }> } }).rb;
    out.guessedVersion = (await rb.call('readVersion', ['0'.repeat(64)])).error?.code ?? 'answered';
    out.pathAsId = (await rb.call('readVersion', ['C:\\Windows\\win.ini'])).error?.code ?? 'answered';
    return out;
  });
  expect(r).toEqual({ timer: 'blocked', fn: 'blocked', notification: 'denied', media: 'denied', clipboard: 'denied', copy: 'granted', guessedVersion: 'refused', pathAsId: 'invalid' });
});

test('an extra-large dialog stays inside a window narrower than itself, its buttons within reach (GitHub’s Windows runner, 2026-12-28)', async () => {
  await onboard(page);
  // A window 1000 wide, above the smallest the application allows (960): the import dialog is 1080 wide at most.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 700));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1000);
  const file = path.join(dataDir, 'two.bib');
  fs.writeFileSync(file, '@article{a2023, title = {A}, year = 2023}\n@article{b2022, title = {B}, year = 2022}\n');
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: /Import references/ }).click();
  await page.getByTestId('references-input').setInputFiles(file);
  const dialog = page.getByRole('dialog', { name: 'Import references' });
  await expect(dialog.getByRole('status')).toContainText('2 new');
  const box = (await dialog.boundingBox())!;
  const button = (await dialog.getByRole('button', { name: 'Import 2' }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1000);
  expect(button.x + button.width).toBeLessThanOrEqual(1000);
  await dialog.getByRole('button', { name: 'Import 2' }).click();
  await expect(dialog).toBeHidden();
});

test('imports references from a mixed BibTeX file, names the entries it cannot read, and asks before importing a possible duplicate (REQ-LIB-02, TC-LIB-03)', async () => {
  await onboard(page);
  const file = path.join(dataDir, 'mixed.bib');
  fs.writeFileSync(file, [
    '@article{ruiz2023, author = {Ruiz, Ana}, title = {Spectral Methods for {DNA}}, journal = {Journal of Synthetic Learning}, year = 2023, doi = {10.1234/abc}}',
    '@misc{broken2024,',
    '  title = {An entry whose brace never closes,',
    '@inproceedings{lee2022, title = {Caching at the Edge}, author = {Lee, K.}, booktitle = {Proc. of Synthetic Conf.}, year = 2022}',
  ].join('\n'));
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  const open = async () => {
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByRole('menuitem', { name: /Import references/ }).click();
    await page.getByTestId('references-input').setInputFiles(file);
  };
  await open();
  const dialog = page.getByRole('dialog', { name: 'Import references' });
  await expect(dialog.getByRole('status')).toContainText('2 new');
  await expect(dialog.getByRole('list', { name: 'Entries that could not be read' })).toContainText('broken2024');
  await dialog.getByRole('button', { name: 'Import 2' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Spectral Methods for DNA').first()).toBeVisible();
  await expect(page.getByText('Caching at the Edge').first()).toBeVisible();

  // The same file again: both may already be in the library, and nothing is imported unless chosen.
  await open();
  await expect(dialog.getByRole('status')).toContainText('2 may already be in your library');
  await expect(dialog.getByRole('button', { name: 'Import 0' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Decision for Caching at the Edge' }).selectOption({ label: 'Import as a new paper' });
  await dialog.getByRole('button', { name: 'Import 1' }).click();
  await expect(dialog).toBeHidden();
  const works = await page.evaluate(async () => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ value: { works: { work: { title: string; importedFrom: string } }[] } }> } }).rb.call('getSnapshot', [])).value.works.map((w) => w.work));
  expect(works.map((w) => w.title).sort()).toEqual(['Caching at the Edge', 'Caching at the Edge', 'Spectral Methods for DNA']);
  expect(new Set(works.map((w) => w.importedFrom))).toEqual(new Set(['bibtex']));
});
