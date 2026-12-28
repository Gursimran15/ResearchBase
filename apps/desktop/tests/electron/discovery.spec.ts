/// <reference types="node" />
// Discover in the application itself (REQ-GRF-03 to 06, 11, 13 to 15; TC-GRF-02, 03, 05, 07, 08). Every service is a stand-in of
// this test on this computer, answering in the form the real one documents: no real service is asked, so this does not show that
// one answers so. Only an unpacked build can be given stand-ins; with the packaged one nothing here asks a scholarly service.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { launch, removeDir, tempData } from './launch';

const PACKAGED = process.env.RB_PACKAGED === '1';
let repo: Buffer | null;
let dataDir: string;
let app: ElectronApplication;
let page: Page;
let server: http.Server;
let at: string;
/** What was asked, by the host it was meant for. */
let asked: { host: string; url: string; body: string; key?: string }[];
/** OpenAlex's budget for this network is used up (Run 4 W3); `refusing`: the hosts that answer 503. */
let spent: boolean;
let refusing: string[];
let broken: string[];
let answers: unknown[];

const W = (n: number) => `https://openalex.org/W${n}`;
const TITLES = ['', 'A Synthetic Cache', 'The Quokka Principle of Eviction', 'Admission by Frequency', 'Scans and Their Costs', 'Caches That Learn', 'Moss on Northern Walls'];
const CITES: Record<number, number[]> = { 1: [2, 3, 4], 5: [1, 2, 3] };
const work = (n: number) => ({
  id: W(n), doi: `https://doi.org/10.5555/w${n}`, ids: {}, title: TITLES[n], publication_year: 2015 + n, type: 'article', cited_by_count: 40 * n, referenced_works: (CITES[n] ?? []).map(W),
  authorships: [{ author: { id: `https://openalex.org/A${n}`, display_name: 'Ada Example', type: 'human' }, raw_author_name: '' }], primary_location: { source: { id: 'https://openalex.org/S1', display_name: 'Journal of Synthetic Tests' }, landing_page_url: null },
  best_oa_location: n === 3 ? { landing_page_url: 'https://repo.example.org/3', pdf_url: 'https://repo.example.org/files/3.pdf', license: 'cc-by', version: 'submittedVersion' } : null, open_access: { is_oa: n === 3 }, topics: [{ display_name: n === 6 ? 'Botany' : 'Caching' }], abstract_inverted_index: { Synthetic: [0] }, is_retracted: n === 4,
});
function openAlex(u: URL): unknown {
  const one = /^\/works\/doi:10\.5555\/w(\d)$/.exec(decodeURIComponent(u.pathname));
  if (one) return TITLES[Number(one[1])] ? work(Number(one[1])) : null;
  if (u.pathname !== '/works') return null;
  const filter = u.searchParams.get('filter') ?? '';
  const ids = [...filter.matchAll(/W(\d)/g)].map((m) => Number(m[1]));
  const words = u.searchParams.get('search')?.toLowerCase();
  const all = [1, 2, 3, 4, 5, 6].filter((n) => (words !== undefined ? TITLES[n]!.toLowerCase().includes(words) : filter.startsWith('ids') ? ids.includes(n) : filter.startsWith('cites') ? (CITES[n] ?? []).some((c) => ids.includes(c)) : false));
  return { meta: { count: all.length }, results: all.map(work) };
}

/** Semantic Scholar as far as these tests use it, in the form its API answers (checked once live, 2026-12-21). */
const s2paper = (n: number) => ({ paperId: n.toString(16).padStart(40, '0'), externalIds: { DOI: `10.5555/w${n}` }, title: TITLES[n], year: 2015 + n, venue: 'Journal of Synthetic Tests', publicationVenue: { name: 'Journal of Synthetic Tests', type: 'journal' }, citationCount: n, isOpenAccess: false, openAccessPdf: null, publicationTypes: ['JournalArticle'], authors: [{ authorId: '501', name: 'Ada Example' }] });
function semanticScholar(u: URL): unknown {
  const p = decodeURIComponent(u.pathname);
  const one = /^\/graph\/v1\/paper\/DOI:10\.5555\/w(\d)$/.exec(p);
  if (one) return TITLES[Number(one[1])] ? s2paper(Number(one[1])) : null;
  const cites = /^\/graph\/v1\/paper\/0+(\d)\/citations$/.exec(p);
  if (cites) return { offset: 0, data: Object.entries(CITES).filter(([, c]) => c.includes(Number(cites[1]))).map(([n]) => ({ citingPaper: s2paper(Number(n)) })) };
  if (p === '/graph/v1/paper/search') { const w = u.searchParams.get('query')!.toLowerCase(); const all = [1, 2, 3, 4, 5, 6].filter((n) => TITLES[n]!.toLowerCase().includes(w)); return { total: all.length, offset: 0, data: all.map(s2paper) }; }
  return null;
}

