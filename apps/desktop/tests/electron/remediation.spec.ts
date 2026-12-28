/// <reference types="node" />
// Electron tests for the corrections after the independent review of the desktop milestone
// (docs/reviews/P1_DESKTOP_FABLE_REVIEW.md, M1-01 to M1-14), and for the extractor process.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { e1Corpus } from '../../../../packages/core/src/fixtures/pdf';
import { extractPdf, pdfjsPackageDir } from '../../../../packages/core/src/pdf/extract';

type Rb = { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string } }> };
const rbCall = (page: Page, method: string, args: unknown[]) =>
  page.evaluate(async ([m, a]) => (globalThis as unknown as { rb: Rb }).rb.call(m as string, a as unknown[]), [method, args] as const);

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

async function importFiles(p: Page, files: string[]) {
  await p.getByRole('button', { name: /^import/i }).first().click();
  await p.getByTestId('import-input').setInputFiles(files);
  await p.getByRole('button', { name: `Import ${files.length}` }).click();
  await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toBeHidden();
  await openLibrary(p);
}

async function openLibrary(p: Page) {
  await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
}

/** PDF bytes as the page would send them (a plain array crosses page.evaluate; the page makes a Uint8Array). */
async function importBytes(p: Page, bytes: Uint8Array, name: string) {
  return p.evaluate(async ([b, n]) => (globalThis as unknown as { rb: Rb }).rb.call('importPdf', [new Uint8Array(b as number[]), n, { projectId: null, collectionId: null }]), [Array.from(bytes), name] as const);
}

async function versions(p: Page) {
  const r = await rbCall(p, 'getSnapshot', []);
  return (r.value as { works: { work: { id: string; title: string; metadataReview?: string }; versions: { version: { id: string; text?: { state: string; reason?: string } } }[] }[] }).works;
}

test('M1-01: an imported paper has nothing invented, its details are edited in the interface, and they survive a restart and reach the export', async () => {
  await onboard(page);
  const file = path.join(dataDir, 'scan_0042.pdf');
  fs.writeFileSync(file, syntheticPdf([['Untitled draft', 'Body text of a test document.']]));
  await importFiles(page, [file]);
  // The PDF is read in the background and may propose a title; wait for that before editing.
  await expect.poll(async () => (await versions(page)).flatMap((w) => w.versions.map((v) => v.version.text?.state)), { timeout: 30_000 }).toEqual(['ready']);
  const imported = (await rbCall(page, 'getSnapshot', [])).value as { works: { work: { title: string; year: unknown; status: string; citationCount: unknown; citationKey: string } }[] };
  expect(imported.works[0]!.work).toMatchObject({ year: null, status: 'unknown', citationCount: null, citationKey: '' });
  const row = page.getByRole('row').filter({ hasText: imported.works[0]!.work.title }).first();
  await expect(row).toBeVisible();
  await expect(row).toContainText('check details');
  await row.click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit details' });
  await dialog.getByLabel('Title').fill('Graph partitioning in practice');
  await dialog.getByLabel('Authors, one per line').fill('Ruiz, Ana\nKato, Ren');
  await dialog.getByLabel('Year').fill('2023');
  await dialog.getByRole('button', { name: 'Save details' }).click();
  await expect(dialog).toBeHidden();

  await app.close();
  ({ app, page } = await launch(dataDir));
  await openLibrary(page);
  const edited = page.getByRole('row').filter({ hasText: 'Graph partitioning in practice' }).first();
  await expect(edited).toBeVisible();
  await expect(edited).toContainText('2023');
  await expect(edited).toContainText('Ruiz');
  await expect(edited).not.toContainText('check details');
  await edited.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /Export BibTeX/ }).click();
  const preview = page.getByTestId('export-preview');
  await expect(preview).toContainText('Graph partitioning in practice');
  await expect(preview).toContainText('2023');
  await expect(preview).toContainText('Ruiz, Ana and Kato, Ren');
  await expect(preview).toContainText('ruiz2023graph');
});

