/// <reference types="node" />
// Import from Zotero in the application (REQ-ZOT-01 to REQ-ZOT-07, D-55), against a synthetic Zotero local API that
// this test serves over real loopback HTTP. A development build reads it on a free port given by RB_TEST_ZOTERO_PORT
// (honoured only unpacked), so the tests run beside a real Zotero without touching it. A packaged build reads
// localhost:23119 only: there, when anything already accepts connections on that port, on 127.0.0.1 or ::1, the tests
// are skipped, so they never talk to a real Zotero. Binding alone is no proof of a free port: Windows lets a
// dual-stack socket bind beside a program that holds 127.0.0.1:23119.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { buildPdf, textBlock } from '../../../../packages/core/src/fixtures/pdf';
import { StandInZotero } from '../../../../packages/core/src/fixtures/zotero';
import { launch, removeDir, tempData } from './launch';

let dataDir: string;
let app: ElectronApplication;
let page: Page;
let server: http.Server | null = null;
let requests: { method: string; url: string }[] = [];

const article = (key: string, version: number, extra: Record<string, unknown>) => ({ key, version, data: { key, version, itemType: 'journalArticle', creators: [{ creatorType: 'author', firstName: 'Ana', lastName: 'Ruiz' }], date: '2021', publicationTitle: 'Journal of Tests', ...extra } });
const ITEMS = [
  article('ITEMAAAA', 5, { title: 'Spectral partitioning of synthetic graphs', collections: ['COLLAAAA'], citationKey: 'ruiz2021spectral', tags: [{ tag: 'graphs' }] }),
  article('ITEMBBBB', 6, { title: 'Methods for synthetic eigenvectors', collections: ['COLLBBBB'] }),
  article('ITEMCCCC', 7, { title: 'Outside the selection', collections: ['COLLCCCC'] }),
  { key: 'NOTEAAAA', version: 1, data: { key: 'NOTEAAAA', version: 1, itemType: 'note', parentItem: 'ITEMAAAA', note: '<p>A <b>synthetic</b> note &lt;img src=x onerror="window.pwned=1"&gt;</p><script>window.pwned=2</script>' } },
];
const COLLECTIONS = [
  { data: { key: 'COLLAAAA', name: 'Thesis', parentCollection: false } },
  { data: { key: 'COLLBBBB', name: 'Methods', parentCollection: 'COLLAAAA' } },
  { data: { key: 'COLLCCCC', name: 'Other', parentCollection: false } },
];

/** Whether anything accepts a connection on the port at this address. */
const packaged = process.env.RB_PACKAGED === '1';
let port = 23119;

const listening = (host: string) => new Promise<boolean>((resolve) => {
  const s = net.connect({ host, port });
  s.setTimeout(1000, () => { s.destroy(); resolve(false); });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});
/** True when nothing listens on the port of localhost, IPv4 or IPv6. */
const portFree = async () => !(await listening('127.0.0.1')) && !(await listening('::1'));

/** Serves the synthetic library on the port of localhost, IPv4 and IPv6; false when anything already listens there. */
async function serveZotero(): Promise<boolean> {
  if (!(await portFree())) return false;
  const s = http.createServer((req, res) => {
    requests.push({ method: req.method!, url: req.url! });
    const u = new URL(req.url!, 'http://localhost');
    const start = Number(u.searchParams.get('start') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 25);
    const send = (all: unknown[]) => {
      res.setHeader('total-results', String(all.length));
      res.setHeader('last-modified-version', '10');
      res.setHeader('content-type', 'application/json');
      // As Zotero's own answers say (ADR 0042).
      res.setHeader('x-zotero-version', '7.0.0');
      res.setHeader('zotero-api-version', '3');
      res.end(JSON.stringify(all.slice(start, start + limit)));
    };
    if (u.pathname === '/api/users/0/groups') send([]);
    else if (u.pathname === '/api/users/0/collections') send(COLLECTIONS);
    else if (u.pathname === '/api/users/0/items') send(ITEMS);
    // A collection's own papers, and what belongs to a paper (Run 4 W2.2: only chosen collections are read).
    else if (/^\/api\/users\/0\/collections\/[A-Z0-9]+\/items\/top$/.test(u.pathname)) { const k = u.pathname.split('/')[5]; send(ITEMS.filter((i) => !('parentItem' in i.data) && ((i.data as { collections?: string[] }).collections ?? []).includes(k!))); }
    else if (/^\/api\/users\/0\/items\/[A-Z0-9]+\/children$/.test(u.pathname)) { const k = u.pathname.split('/')[5]; send(ITEMS.filter((i) => (i.data as { parentItem?: string }).parentItem === k)); }
    else if (u.pathname === '/connector/ping') { res.end('Zotero is running'); }
    else { res.statusCode = 404; res.end(); }
  });
  const ok = await new Promise<boolean>((resolve) => {
    s.once('error', () => resolve(false));
    s.listen({ port, host: '::', ipv6Only: false }, () => resolve(true));
  });
  if (ok) server = s;
  return ok;
}