test.beforeEach(async () => {
  dataDir = tempData();
  [asked, broken, answers, repo, spent, refusing] = [[], [], [], null, false, []];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      const [, host, rest] = /^\/([a-z.]+\.org)(\/.*)$/.exec(req.url!) ?? [null, 'here', req.url!];
      const u = new URL(rest!, 'http://stand-in');
      const key = req.headers.authorization ?? req.headers['x-api-key'];
      asked.push({ host: host!, url: rest!, body, ...(typeof key === 'string' ? { key } : {}) });
      const json = (v: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      if (broken.includes(host!)) return json({}, 500);
      if (refusing.includes(host!)) return json({}, 503);
      if (host === 'api.openalex.org' && spent && !req.headers.authorization) return res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '39527', 'x-ratelimit-remaining-usd': '0', 'x-ratelimit-limit-usd': '0.1' }).end('{"reason":"daily_budget"}');
      if (host === 'api.semanticscholar.org') { const v = semanticScholar(u); return v ? json(v) : json({ error: 'not found' }, 404); }
      if (host === 'api.openalex.org') { const v = openAlex(u); return v ? json(v) : json({}, 404); }
      if (host === 'api.crossref.org') {
        const n = TITLES.findIndex((t) => t && t === u.searchParams.get('query.bibliographic'));
        return u.pathname === '/works' ? json({ message: { items: n > 0 && n !== 2 ? [{ DOI: `10.5555/w${n}`, type: 'journal-article', title: [TITLES[n]], author: [{ given: 'Ada', family: 'Example' }], issued: { 'date-parts': [[2015 + n]] }, 'container-title': ['Journal of Synthetic Tests'] }] : [], 'total-results': 0 } }) : json({}, 404);
      }
      if (host === 'export.arxiv.org') return res.writeHead(200).end('<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>0</opensearch:totalResults></feed>');
      // A repository: a page for a person first, and the file once the test lets it go.
      if (host === 'repo.example.org') return repo ? res.writeHead(200, { 'content-type': 'application/pdf' }).end(repo) : res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Please confirm that you are a person.</html>');
      if (u.pathname === '/search') return json({ results: [{ title: 'A page <b>about</b> caches', url: 'https://example.org/caches', content: 'Words of the page' }, { title: 'Its paper', url: 'https://doi.org/10.5555/w3', content: '' }] });
      return json({ choices: [{ message: { content: JSON.stringify({ items: answers }) }, finish_reason: 'stop' }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  at = `http://127.0.0.1:${port}`;
  ({ app, page } = await launch(dataDir, { RB_TEST_SERVICES_PORT: String(port) }));
  await app.evaluate(() => {
    const g = globalThis as unknown as { __opened: string[]; __rbExternalHooks: unknown };
    g.__opened = [];
    g.__rbExternalHooks = { confirm: async () => true, open: async (url: string) => { g.__opened.push(url); } };
  });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => {
  const r = await (globalThis as unknown as Rb).rb.call(mm as string, (aa as unknown[]).map((x) => (x && typeof x === 'object' && 'bytes' in x ? new Uint8Array(x.bytes as number[]) : x)));
  if (!r.ok) throw new Error(`${mm as string}: ${r.error?.message}`);
  return r.value;
}, [m, a] as const) as Promise<T>;
interface Snap { works: { work: { id: string; title: string; doi?: string; importedFrom: string } }[] }
const library = async () => (await call<Snap>('getSnapshot')).works.map((w) => w.work);
const button = (name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
const discover = () => page.getByRole('navigation').getByRole('button', { name: 'Discover', exact: true }).click();
const way = (label: string) => page.getByLabel('How to search').selectOption({ label });
const dialog = () => page.getByRole('dialog', { name: 'Before it is sent' });
const results = () => page.getByRole('region', { name: 'Results in order' }).getByRole('checkbox');
/** The paper the searches begin with, added as from a file. */
async function paper(): Promise<void> {
  const bytes = [...Buffer.from('@article{a, title = {A Synthetic Cache}, author = {Example, Ada}, year = 2016, doi = {10.5555/w1}}')];
  const { planId } = await call<{ planId: string }>('planReferences', ['a.bib', { bytes }]);
  await call('applyReferences', [planId, [], { projectId: null, collectionId: null }]);
  expect(await library()).toHaveLength(1);
}
/** The files that hold a word, once the program has ended: it holds them while it runs. */
const onDisk = (word: string) => fs.readdirSync(dataDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name)).includes(word)).map((e) => e.name);

test('a search around a paper sends only its identifier, finds what is linked, and adds what is chosen (TC-GRF-02, 03)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  await paper();
  await discover();
  await button('Add papers').click();
  await page.getByRole('dialog', { name: 'Choose seed papers' }).getByRole('checkbox', { name: /A Synthetic Cache/ }).check();
  await button('Use 1 seed').click();
  await button('Search around 1 paper').click();
  await expect(dialog().getByRole('list', { name: 'What is sent' })).toHaveText('doi:10.5555/w1');
  await picture('discover-before');
  expect(asked).toEqual([]);
  await button('Send and search').click();
  await expect(results()).toHaveCount(4);
  await expect(button('Stop')).toHaveCount(0);
  expect(new Set(asked.map((a) => a.host))).toEqual(new Set(['api.openalex.org']));
  for (const a of asked) expect(decodeURIComponent(a.url)).not.toMatch(/Synthetic|Cache/);
  const row = page.locator('[data-result-id="openalex:W5"]');
  await expect(row).toContainText('Cites “A Synthetic Cache”');
  await expect(page.locator('[data-result-id="openalex:W4"]')).toContainText('Retracted');
  await picture('discover-results');

  // Links leave through the reader's own browser.
  await page.getByRole('link', { name: /free copy of “Admission by Frequency”/ }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual(['https://repo.example.org/3']);

  await page.getByLabel('Select Caches That Learn').check();
  await button('Preview and import').click();
  await page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await library()).map((w) => [w.title, w.importedFrom])).toContainEqual(['Caches That Learn', 'discover']);
  const close = page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Close' });
  if (await close.count()) await close.first().click();
  await expect(row).toContainText('In your library');

  await page.getByRole('radio', { name: 'Graph' }).click();
  // The one that was added is drawn as a paper of the library.
  await expect(page.locator('[data-node-kind="external"]')).toHaveCount(3);
  await expect(page.locator('[data-edge-kind="cites"]')).toHaveCount(4);
  await picture('discover-graph');

  // The search is still there after another page was looked at, and gone with the program.
  await page.getByRole('navigation').getByRole('button', { name: 'Library' }).click();
  await discover();
  await expect(results()).toHaveCount(4);
  await app.close();
  // What was found and not chosen was in memory only.
  expect(onDisk('Caches That Learn')).not.toEqual([]);
  expect(onDisk('Quokka')).toEqual([]);
});