test('M1-02: no simulated, synthetic or prototype wording is visible anywhere in the application', async () => {
  await onboard(page);
  const file = path.join(dataDir, 'Spectral methods.pdf');
  fs.writeFileSync(file, syntheticPdf([['Spectral methods', 'Body text about eigenvectors.']]));
  await importFiles(page, [file]);
  await expect(page.getByText('Spectral methods').first()).toBeVisible();
  const seen: { where: string; text: string }[] = [];
  const collect = async (where: string) => {
    await page.waitForTimeout(150);
    const text = await page.evaluate(() => {
      const attrs = [...document.querySelectorAll('[title],[aria-label],[placeholder],[aria-description]')]
        .flatMap((e) => ['title', 'aria-label', 'placeholder', 'aria-description'].map((a) => e.getAttribute(a) ?? ''));
      return `${document.body.innerText}\n${attrs.join('\n')}`;
    });
    seen.push({ where, text });
  };
  const rail = page.getByRole('navigation').first();
  for (const name of ['Home', 'Library', 'Projects', 'Discover', 'Wiki', 'Ideas', 'Reading group', 'Shared with me', 'Sync', 'Settings']) {
    await rail.getByRole('button', { name: new RegExp(`^${name}`) }).first().click();
    await collect(name);
  }
  for (const section of ['Appearance', 'AI and privacy', 'Members and permissions', 'Devices', 'Zotero and Microsoft', 'Discovery services', 'Backup and restore', 'About']) {
    await page.getByRole('button', { name: section, exact: true }).click();
    await collect(`Settings › ${section}`);
  }
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await collect('Command palette');
  const palette = await page.getByRole('dialog', { name: 'Command palette' }).innerText();
  // The palette offers a feature only when the core provides it: identifier lookup is provided since D-54 and the
  // Zotero import since D-55; synchronization is not yet.
  expect(palette).not.toMatch(/Synchronize now|Go online|Go offline/);
  expect(palette).toContain('Add by DOI or arXiv ID');
  expect(palette).toMatch(/Import from Zotero/);
  await page.keyboard.press('Escape');
  await rail.getByRole('button', { name: /^Library/ }).first().click();
  const row = page.getByRole('row').filter({ hasText: 'Spectral methods' }).first();
  await row.click();
  await collect('Library with details');
  await page.getByRole('button', { name: 'Edit details' }).click();
  await collect('Edit details');
  await page.getByRole('dialog', { name: 'Edit details' }).getByRole('button', { name: 'Cancel' }).click();
  await row.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /Export BibTeX/ }).click();
  await collect('Export');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^import/i }).first().click();
  await collect('Import');
  await page.keyboard.press('Escape');
  const bad = seen.flatMap(({ where, text }) => [...text.matchAll(/[^\n]*(simulat|synthetic|prototype|demonstration)[^\n]*/gi)].map((m) => `${where}: ${m[0].trim().slice(0, 160)}`));
  expect(bad).toEqual([]);
});

test('M1-04: a library from a newer version is refused with the specific reason, also after a reload', async () => {
  const root = path.join(dataDir, 'data', 'workspaces');
  await expect.poll(() => fs.existsSync(root) && fs.readdirSync(root).length === 1).toBe(true);
  await expect(page.getByRole('dialog', { name: /Welcome to ResearchBase/ })).toBeVisible();
  const ws = fs.readdirSync(root)[0]!;
  await app.close();
  const db = new DatabaseSync(path.join(dataDir, 'data', 'workspaces', ws, 'workspace.db'));
  db.exec('pragma user_version = 99');
  db.close();
  ({ app, page } = await launch(dataDir));
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('newer version of ResearchBase');
  await expect(alert).toContainText('Nothing was changed');
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('newer version of ResearchBase');
  const r = await rbCall(page, 'getSnapshot', []);
  expect(r).toMatchObject({ ok: false, error: { code: 'unavailable' } });
});

test('M1-04: when the core process ends, the window says so, also after a reload, and calls fail at once', async () => {
  await onboard(page);
  const pid = await app.evaluate(({ app: a }) => a.getAppMetrics().find((m) => m.type === 'Utility' && m.name === 'ResearchBase core')?.pid ?? null);
  expect(pid).not.toBeNull();
  process.kill(pid!);
  await expect(page.getByText(/core stopped unexpectedly/).first()).toBeVisible({ timeout: 10_000 });
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('core stopped unexpectedly');
  const started = Date.now();
  const r = await rbCall(page, 'getSnapshot', []);
  expect(r).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  expect(Date.now() - started).toBeLessThan(2000);
  expect(fs.readFileSync(path.join(dataDir, 'logs', 'researchbase.log'), 'utf8')).toContain('core-stopped');
});