/** A port of localhost that nothing listens on now. */
async function freePort(): Promise<number> {
  for (;;) {
    const p = await new Promise<number>((resolve) => { const s = http.createServer(); s.listen({ port: 0, host: '::', ipv6Only: false }, () => { const a = s.address() as net.AddressInfo; s.close(() => resolve(a.port)); }); });
    port = p;
    if (await portFree()) return p;
  }
}

test.beforeEach(async () => {
  requests = [];
  dataDir = tempData();
  port = packaged ? 23119 : await freePort();
  ({ app, page } = await launch(dataDir, packaged ? {} : { RB_TEST_ZOTERO_PORT: String(port) }));
});

test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T,>(p: Page, m: string, a: unknown[] = []) => p.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
type Snap = {
  capabilities: { zotero: boolean };
  works: { work: { id: string; title: string; citationKey: string; importedFrom: string; tags: string[] }; projectIds: string[] }[];
  collections: { id: string; projectId: string; parentId: string | null; name: string }[];
};
type Note = { workId: string; body: string; origin: { kind: string } };

test('says when Zotero is not running, and offers to try again (REQ-ZOT-01)', async () => {
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  test.skip(!(await portFree()), 'Something listens on port 23119 (Zotero may be running); this test needs it free.');
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Import from Zotero' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Import from Zotero' });
  // Said once, by the connection check, with its reason and a way to try again (review R4-1-14): not also as a second alert.
  await expect(dialog.getByTestId('zotero-check')).toContainText(/Zotero is not running|not found where it is usually installed/);
  await expect(dialog.getByRole('button', { name: 'Check again' })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('imports chosen collections with their subcollections into a project, keeps keys, notes as text, and duplicates nothing when run again (REQ-ZOT-01 to REQ-ZOT-07, D-55)', async () => {
  test.skip(!(await serveZotero()), 'Something listens on port 23119 (Zotero may be running); this test never reads a real library.');
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  expect((await call<Snap>(page, 'getSnapshot')).capabilities.zotero).toBe(true);
  const ws = (await call<{ workspaces: { id: string; kind: string }[] }>(page, 'getSnapshot')).workspaces.find((w) => w.kind === 'personal')!.id;
  const projectId = await call<string>(page, 'createProject', [{ workspaceId: ws, name: 'Zotero thesis', description: '', visibility: 'private' }]);

  const importOnce = async (expectStatus: RegExp, button: RegExp) => {
    await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
    // An empty library offers the button; otherwise it is in the Import menu.
    const direct = page.getByRole('button', { name: 'Import from Zotero' });
    if (await direct.count()) await direct.first().click();
    else {
      await page.getByRole('button', { name: 'Import', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Import from Zotero…' }).click();
    }
    const dialog = page.getByRole('dialog', { name: 'Import from Zotero' });
    const tree = dialog.getByRole('list', { name: 'Zotero collections' });
    await tree.getByRole('checkbox', { name: /Thesis/ }).check();
    await expect(tree.getByRole('checkbox', { name: /Methods/ })).toBeChecked();
    await dialog.getByLabel('Add to').selectOption({ label: 'Zotero thesis' });
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(dialog.getByRole('status')).toContainText(expectStatus);
    await dialog.getByRole('button', { name: button }).click();
    const told = page.getByRole('dialog', { name: 'What became of everything in Zotero' });
    // The chosen collections only: their two papers and a note; the paper in "Other" is not read (Run 4 W2.2).
    await expect(told.getByTestId('zotero-report')).toContainText('3 entries in Zotero, each with one line here');
    await told.getByRole('contentinfo').or(told).getByRole('button', { name: 'Close' }).last().click();
    await expect(told).toBeHidden();
  };

  await importOnce(/2 new/, /^Import 2$/);
  const snap = await call<Snap>(page, 'getSnapshot');
  const fromZotero = snap.works.filter((w) => w.work.importedFrom === 'zotero');
  expect(fromZotero.map((w) => w.work.title).sort()).toEqual(['Methods for synthetic eigenvectors', 'Spectral partitioning of synthetic graphs']);
  const spectral = fromZotero.find((w) => w.work.title.startsWith('Spectral'))!;
  expect(spectral.work.citationKey).toBe('ruiz2021spectral');
  expect(spectral.projectIds).toContain(projectId);
  const thesis = snap.collections.find((c) => c.name === 'Thesis' && c.projectId === projectId)!;
  const methods = snap.collections.find((c) => c.name === 'Methods' && c.projectId === projectId)!;
  expect(methods.parentId).toBe(thesis.id);
  // The note is text: its markup and script are gone. An encoded tag in its text survives the core as text, so the
  // window is what must show it as text and run nothing (review M10-11).
  const encoded = 'A synthetic note <img src=x onerror="window.pwned=1">';
  expect((await call<Note[]>(page, 'paperNotes', [spectral.work.id])).map((n) => [n.body, n.origin.kind])).toEqual([[encoded, 'zotero']]);
  // Shown in the paper's details as text.
  await page.getByRole('row', { name: /Spectral partitioning/ }).first().click();
  const notesRegion = page.getByRole('region', { name: 'Notes' });
  await expect(notesRegion).toContainText(encoded);
  expect(await notesRegion.locator('img').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();

  // Again: nothing new, nothing twice.
  await importOnce(/0 new, 2 already imported and unchanged/, /Bring what is missing/);
  const again = await call<Snap>(page, 'getSnapshot');
  expect(again.works.filter((w) => w.work.importedFrom === 'zotero')).toHaveLength(2);
  expect(again.collections.filter((c) => c.projectId === projectId && (c.name === 'Thesis' || c.name === 'Methods'))).toHaveLength(2);
  const notes = await Promise.all(again.works.map((w) => call<Note[]>(page, 'paperNotes', [w.work.id])));
  expect(notes.flat()).toHaveLength(1);
  // Zotero was only read.
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every((r) => r.method === 'GET' && (r.url.startsWith('/api/') || r.url === '/connector/ping'))).toBe(true);
  // The whole library is never read: only the connection check asks it for one entry.
  expect(requests.filter((r) => /^\/api\/users\/0\/items\?/.test(r.url)).every((r) => /[?&]limit=1(&|$)/.test(r.url))).toBe(true);
});

test('brings PDFs, a lone PDF, further files and annotations after the folder is allowed, accounts for every entry, and the paper opens with its marks (REQ-ZOT-09, D-107)', async () => {
  test.skip(packaged, 'Needs its own port for the stand-in: a packaged build asks localhost:23119 only.');
  const pdf = (title: string) => buildPdf([{ content: [textBlock('F2', 20, 72, 720, 24, [title]), textBlock('F1', 12, 72, 690, 14, ['Ana Ruiz']), textBlock('F1', 10, 72, 640, 14, ['Abstract', 'Caches admit what they expect to serve again.'])].join('\n') }]);
  const zotero = new StandInZotero(path.join(dataDir, 'zotero'));
  const reading = zotero.collection('Reading');
  const paper = zotero.item('Sieves of Sand', { collections: [reading] });
  const main = zotero.stored('sand.pdf', pdf('Sieves of Sand'), paper);
  zotero.stored('appendix.pdf', pdf('An appendix'), paper);
  zotero.stored('data.csv', Buffer.from('a,b\n1,2\n'), paper, { contentType: 'text/csv' });
  zotero.stored('scan_0042.pdf', pdf('Sieves of Glass'), undefined, { collections: [reading] });
  zotero.stored('gone.pdf', null, zotero.item('Sieves of Salt', { collections: [reading] }));
  zotero.mark('highlight', main, [[72, 624, 140, 636]], { annotationText: 'Caches admit', annotationComment: 'why these?', annotationColor: '#5fb236' });
  zotero.mark('image', main, [[100, 300, 200, 400]]);
  await zotero.start(port);
  try {
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
    await page.getByRole('button', { name: 'Import from Zotero' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Import from Zotero' });
    await dialog.getByRole('checkbox', { name: 'The whole library' }).check();
    await expect(dialog.getByLabel('Add to')).toHaveValue('+|');
    await dialog.getByRole('button', { name: 'Preview' }).click();
    const folders = dialog.getByRole('list', { name: 'Folders to read' });
    await expect(folders.getByRole('checkbox')).toHaveCount(1);
    await expect(folders).toContainText('4 files');
    await dialog.getByRole('button', { name: 'Allow and go on' }).click();
    await expect(dialog.getByRole('status')).toContainText('3 new');
    await dialog.getByRole('button', { name: 'Import 3' }).click();
    const report = page.getByTestId('zotero-report');
    await expect(report).toContainText(`${zotero.entries.length} entries in Zotero, each with one line here · 1 to look at`);
    await expect(report.getByRole('table', { name: 'Entries of Zotero' })).toContainText('The file is not on this computer');
    await report.getByRole('radio', { name: /Everything/ }).click();
    await report.getByRole('button', { name: 'Open Sieves of Sand' }).click();
    // The paper with its marks, in the colour they had in Zotero.
    await expect(page.locator('.pdf-mark.hl-note').first()).toHaveCSS('background-color', /rgba\(95, 178, 54/, { timeout: 20_000 });
    await expect(page.locator('.region-anno')).toHaveCount(1);
    const snap = await call<{ works: { work: { title: string }; versions: { version: { kind: string; label: string } }[] }[]; projects: { name: string }[]; collections: { name: string }[] }>(page, 'getSnapshot');
    expect(snap.works.map((w) => [w.work.title, w.versions.map((v) => v.version.kind)]).sort()).toEqual([['Sieves of Glass', ['pdf']], ['Sieves of Salt', []], ['Sieves of Sand', ['pdf', 'supplement', 'supplement']]]);
    expect([snap.projects.some((p) => p.name === 'Zotero'), snap.collections.some((c) => c.name === 'Reading')]).toEqual([true, true]);
    expect(zotero.requests.every((q) => q.startsWith('GET '))).toBe(true);
  } finally {
    await zotero.stop();
  }
});

test('a packaged build ignores RB_TEST_ZOTERO_PORT and reads only localhost:23119 (review M10-11)', async () => {
  test.skip(!packaged, 'Packaged builds only: development builds honour the test port by design.');
  test.skip(!(await portFree()), 'Something listens on port 23119 (Zotero may be running); this test never sends a request to it.');
  // A synthetic Zotero on another port, named in the variable a development build would follow.
  const decoy: { url: string }[] = [];
  const s = http.createServer((req, res) => { decoy.push({ url: req.url! }); res.setHeader('content-type', 'application/json'); res.end('[]'); });
  const decoyPort = await new Promise<number>((resolve) => s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port)));
  try {
    await app.close();
    ({ app, page } = await launch(dataDir, { RB_TEST_ZOTERO_PORT: String(decoyPort) }));
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    const r = await page.evaluate(async () => (await (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; error?: { message: string } }> } }).rb.call('zoteroLibraries', [])));
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/not reachable/);
    expect(decoy).toEqual([]);
  } finally {
    await new Promise<void>((r) => s.close(() => r()));
  }
});