test('a service that fails takes nothing away, and can be asked again (TC-GRF-05)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  await discover();
  await way('By words');
  broken = ['api.crossref.org'];
  await page.getByLabel('Words to search for').fill('cache');
  await button('Search by words').click();
  await expect(dialog()).toContainText('OpenAlex (api.openalex.org), Crossref (api.crossref.org) and arXiv (export.arxiv.org)');
  await button('Send and search').click();
  await expect(results()).toHaveCount(2);
  const said = page.getByRole('region', { name: 'What was asked' });
  await expect(said).toContainText('Crossref failed (500). Try again later.');
  broken = [];
  await button('Ask again: Crossref').click();
  await expect(said).not.toContainText('Crossref failed');
  await expect(results()).toHaveCount(2);
});

test('what an agent names is looked up, and only what a service has can be added (TC-GRF-08)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  answers = [{ title: 'Admission by Frequency', authors: 'Example', year: 2018, doi: '10.5555/w3', why: 'It began this.' }, { title: 'A Paper Nobody Wrote', authors: 'Nobody', year: 2020, doi: '10.5555/w9', why: 'It sounds right.' }];
  await call('setAiProvider', [{ kind: 'local', endpoint: `${at}/v1`, model: 'small-model', room: 8_000 }]);
  await call('updateSettings', [{ aiEnabled: true }]);
  await discover();
  await way('Ask an agent');
  await page.getByLabel('What are you looking for?').fill('Which caches count?');
  await button('Ask the agent').click();
  await expect(dialog()).toContainText('services that ResearchBase does not see');
  await picture('discover-agent-before');
  expect(asked).toEqual([]);
  await dialog().getByRole('button', { name: /^Send to/ }).click();
  const named = page.getByRole('region', { name: 'What the agent named' });
  await expect(named.getByRole('listitem')).toHaveText([/^Found Admission by Frequency/, /^Not found A Paper Nobody Wrote/], { timeout: 20_000 });
  await expect(results()).toHaveCount(1);
  await picture('discover-agent');
  // Off means gone, also what was said before.
  await call('updateSettings', [{ aiEnabled: false }]);
  await expect(page.getByText('What an agent named is not shown.')).toBeVisible();
  await expect(page.getByText('A Paper Nobody Wrote')).toHaveCount(0);
  await app.close();
  expect(onDisk('Nobody Wrote')).toEqual([]);
});