test('M1-05: WebRTC gathers no candidate, app:// cannot be traversed, frames are refused and permissions are denied', async () => {
  const r = await page.evaluate(async () => {
    const out: Record<string, unknown> = {};
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:192.0.2.1:3478' }] });
    const candidates: string[] = [];
    pc.onicecandidate = (e) => { if (e.candidate?.candidate) candidates.push(e.candidate.candidate); };
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((res) => setTimeout(res, 2500));
    pc.close();
    out.candidates = candidates;
    out.notification = await Notification.requestPermission();
    const f = document.createElement('iframe');
    f.src = 'app://rb/index.html';
    document.body.appendChild(f);
    await new Promise((res) => setTimeout(res, 500));
    let frameRb = 'none';
    try { frameRb = typeof (f.contentWindow as unknown as { rb?: unknown })?.rb; } catch { frameRb = 'cross-origin'; }
    out.frame = { rb: frameRb, loaded: (() => { try { return f.contentDocument?.body?.childElementCount ?? 0; } catch { return -1; } })() };
    f.remove();
    out.ipcRenderer = typeof (globalThis as { ipcRenderer?: unknown }).ipcRenderer;
    out.geo = await new Promise((res) => navigator.geolocation.getCurrentPosition(() => res('granted'), () => res('denied'), { timeout: 2000 }));
    return out;
  });
  expect(r.candidates).toEqual([]);
  expect(r.notification).toBe('denied');
  // The handler is asked directly through its session, so that the escapes are tested whatever the page's policy allows
  // (connect-src 'self' since D-53, for PDF.js's resources).
  const traversal = await app.evaluate(async ({ session }) => {
    const ses = session.fromPartition('rb-ui');
    const out: (number | string)[] = [];
    for (const u of ['app://rb/..%2fmain.cjs', 'app://rb/%2e%2e/preload.cjs', 'app://rb/..%5Cmain.cjs', 'app://rb/%2e%2e%2f%2e%2e%2fpackage.json', 'app://other/index.html', 'app://rb/index.html',
      'app://rb/pdfjs/..%2fmain.cjs', 'app://rb/pdfjs/cmaps/..%2f..%2fcore.cjs', 'app://rb/pdfjs/..%5Cpreload.cjs', 'app://rb/pdfjs/cmaps/LICENSE', 'app://rb/pdfjs/standard_fonts/FoxitFixed.pfb']) {
      try { out.push((await ses.fetch(u)).status); } catch (e) { out.push(String((e as Error).message).includes('BLOCKED') ? 'blocked' : 'error'); }
    }
    return out;
  });
  // Escapes from the interface folder and from PDF.js's folder are not found, nor a file of another type there; another
  // host is refused by the request filter first.
  expect(traversal).toEqual([404, 404, 404, 404, 'blocked', 200, 404, 404, 404, 404, 200]);
  expect((r.frame as { loaded: number }).loaded).toBeLessThanOrEqual(0);
  expect(r.ipcRenderer).toBe('undefined');
  expect(r.geo).toBe('denied');
  const stats = await app.evaluate(() => (globalThis as unknown as { __rbStats: { deniedPermissions: string[] } }).__rbStats);
  expect(stats.deniedPermissions).toContain('notifications');
  const policy = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getWebRTCIPHandlingPolicy());
  expect(policy).toBe('disable_non_proxied_udp');
});