test('a slow Zotero: the read shows its progress, tries a page again, can be stopped, and Try again goes on where it stopped (Run 4 W2)', async () => {
  test.skip(packaged, 'Needs its own port and short time limits: a packaged build takes neither.');
  // 250 papers in one collection; the page from entry 101 stays silent until the test lets it answer.
  const big = Array.from({ length: 250 }, (_, i) => article(`BIG${String(i).padStart(5, '0')}`, 3, { title: `Synthetic paper ${i + 1}`, collections: ['COLLBIGG'] }));
  let silent = true;
  const seen: string[] = [];
  const s = http.createServer((req, res) => {
    seen.push(req.url!);
    const u = new URL(req.url!, 'http://localhost');
    const start = Number(u.searchParams.get('start') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 25);
    const send = (all: unknown[]) => {
      res.setHeader('total-results', String(all.length));
      res.setHeader('last-modified-version', '10');
      res.setHeader('content-type', 'application/json');
      res.setHeader('x-zotero-version', '7.0.0');
      res.setHeader('zotero-api-version', '3');
      res.end(JSON.stringify(all.slice(start, start + limit)));
    };
    if (u.pathname === '/connector/ping') res.end('Zotero is running');
    else if (u.pathname === '/api/users/0/groups') send([]);
    else if (u.pathname === '/api/users/0/collections') send([{ data: { key: 'COLLBIGG', name: 'Big', parentCollection: false } }]);
    else if (u.pathname === '/api/users/0/items') send(big);
    else if (u.pathname === '/api/users/0/collections/COLLBIGG/items/top') { if (silent && start >= 100 && limit > 1) return; send(big); }
    else if (/^\/api\/users\/0\/items\/[A-Z0-9]+\/children$/.test(u.pathname)) send([]);
    else { res.statusCode = 404; res.end(); }
  });
  const slowPort = await new Promise<number>((resolve) => s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port)));
  try {
    await app.close();
    ({ app, page } = await launch(dataDir, { RB_TEST_ZOTERO_PORT: String(slowPort), RB_TEST_ZOTERO_ATTEMPT_MS: '400' }));
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
    await page.getByRole('button', { name: 'Import from Zotero' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Import from Zotero' });
    await expect(dialog.getByTestId('zotero-check')).toContainText('Zotero is running and its local API is on: 250 entries');
    await dialog.getByRole('list', { name: 'Zotero collections' }).getByRole('checkbox', { name: /Big/ }).check();
    await dialog.getByRole('button', { name: 'Preview' }).click();
    // Progress, and the slow page tried again with a smaller page and a longer limit.
    const reading = dialog.getByTestId('zotero-reading');
    await expect(reading).toContainText('Reading Zotero: 100 of 250 entries');
    await expect(reading).toContainText(/Zotero is slow: trying entries 101 to 150 again \(try 2/);
    // Three tries, then what was read is kept and the message says where it stopped.
    await expect(dialog.getByRole('alert')).toContainText('Zotero did not answer for 2 seconds while reading entries 101 to 200', { timeout: 30_000 });
    // Zotero answers again; Try again goes on from entry 101.
    silent = false;
    const before = seen.length;
    await dialog.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: /250 new/ })).toBeVisible({ timeout: 20_000 });
    const after = seen.slice(before).filter((r) => r.startsWith('/api/users/0/collections/COLLBIGG/items/top'));
    expect(after[0]).toMatch(/limit=1(&|$)/);
    expect(after.some((r) => /[?&]start=0(&|$)/.test(r) && !/limit=1(&|$)/.test(r))).toBe(false);
    // Stop, during a read that stays silent.
    silent = true;
    await dialog.getByRole('button', { name: 'Back to the collections' }).click();
    await dialog.getByRole('button', { name: 'Preview' }).click();
    await expect(reading).toContainText('Reading Zotero');
    await reading.getByRole('button', { name: 'Stop' }).click();
    await expect(dialog.getByRole('alert')).toContainText('You stopped reading Zotero. What was read is kept', { timeout: 15_000 });
    // The whole library was never read: only the connection check asked it for one entry.
    expect(seen.filter((r) => /^\/api\/users\/0\/items\?/.test(r)).every((r) => /[?&]limit=1(&|$)/.test(r))).toBe(true);
  } finally {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});