test('a paper that is not public is not told to an agent, and not looked up where one names it (REQ-AI-04, review M40-01)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  await paper();
  const [own] = await library();
  await call('updateWork', [own!.id, { title: 'Quiet Admission for Bursty Caches', status: 'unpublished' }]);
  answers = [{ title: 'Quiet Admission for Bursty Caches', authors: 'Ada Example' }, { title: 'Admission by Frequency', authors: 'Example', year: 2018, doi: '10.5555/w3' }];
  await call('setAiProvider', [{ kind: 'local', endpoint: `${at}/v1`, model: 'small-model', room: 8_000 }]);
  await call('updateSettings', [{ aiEnabled: true }]);
  await discover();
  await way('Ask an agent');
  await page.getByLabel('What are you looking for?').fill('Which caches count?');
  await button('Add papers').click();
  await page.getByRole('dialog', { name: 'Choose seed papers' }).getByRole('checkbox', { name: /Quiet Admission/ }).check();
  await button('Use 1 seed').click();
  const tell = page.getByRole('checkbox', { name: /^Tell it these papers/ });
  await tell.check();
  await button('Ask the agent').click();
  await expect(page.getByRole('alert')).toContainText('“Quiet Admission for Bursty Caches” is not used for searches outside your library: it is not public.');
  expect(asked).toEqual([]);
  await tell.uncheck();
  await button('Ask the agent').click();
  await dialog().getByRole('button', { name: /^Send to/ }).click();
  await expect(page.getByRole('region', { name: 'What the agent named' }).getByRole('listitem')).toHaveText([/^Held back Quiet Admission.*stays here/, /^Found Admission by Frequency/], { timeout: 20_000 });
  for (const a of asked.filter((x) => x.host !== 'here')) expect(decodeURIComponent(a.url)).not.toContain('Quiet');
  // Off and on again, what it named does not come back (review M40-07).
  await call('updateSettings', [{ aiEnabled: false }]);
  await expect(page.getByText('What an agent named is not shown.')).toBeVisible();
  await call('updateSettings', [{ aiEnabled: true }]);
  await expect(button('Ask the agent')).toBeVisible();
  await expect(page.getByText('Admission by Frequency')).toHaveCount(0);
});