test('M1-13: the menu leaves Ctrl+W to the interface, which closes a tab and not the window', async () => {
  const accelerators = await app.evaluate(({ Menu }) => {
    const out: string[] = [];
    const walk = (m: Electron.Menu | null) => m?.items.forEach((i) => { if (i.accelerator) out.push(i.accelerator); walk(i.submenu ?? null); });
    walk(Menu.getApplicationMenu());
    return out;
  });
  expect(accelerators.map((a) => a.toLowerCase())).not.toContain('cmdorctrl+w');
  expect(accelerators.some((a) => /^(ctrl|cmd)\+shift\+w$/i.test(a))).toBe(true);
  await onboard(page);
  const file = path.join(dataDir, 'Tab test.pdf');
  fs.writeFileSync(file, syntheticPdf([['Tab test', 'Body.']]));
  await importFiles(page, [file]);
  await page.getByRole('row').filter({ hasText: 'Tab test' }).first().dblclick();
  const tabs = page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab');
  const before = await tabs.count();
  expect(before).toBeGreaterThan(0);
  await page.keyboard.press('ControlOrMeta+w');
  await expect(tabs).toHaveCount(before - 1);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test('the extractor process reads imported PDFs: page text, full-text search, a title that no page shows only offered, and hostile files fail alone', async () => {
  await onboard(page);
  const corpus = e1Corpus();
  const get = (n: string) => corpus.find((f) => f.name === n)!.bytes;
  expect((await importBytes(page, get('paper-v1'), 'scan_17.pdf')).ok).toBe(true);
  expect((await importBytes(page, get('encrypted'), 'locked.pdf')).ok).toBe(true);
  expect((await importBytes(page, get('truncated'), 'broken.pdf')).ok).toBe(true);
  await expect.poll(async () => (await versions(page)).map((w) => w.versions[0]!.version.text?.state).filter((s) => s === 'pending').length, { timeout: 60_000 }).toBe(0);
  const works = await versions(page);
  const byFile = (t: RegExp) => works.find((w) => t.test(w.work.title))!;
  // The file calls itself "Synthetic paper, version 1", and no page shows that: it is offered, never taken (D-106).
  const paper = byFile(/scan[ _]17/);
  expect(paper.work.metadataReview).toBe('file-name');
  expect((await rbCall(page, 'readDetails', [paper.work.id])).value).toMatchObject({ title: null, unsure: { title: 'Synthetic paper, version 1' } });
  expect(paper.versions[0]!.version.text?.state).toBe('ready');
  expect(byFile(/locked/).versions[0]!.version.text).toMatchObject({ state: 'failed' });
  expect(byFile(/locked/).versions[0]!.version.text!.reason).toMatch(/password/i);
  const map = (await rbCall(page, 'readTextMap', [paper.versions[0]!.version.id])).value as { pages: { text: string }[] };
  const word = map.pages[1]!.text.split(/\s+/).find((w) => /^[a-z]{7,}$/.test(w))!;
  const hits = (await rbCall(page, 'search', [word, 10])).value as { workId: string }[];
  expect(hits.map((h) => h.workId)).toContain(paper.work.id);
  const stats = await app.evaluate(() => (globalThis as unknown as { __rbStats: { extractorStarts: number; coreExits: number[] } }).__rbStats);
  expect(stats.extractorStarts).toBeGreaterThanOrEqual(1);
  expect(stats.coreExits).toEqual([]);
  // The Library finds the paper by a word of its body text, and shows where.
  await openLibrary(page);
  await page.getByRole('searchbox', { name: 'Search library' }).fill(word);
  const row = page.getByRole('row').filter({ hasText: /scan[ _]17/ }).first();
  await expect(row.locator('mark').first()).toHaveText(new RegExp(word, 'i'));
});

test('exports are saved where the user chooses, and the outcome is reported', async () => {
  await onboard(page);
  const target = path.join(dataDir, 'chosen', 'refs.tex');
  fs.mkdirSync(path.dirname(target));
  await app.evaluate((_e, t) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => t }; }, target);
  const file = path.join(dataDir, 'Export test.pdf');
  fs.writeFileSync(file, syntheticPdf([['Export test', 'Body.']]));
  await importFiles(page, [file]);
  const row = page.getByRole('row').filter({ hasText: 'Export test' }).first();
  await row.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /Export BibTeX/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Save .*\.(tex|bib)$/ }).last().click();
  await expect.poll(() => fs.existsSync(target)).toBe(true);
  await expect(page.getByText(/^Saved .*\.(tex|bib)\.$/).first()).toBeVisible();
  expect(fs.readFileSync(target, 'utf8')).toContain('Export test');
});

test('a portable archive holds the formats, a manifest with digests, and the exact PDF (REQ-EXP-05)', async () => {
  await onboard(page);
  const target = path.join(dataDir, 'chosen', 'export.zip');
  fs.mkdirSync(path.dirname(target));
  await app.evaluate((_e, t) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => t }; }, target);
  const file = path.join(dataDir, 'Archive test.pdf');
  const pdf = syntheticPdf([['Archive test', 'Body of the archived paper.']]);
  fs.writeFileSync(file, pdf);
  await importFiles(page, [file]);
  const row = page.getByRole('row').filter({ hasText: 'Archive test' }).first();
  await row.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /Export BibTeX/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Portable archive (ZIP)' }).click();
  await dialog.getByRole('button', { name: 'Save researchbase-export.zip' }).click();
  await expect.poll(() => fs.existsSync(target) && fs.statSync(target).size > pdf.length).toBe(true);
  await expect(dialog.getByText(/\(1 paper, 1 file\) was handed to the save dialog/)).toBeVisible();
  const zip = fs.readFileSync(target);
  // Stored without compression: the PDF's exact bytes are in the archive, and the manifest names its digest.
  expect(zip.indexOf(Buffer.from(pdf))).toBeGreaterThan(0);
  const digest = (await import('node:crypto')).createHash('sha256').update(pdf).digest('hex');
  expect(zip.toString('latin1')).toContain(`"sha256": "${digest}"`);
  for (const name of ['README.txt', 'references.bib', 'references.ris', 'references.csl.json', 'references.csv', 'references.md', 'researchbase-works.json']) expect(zip.toString('latin1')).toContain(name);
});