test('Google Scholar opens in the browser with the words typed, and pages of a service of one’s own are only links (TC-GRF-07)', async () => {
  await discover();
  await way('Scholar and the internet');
  await page.getByLabel('Words to search for').fill('learning caches');
  await page.getByRole('link', { name: 'Google Scholar' }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual(['https://scholar.google.com/scholar?q=learning%20caches']);
  await button('Settings › Discovery services').click();
  const form = page.getByRole('form', { name: 'Internet search service' });
  await form.getByLabel('Service').selectOption('searxng');
  await form.getByLabel('Address').fill(at);
  await button('Save the search service').click();
  await expect(form.getByRole('status')).toContainText('Saved');
  await picture('discover-settings');
  expect(asked).toEqual([]);
  await discover();
  await way('Scholar and the internet');
  await expect(page.getByLabel('Words to search for')).toHaveValue('learning caches');
  await button('Search the internet here').click();
  const pages = page.getByRole('list', { name: 'Pages found' });
  await expect(pages.getByRole('listitem')).toHaveCount(2);
  expect(asked.map((a) => new URL(a.url, at).searchParams.get('q'))).toEqual(['learning caches']);
  await picture('discover-web');
  // An identifier leads to the lookup, which asks before it sends.
  await button('Look up 10.5555/w3').click();
  await expect(page.getByRole('dialog', { name: 'Add by DOI or arXiv ID' }).getByLabel('DOI, arXiv ID or address')).toHaveValue('10.5555/w3');
  expect(asked).toHaveLength(1);
  // References copied from Scholar go through the same preview as a file.
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('Paste references').fill('@article{x, title = {Pasted From Scholar}, author = {Example, Ada}, year = 2020}');
  await button('Read and preview').click();
  await page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await library()).map((w) => w.title)).toEqual(['Pasted From Scholar']);
});

test('a PDF under an open licence is fetched for a paper of the library only by a click that shows its address (REQ-LIB-07, TC-GRF-05)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  await discover();
  await way('By words');
  await page.getByLabel('Words to search for').fill('Admission');
  await button('Search by words').click();
  await button('Send and search').click();
  const row = page.locator('[data-result-id="openalex:W3"]');
  await expect(row).toContainText('Its PDF can be fetched once the paper is in your library.');
  await row.getByRole('checkbox').check();
  await button('Preview and import').click();
  await page.getByRole('dialog', { name: 'Import references' }).getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await library()).map((w) => w.title)).toEqual(['Admission by Frequency']);
  const close = page.getByRole('dialog').getByRole('button', { name: 'Close' });
  if (await close.count()) await close.first().click();
  await button('Get the PDF of “Admission by Frequency”…').click();
  const fetchIt = page.getByRole('dialog', { name: 'Fetch this PDF?' });
  await expect(fetchIt).toContainText('https://repo.example.org/files/3.pdf');
  await expect(fetchIt).toContainText('It is the version the authors submitted, before review.');
  const there = () => asked.filter((a) => a.host === 'repo.example.org').map((a) => a.url);
  expect(there()).toEqual([]);
  await picture('open-copy');
  await fetchIt.getByRole('button', { name: 'Fetch from repo.example.org' }).click();
  await expect(fetchIt.getByRole('alert')).toContainText('repo.example.org sent a page instead of a PDF. Nothing was kept.');
  await picture('open-copy-refused');
  const versions = async () => (await call<{ works: { versions: { version: { fileName: string; text?: { state: string }; got?: { url: string } } }[] }[] }>('getSnapshot')).works[0]!.versions.map((v) => v.version);
  expect(await versions()).toEqual([]);
  repo = Buffer.from(syntheticPdf([['Admission by Frequency', 'What is used often is let in.']], { title: '' }));
  await fetchIt.getByRole('button', { name: 'Try again' }).click();
  await expect(fetchIt).toHaveCount(0);
  expect(there()).toEqual(['/files/3.pdf', '/files/3.pdf']);
  await expect.poll(versions).toMatchObject([{ fileName: 'Admission by Frequency.pdf', text: { state: 'ready' }, got: { url: 'https://repo.example.org/files/3.pdf' } }]);
  await expect(button(/^Get the PDF/)).toHaveCount(0);
  await row.getByRole('button', { name: 'Open yours' }).click();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await page.getByRole('tab', { name: 'Files' }).click();
  await expect(page.getByText('under the licence cc-by as OpenAlex says; submitted version')).toBeVisible();
});

test('many papers are ordered by what was read, and the first pass goes from one to the next without a network (READ-TRI-01 to 03, TC-RD-05)', async () => {
  const entries = [{ t: 'Eviction by Frequency' }, ...Array.from({ length: 40 }, (_, i) => ({ t: i % 20 === 7 ? `Frequency and Eviction, Part ${i}` : `Moss on Wall ${i}` }))];
  const bytes = [...Buffer.from(entries.map((e, i) => `@article{k${i}, title = {${e.t}}, author = {Example${i}, Ada}, year = 2020}`).join('\n'))];
  const { planId } = await call<{ planId: string }>('planReferences', ['a.bib', { bytes }]);
  await call('applyReferences', [planId, [], { projectId: null, collectionId: null }]);
  const read = (await library()).find((w) => w.title === 'Eviction by Frequency')!;
  await call('setReadingStatus', [[read.id], 'read']);
  await discover();
  await page.getByRole('radio', { name: 'Triage' }).click();
  const first = page.getByRole('region', { name: 'Read first' });
  await expect(first.getByRole('checkbox')).toHaveCount(10);
  await expect(first.locator('.result-item').first()).toContainText('with “Eviction by Frequency”, which you read');
  await expect(page.getByRole('region', { name: 'Drawn from further down' }).getByRole('checkbox')).toHaveCount(5);
  await expect(page.getByRole('region', { name: 'Outside your interests' })).toContainText('None here.');
  await expect(page.getByText('Compared on this computer with 1 paper you read')).toBeVisible();
  await picture('triage');
  for (const i of [0, 1]) await first.getByRole('checkbox').nth(i).check();
  await button('First pass on the 2 selected').click();
  const round = page.getByRole('group', { name: 'Your triage' });
  await expect(round).toContainText('0 of 2 decided');
  await page.getByRole('radiogroup', { name: 'Your decision' }).getByRole('radio', { name: 'Stop here' }).click();
  await expect(round).toContainText('1 of 2 decided');
  await round.scrollIntoViewIfNeeded();
  // The title of the next paper can be long: its button stays inside the panel.
  const [box, next] = await Promise.all([page.getByRole('group', { name: 'Your triage' }).boundingBox(), page.getByRole('button', { name: /^Next: / }).boundingBox()]);
  expect(next!.x + next!.width).toBeLessThanOrEqual(box!.x + box!.width);
  await picture('triage-round');
  // What was typed last is kept, with the cursor still in the box (review M41-11).
  await page.getByRole('textbox', { name: /^Category/ }).fill('A measurement, typed last');
  await round.getByRole('button', { name: /^Next: Frequency and Eviction/ }).click();
  await expect.poll(async () => (await call<{ works: { reader: { pass1: { fiveCs: { category: { text: string } } } } | null }[] }>('getSnapshot')).works.flatMap((w) => w.reader?.pass1.fiveCs.category.text || [])).toEqual(['A measurement, typed last']);
  await page.getByRole('radiogroup', { name: 'Your decision' }).getByRole('radio', { name: 'Continue to Pass 2' }).click();
  await round.getByRole('button', { name: 'Back to the list' }).click();
  // Both were decided on, so they are not proposed again.
  await expect(page.getByText('38 papers', { exact: true })).toBeVisible();
  expect(asked).toEqual([]);
});