test('everything can be exported in formats other programs read, with the notes and without the PDFs if wanted (REQ-GEN-10)', async () => {
  await onboard(page);
  const target = path.join(dataDir, 'chosen', 'library.zip');
  fs.mkdirSync(path.dirname(target));
  await app.evaluate((_e, t) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => t }; }, target);
  const pdf = syntheticPdf([['Everything test', 'Body of the paper.']]);
  const file = path.join(dataDir, 'Everything test.pdf');
  fs.writeFileSync(file, pdf);
  await importFiles(page, [file]);
  await expect(page.getByRole('row').filter({ hasText: 'Everything test' }).first()).toBeVisible();
  await page.evaluate(async () => {
    const rb = (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean }> } }).rb;
    const r = await rb.call('saveIdea', [{ title: 'A synthetic idea', fields: { problem: 'zyxwritten here' } }]);
    if (!r.ok) throw new Error('not saved');
  });
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Backup and restore' }).click();
  await page.getByRole('button', { name: 'Export everything…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export everything' });
  if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'export-everything.png') });
  await dialog.getByRole('button', { name: 'Save researchbase-library.zip' }).click();
  await expect(dialog.getByText(/\(1 paper, 1 file\) was handed to the save dialog/)).toBeVisible();
  await expect.poll(() => fs.existsSync(target) && fs.readFileSync(target).indexOf(Buffer.from(pdf)) > 0).toBe(true);
  const words = fs.readFileSync(target).toString('latin1');
  for (const s of ['ideas/A synthetic idea.md', 'zyxwritten here', 'researchbase-records.json', '"format": "researchbase-written"']) expect(words).toContain(s);
  fs.rmSync(target);
  await dialog.getByRole('checkbox', { name: /Include the PDFs/ }).uncheck();
  await dialog.getByRole('button', { name: 'Save researchbase-library.zip' }).click();
  await expect(dialog.getByText(/\(1 paper, 0 files\) was handed to the save dialog/)).toBeVisible();
  await expect.poll(() => fs.existsSync(target)).toBe(true);
  expect(fs.readFileSync(target).indexOf(Buffer.from(pdf))).toBe(-1);
});