test('the field around a paper stands in its first pass, and two papers show what their area rests on (READ-PONE-03, READ-TRI-04, TC-GRF-06)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  await paper();
  const bytes = [...Buffer.from('@article{b, title = {Caches That Learn}, author = {Example, Ada}, year = 2020, doi = {10.5555/w5}}')];
  const { planId } = await call<{ planId: string }>('planReferences', ['b.bib', { bytes }]);
  await call('applyReferences', [planId, [], { projectId: null, collectionId: null }]);
  const ids = Object.fromEntries((await library()).map((w) => [w.title, w.id]));
  await call('setMode', [ids['A Synthetic Cache'], 'pass1']);
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('row', { name: /A Synthetic Cache/ }).dblclick();
  await button('Look up the field around it').click();
  await expect(dialog().getByRole('list', { name: 'What is sent' })).toHaveText('doi:10.5555/w1');
  expect(asked).toEqual([]);
  await button('Send and search').click();
  await expect(page.getByRole('list', { name: 'Most cited of what it cites' }).getByRole('listitem')).toHaveCount(3);
  await expect(page.getByRole('list', { name: 'Most cited of what it cites' }).getByRole('listitem').first()).toContainText('Scans and Their Costs');
  // What cites it is in the library already, so it can be kept as a neighbour.
  const keep = page.getByRole('checkbox', { name: 'Keep Caches That Learn as a neighbour' });
  await keep.click();
  await expect(keep).toBeChecked();
  await button('Look up the field again').scrollIntoViewIfNeeded();
  await picture('field-ring');
  await expect.poll(async () => (await call<{ works: { work: { id: string }; reader: { pass1: { neighbours: string[] } } | null }[] }>('getSnapshot')).works.find((w) => w.work.id === ids['A Synthetic Cache'])!.reader!.pass1.neighbours).toEqual([ids['Caches That Learn']]);

  await discover();
  await button('Add papers').click();
  for (const name of [/A Synthetic Cache/, /Caches That Learn/]) await page.getByRole('dialog', { name: 'Choose seed papers' }).getByRole('checkbox', { name }).check();
  await button('Use 2 seeds').click();
  await button('Search around 2 papers').click();
  await expect(button('Stop')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Area' }).click();
  await expect(page.getByRole('region', { name: 'Cited together' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('region', { name: 'Places that recur' })).toContainText('Journal of Synthetic Tests on 4 papers');
  // The last question of the search itself: which recent papers cite these. Each is named once, also where one cites the other.
  const recent = () => asked.map((a) => /cites:([W\d|]+),from_publication_date/.exec(decodeURIComponent(a.url))?.[1]).find(Boolean);
  await expect.poll(recent).toBe('W1|W5|W2|W3|W4');
  await expect(button('Stop')).toHaveCount(0);
  const n = asked.length;
  await button('Recent work: Journal of Synthetic Tests').click();
  await expect.poll(() => asked.slice(n).map((a) => decodeURIComponent(a.url))).toEqual([expect.stringContaining('filter=primary_location.source.id:S1,from_publication_date:')]);
  await picture('discover-area');
});

test('papers without an identifier are completed by title from the table, a draft stays here, and the search around them goes on (REQ-LIB-11, U-11, U-16)', async () => {
  test.skip(PACKAGED, 'Needs the stand-ins of an unpacked build.');
  const bib = (n: number) => `@misc{k${n}, title = {${TITLES[n]}}, author = {Example, Ada}, year = ${2015 + n}}`;
  const plan = await call<{ planId: string }>('planReferences', ['a.bib', { bytes: [...Buffer.from(`${bib(1)}\n${bib(2)}\n${bib(5)}`)] }]);
  await call('applyReferences', [plan.planId, [], { projectId: null, collectionId: null }]);
  const draft = (await library()).find((w) => w.title === TITLES[5])!.id;
  await call('setPublicationStatus', [[draft], 'unpublished']);
  await discover();
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByLabel(/Select all/i).first().check();
  await button('Look up details…').click();
  const ask = page.getByRole('dialog', { name: 'Look up details online' });
  await expect(ask.getByRole('region', { name: 'Not sent' })).toContainText('Caches That Learn (it is not public)');
  await expect(ask.getByRole('list', { name: 'Titles to send' }).getByRole('checkbox')).toHaveCount(2);
  await expect(ask.getByRole('button', { name: 'Tick what may be sent' })).toBeDisabled();
  await picture('look-up-ask');
  expect(asked).toEqual([]);
  await ask.getByRole('button', { name: /Tick all 2/ }).click();
  await ask.getByRole('button', { name: 'Look up 2 papers' }).click();
  const table = page.getByRole('dialog', { name: /^Check the details of/ });
  await expect(table).toContainText('2 papers surely match what a service knows', { timeout: 20_000 });
  await table.getByRole('button', { name: 'Fill in what is missing or unchecked' }).click();
  await picture('look-up-table');
  await table.getByRole('button', { name: 'Save 2 papers' }).click();
  await expect(table.getByRole('status')).toContainText('2 papers saved');
  const now = await library();
  expect(now.map((w) => [w.title, w.doi]).sort()).toEqual([[TITLES[1], '10.5555/w1'], [TITLES[5], undefined], [TITLES[2], '10.5555/w2']].sort());
  // The draft was in no request.
  expect(asked.map((a) => decodeURIComponent(a.url)).join('\n')).not.toContain('Learn');
  await table.getByRole('button', { name: 'Close' }).last().click();
});

test('with OpenAlex’s budget used up, a search by words shows the other services, names the time, and a key of one’s own is used at once (Run 4 W3)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  spent = true;
  // Switched on in Settings as a person does it: the core refused the whole set of services before (Run 4 W3).
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Discovery services' }).click();
  await page.getByLabel('Use Semantic Scholar (api.semanticscholar.org)').click();
  await expect.poll(async () => (await call<{ settings: { discoveryProviders: Record<string, boolean> } }>('getSnapshot')).settings.discoveryProviders.semanticscholar).toBe(true);
  await discover();
  await way('By words');
  await page.getByLabel('Words to search for').fill('cache');
  await button('Search by words').click();
  await expect(dialog()).toContainText('Semantic Scholar (api.semanticscholar.org)');
  await button('Send and search').click();
  await expect(button('Stop')).toHaveCount(0);
  const said = page.getByRole('region', { name: 'What was asked' });
  await expect(said).toContainText(/OpenAlex: the free budget for this network is used up until (tomorrow at )?\d\d:\d\d\. A free OpenAlex key/);
  await expect(results()).toHaveCount(2);
  await expect(page.locator('[data-result-id]').first()).toContainText(/Semantic Scholar/);
  await expect(said).toContainText('data from Semantic Scholar');
  await expect(page.getByTestId('discover-budget')).toContainText('$0.00 of $0.10 left today for this network, without a key.');
  await picture('discover-openalex-budget');
  await said.getByRole('button', { name: 'Use a key' }).click();
  const form = page.getByRole('form', { name: 'OpenAlex key' });
  const KEY = 'synthetic-openalex-key';
  await form.getByLabel('OpenAlex key').fill(KEY);
  await form.getByRole('button', { name: 'Keep the key' }).click();
  await expect(form.getByRole('status')).toContainText('Kept.');
  asked = [];
  await discover();
  await way('By words');
  await page.getByLabel('Words to search for').fill('cache');
  // What goes is shown before the first search of each kind only.
  await button('Search by words').click();
  await expect(said).toContainText('OpenAlex: 2 of 2');
  await expect(button('Stop')).toHaveCount(0);
  await expect(said).not.toContainText('budget for this network');
  expect(asked.filter((a) => a.host === 'api.openalex.org').map((a) => a.key)).toEqual([`Bearer ${KEY}`]);
  expect(asked.filter((a) => a.host !== 'api.openalex.org').every((a) => a.key === undefined)).toBe(true);
  expect(asked.every((a) => !a.url.includes(KEY))).toBe(true);
  await app.close();
  expect(onDisk(KEY)).toEqual([]);
});

test('with OpenAlex unavailable, a search around a paper finds what cites it at Semantic Scholar (Run 4 W3)', async () => {
  test.skip(PACKAGED, 'the packaged build takes no stand-ins, and no real service is asked');
  refusing = ['api.openalex.org'];
  await call('updateSettings', [{ discoveryProviders: { openalex: true, crossref: true, arxiv: true, semanticscholar: true, unpaywall: false, dblp: false } }]);
  await paper();
  await discover();
  await button('Add papers').click();
  await page.getByRole('dialog', { name: 'Choose seed papers' }).getByRole('checkbox', { name: /A Synthetic Cache/ }).check();
  await button('Use 1 seed').click();
  await button('Search around 1 paper').click();
  await button('Send and search').click();
  await expect(button('Stop')).toHaveCount(0);
  await expect(results()).toHaveCount(1);
  await expect(page.locator('[data-result-id]').first()).toContainText('Cites “A Synthetic Cache”');
  const said = page.getByRole('region', { name: 'What was asked' });
  await expect(said).toContainText('What cites “A Synthetic Cache” (Semantic Scholar)');
  await expect(said).toContainText('“A Synthetic Cache” at OpenAlex');
  const s2id = (1).toString(16).padStart(40, '0');
  expect(asked.filter((a) => a.host === 'api.semanticscholar.org').map((a) => decodeURIComponent(a.url.split('?')[0]!)).sort()).toEqual([`/graph/v1/paper/${s2id}/citations`, `/graph/v1/paper/${s2id}/references`, '/graph/v1/paper/DOI:10.5555/w1']);
  for (const a of asked) expect(decodeURIComponent(a.url)).not.toMatch(/Synthetic|Cache/);
});