test('a PDF report is printed in a window without scripts or network (REQ-EXP-05, D-63)', async () => {
  await onboard(page);
  const target = path.join(dataDir, 'chosen', 'report.pdf');
  fs.mkdirSync(path.dirname(target));
  await app.evaluate((_e, t) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { savePath: () => t }; }, target);
  const file = path.join(dataDir, 'Report test.pdf');
  fs.writeFileSync(file, syntheticPdf([['Report test', 'Body.']]));
  await importFiles(page, [file]);
  const row = page.getByRole('row').filter({ hasText: 'Report test' }).first();
  await row.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /Export BibTeX/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'PDF report' }).click();
  await dialog.getByRole('textbox', { name: 'Report title' }).fill('Synthetic report');
  await dialog.getByRole('button', { name: 'Save researchbase-report.pdf' }).click();
  await expect.poll(() => fs.existsSync(target) && fs.statSync(target).size > 1000).toBe(true);
  await expect(dialog.getByText('researchbase-report.pdf was handed to the save dialog.')).toBeVisible();
  expect(fs.readFileSync(target).subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // The print window's own isolation, without the report's escaping or policy (review M20-01): raw HTML sent through
  // the bridge with an image on the network, local files named directly and in forms that only look like the
  // report's own page (a query naming it, in an image and in a frame), a UNC host, and a script that would fetch if
  // scripts ran. The page must print, nothing but the page's own address may load, and no local file's text may
  // reach the PDF.
  type Stats = { __rbStats: { blockedRequests: string[]; printLoaded: string[] } };
  let connections = 0;
  const listener = net.createServer((s) => { connections++; s.destroy(); });
  await new Promise<void>((ok) => listener.listen(0, '127.0.0.1', ok));
  const hintOrigin = `http://127.0.0.1:${(listener.address() as net.AddressInfo).port}`;
  const raw = [
    '<!DOCTYPE html><p>raw page</p>',
    '<img src="https://example.org/report-image.png">',
    '<img src="file:///C:/Windows/win.ini">',
    '<iframe src="file:///C:/Windows/win.ini?/rb-report-x.html"></iframe>',
    '<iframe src="file:///C:/Windows/system.ini?/rb-report-y.html"></iframe>',
    '<img src="file:///C:/Windows/win.ini?/rb-report-z.html">',
    '<img src="file://no-such-host.invalid/s/rb-report-w.html">',
    '<script>fetch("https://example.org/script-ran")</script>',
    // Its own scheme under another address, and the application's page: the filter must refuse both (review M21-12).
    '<img src="rb-print://report/other">',
    '<img src="app://rb/index.html">',
    // Hints are not requests, so the filter never sees them: a listener here counts what connects.
    `<link rel="preconnect" href="${hintOrigin}"><link rel="dns-prefetch" href="${hintOrigin}">`,
  ].join('');
  const before = await app.evaluate(() => (globalThis as unknown as Stats).__rbStats.blockedRequests.length);
  const printed = await page.evaluate(async (html) => { const r = await (window as unknown as { rb: { printPdf(h: string): Promise<Uint8Array | null> } }).rb.printPdf(html); return r ? Array.from(r) : null; }, raw);
  expect(printed).not.toBeNull();
  const blocked = await app.evaluate((_e, n) => (globalThis as unknown as Stats).__rbStats.blockedRequests.slice(n), before);
  expect(blocked).toContain('https://example.org/report-image.png');
  expect(blocked.some((u) => u.includes('script-ran'))).toBe(false);
  expect(blocked).toContain('rb-print://report/other');
  expect(blocked).toContain('app://rb/index.html');
  // The PDF is made, so the hints were read. One connection of the test's own shows that the listener counts, and
  // comes after any the hints opened.
  await new Promise<void>((ok) => { const s = net.connect((listener.address() as net.AddressInfo).port, '127.0.0.1'); s.on('error', () => {}); s.on('close', () => ok()); });
  listener.close();
  expect(connections, 'connections, the last being the test’s own').toBe(1);
  const text = await extractPdf(new Uint8Array(printed!), { root: pdfjsPackageDir() });
  // A tagged PDF, so a screen reader reads it in order (review M20-10).
  const pdfText = Buffer.from(printed!).toString('latin1');
  expect(pdfText).toContain('/StructTreeRoot');
  expect(pdfText).toMatch(/\/MarkInfo\s*<<[^>]*\/Marked\s+true/);
  expect(text.ok).toBe(true);
  const words = text.ok ? text.map.pages.map((pg) => pg.text).join(' ') : '';
  expect(words).toContain('raw page');
  // win.ini and system.ini begin with these section names on every Windows installation.
  for (const leak of ['[fonts]', '[extensions]', '[drivers]', '16-bit']) expect(words, leak).not.toContain(leak);
  const loaded = await app.evaluate(() => (globalThis as unknown as Stats).__rbStats.printLoaded);
  expect(loaded.length).toBeGreaterThan(0);
  expect(loaded.every((u) => /^rb-print:\/\/report\/[0-9a-f-]{36}$/.test(u)), loaded.join(' ')).toBe(true);
  // Oversized or non-string input is refused, and no report file is left behind.
  expect(await page.evaluate(async () => (window as unknown as { rb: { printPdf(h: unknown): Promise<unknown> } }).rb.printPdf('x'.repeat(5_000_001)))).toBeNull();
  const tmp = await app.evaluate(() => (process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'));
  expect(fs.readdirSync(tmp).filter((n) => n.startsWith('rb-report-'))).toEqual([]);
});

test('M1-12: Trash shows a paper as soon as it is moved there, and not once it is restored', async () => {
  await onboard(page);
  const file = path.join(dataDir, 'Trash test.pdf');
  fs.writeFileSync(file, syntheticPdf([['Trash test', 'Body.']]));
  await importFiles(page, [file]);
  const row = page.getByRole('row').filter({ hasText: 'Trash test' }).first();
  await row.getByRole('checkbox').first().check();
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('button', { name: /^Trash/ }).first().click();
  const trash = page.getByRole('table', { name: 'Trash' });
  await expect(trash).toContainText('Trash test', { timeout: 2000 });
  await trash.getByRole('button', { name: 'Restore' }).click();
  // An empty Trash shows no table at all.
  await expect(page.getByRole('table', { name: 'Trash' }).filter({ hasText: 'Trash test' })).toHaveCount(0, { timeout: 2000 });
  await page.getByRole('button', { name: /^All papers/ }).first().click();
  await expect(page.getByRole('row').filter({ hasText: 'Trash test' })).toHaveCount(1);
});

test('Home and a project show what was done in this library, and open it (REQ-WS-04, REQ-WS-06)', async () => {
  await onboard(page);
  const file = path.join(dataDir, 'Activity test.pdf');
  fs.writeFileSync(file, syntheticPdf([['Activity test', 'Body.']]));
  await importFiles(page, [file]);
  const s = (await rbCall(page, 'getSnapshot', [])).value as { workspaces: { id: string }[]; works: { work: { id: string } }[] };
  const projectId = (await rbCall(page, 'createProject', [{ workspaceId: s.workspaces[0]!.id, name: 'Activity project', description: '', visibility: 'private' }])).value as string;
  expect((await rbCall(page, 'addToProject', [[s.works[0]!.work.id], projectId, null])).ok).toBe(true);
  await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click();
  const recent = page.getByRole('region', { name: 'Recent activity' });
  await expect(recent).toContainText('imported “Activity test”');
  await expect(recent).toContainText('added “Activity test” to Activity project');
  await expect(recent).toContainText('created the project “Activity project”');
  // The latest first, in the order they were made (review M20-11).
  await expect(recent.locator('.home-row').first()).toContainText('added “Activity test” to Activity project');
  // Each button says what it opens, and goes to what the event is about.
  await expect(recent.locator('.home-row').filter({ hasText: 'created the project' }).getByRole('button', { name: 'Open project' })).toBeVisible();
  await recent.locator('.home-row').filter({ hasText: 'imported “Activity test”' }).getByRole('button', { name: 'Open paper' }).click();
  await expect(page.getByRole('heading', { name: 'Activity test' }).first()).toBeVisible();
  // The project shows its own events only.
  await page.keyboard.press('ControlOrMeta+K');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByRole('combobox').fill('Activity project');
  await expect(palette.getByRole('option').first()).toContainText('Activity project');
  await page.keyboard.press('Enter');
  await page.getByRole('tablist', { name: 'Project sections' }).getByRole('tab', { name: 'Activity', exact: true }).click();
  await expect(page.getByRole('main')).toContainText('added “Activity test” to Activity project');
  await expect(page.getByRole('main')).not.toContainText('imported “Activity test”');
  // A paper in Trash is still named, but nothing offers to open it (review M20-11).
  expect((await rbCall(page, 'trashWorks', [[s.works[0]!.work.id]])).ok).toBe(true);
  await page.getByRole('navigation').getByRole('button', { name: 'Home', exact: true }).click();
  const moved = recent.locator('.home-row').filter({ hasText: 'moved “Activity test” to Trash' });
  await expect(moved).toHaveCount(1);
  await expect(moved.getByRole('button')).toHaveCount(0);
  await expect(recent.locator('.home-row').filter({ hasText: 'imported “Activity test”' }).getByRole('button')).toHaveCount(0);
});

test('M1-05: a packaged build has no DevTools, whatever RB_DEVTOOLS says (scenario 2)', async () => {
  test.skip(process.env.RB_PACKAGED !== '1', 'packaged build only');
  await app.close();
  ({ app, page } = await launch(dataDir, { RB_DEVTOOLS: '1' }));
  const r = await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    const devTools = (wc as unknown as { getLastWebPreferences(): { devTools?: boolean } }).getLastWebPreferences().devTools;
    wc.openDevTools();
    await new Promise((res) => setTimeout(res, 500));
    return { devTools, opened: wc.isDevToolsOpened() };
  });
  // getLastWebPreferences() does not report a false devTools key; what counts is that DevTools do not open.
  expect(r.devTools).not.toBe(true);
  expect(r.opened).toBe(false);
});
