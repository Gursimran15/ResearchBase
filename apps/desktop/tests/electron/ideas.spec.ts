/// <reference types="node" />
// Ideas and comparison tables in the application itself (REQ-IDEA-01, 02, 04, 06; TC-IDEA-01, TC-AI-03), with a
// synthetic PDF and a stand-in for a model server: it gives a fixed answer, so this does not show how good a model is.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

const ABSTRACT = 'We ask whether a cache can learn from its past.';
let dataDir: string;
let app: ElectronApplication;
let page: Page;
let server: http.Server;
let asked: string[];

test.beforeEach(async () => {
  dataDir = tempData();
  asked = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      asked.push((JSON.parse(body) as { messages: { content: string }[] }).messages.at(-1)!.content);
      const items = [{ paper: 1, relation: 'close', text: 'It asks the same of the past', quote: ABSTRACT }, { paper: 1, relation: 'differs', text: 'It is the first', quote: 'Nobody has done this' }];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: 'stop' }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  await new Promise((r) => server.close(r));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
/** A call that is refused fails the test and is not taken for an empty answer. A file crosses as plain numbers. */
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => {
  const r = await (globalThis as unknown as Rb).rb.call(mm as string, (aa as unknown[]).map((x) => (x && typeof x === 'object' && 'bytes' in x ? new Uint8Array(x.bytes as number[]) : x)));
  if (!r.ok) throw new Error(`${mm as string}: ${r.error?.message}`);
  return r.value;
}, [m, a] as const) as Promise<T>;
interface Snap {
  works: { work: { id: string }; versions: { version: { text?: { state: string } } }[] }[];
  ideas: { id: string; title: string; noveltyVerified: boolean; fields: Record<string, string> }[];
  problems: { title: string; status: string }[];
  tables: { title: string; columns: { label: string }[]; cells: Record<string, Record<string, { text: string; nuggetIds: string[] }>> }[];
}
const snap = () => call<Snap>('getSnapshot');
const button = (name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const area = () => page.getByRole('navigation').getByRole('button', { name: /ideas/i }).click();
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };

async function paper(): Promise<string> {
  const bytes = [...syntheticPdf([['A Synthetic Cache', 'Abstract', ABSTRACT, '1 Introduction', 'Memory is slow and caches hide it.'], ['2 Method', 'It improved two of three traces.']])];
  const { workId } = await call<{ workId: string }>('importPdf', [{ bytes }, 'cache.pdf', { projectId: null, collectionId: null }]);
  await expect.poll(async () => (await snap()).works.find((w) => w.work.id === workId)?.versions[0]?.version.text?.state).toBe('ready');
  return workId;
}

test('an open problem becomes an idea, is compared by a model, and stays provisional until its person says otherwise (TC-IDEA-01, TC-AI-03)', async () => {
  const work = await paper();
  await call('updateWork', [work, { title: 'A Synthetic Cache', status: 'published' }]);
  const nuggetId = await call<string>('saveNugget', [{ workId: work, kind: 'claim', text: 'Two of three traces improve', quote: 'It improved two of three traces.', pieceId: 'page-2', checked: true }]);
  await call('saveProblem', [{ title: 'What of the third trace?', whyItMatters: 'It may be the common case.', workId: work, nuggetId }]);
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await call('setAiProvider', [{ kind: 'local', endpoint: at, model: 'small-model', room: 8_000 }]);
  await call('updateSettings', [{ aiEnabled: true }]);

  await area();
  await page.getByRole('radio', { name: /Open problems/ }).click();
  await button('Make idea').click();
  await expect(page.getByLabel('Idea title')).toHaveValue('What of the third trace?');
  await expect(page.getByRole('region', { name: 'Nuggets' }).getByText('It improved two of three traces.')).toBeVisible();
  await page.getByLabel('Existing literature').fill('One paper measures it.');
  await page.getByLabel('Hypothesis').fill('The third trace is a scan.');

  await button('Mark as checked').click();
  await expect(page.getByText('Checked against a literature search')).toBeVisible();
  await button('Compare with the linked papers').click();
  const dialog = page.getByRole('dialog', { name: 'Before it is sent' });
  await dialog.getByText(/^Exactly this/).click();
  const shown = await dialog.getByRole('region', { name: 'The text that is sent' }).innerText();
  for (const s of ['The third trace is a scan.', ABSTRACT, 'Two of three traces improve']) expect(shown).toContain(s);
  expect(asked).toEqual([]);
  await dialog.getByRole('button', { name: /^Send/ }).click();
  const said = page.getByRole('region', { name: 'Compared by a model' });
  await expect(said.getByText('It asks the same of the past')).toBeVisible();
  // Never as a finding that the idea is new (TC-AI-03).
  await expect(said.getByText('Provisional', { exact: true })).toBeVisible();
  await expect(said.getByText(/No other paper was looked at, so it does not say that the idea is new\./)).toBeVisible();
  await expect(said.getByText(/The idea has changed since/)).toHaveCount(0);
  // The point with a quotation that is nowhere is left out, and that is said.
  await expect(said.getByText('It is the first')).toHaveCount(0);
  await expect(said.getByText(/1 point left out/)).toBeVisible();
  expect(asked).toHaveLength(1);
  // A model's answer takes nothing from the person's mark and gives none.
  expect((await snap()).ideas[0]!.noveltyVerified).toBe(true);
  await button('Add to Novelty: It asks the same of the past').click();
  await expect(page.getByLabel('Novelty', { exact: true })).toHaveValue('It asks the same of the past');
  await expect.poll(async () => (await snap()).ideas[0]!.noveltyVerified).toBe(false);
  await expect(said.getByText(/The idea has changed since/)).toBeVisible();
  await picture('idea-page');

  await button('Delete idea').click();
  await page.getByRole('dialog', { name: /^Delete/ }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(async () => { const s = await snap(); return [s.ideas.length, s.problems[0]!.status]; }).toEqual([0, 'open']);
  await expect(page.getByRole('tab', { name: /What of the third trace/ })).toHaveCount(0);
});

test('a table of papers takes what was recorded, is there after a restart, and is saved as LaTeX (REQ-IDEA-06)', async () => {
  const work = await paper();
  await call('updateWork', [work, { title: 'A Synthetic Cache', year: 2024 }]);
  await call('saveNugget', [{ workId: work, kind: 'claim', text: 'Two of three traces improve', quote: '', pieceId: 'page-2', checked: true }]);
  await area();
  await page.getByRole('radio', { name: /Compare papers/ }).click();
  await button('New table').click();
  const dialog = page.getByRole('dialog', { name: 'New table' });
  await dialog.getByLabel('Title').fill('Caches & more');
  await dialog.getByLabel(/For related work/).check();
  await dialog.getByLabel('A Synthetic Cache').check();
  await dialog.getByRole('button', { name: 'Create and open' }).click();
  await button('Use “Two of three traces improve” for Results of A Synthetic Cache').click();
  await page.getByRole('textbox', { name: 'Difference from my work of A Synthetic Cache' }).fill('It needs no second store');
  await page.keyboard.press('Tab');
  await expect.poll(async () => Object.values((await snap()).tables[0]!.cells[work] ?? {}).map((c) => c.text || c.nuggetIds.length)).toEqual([1, 'It needs no second store']);
  await picture('comparison-table');

  await app.close();
  ({ app, page } = await launch(dataDir));
  await area();
  await page.getByRole('radio', { name: /Compare papers/ }).click();
  await button(/Caches & more/).click();
  await expect(page.getByRole('textbox', { name: 'Difference from my work of A Synthetic Cache' })).toHaveValue('It needs no second store');
  const target = path.join(dataDir, 'table.tex');
  await app.evaluate((_e, to) => { (globalThis as { __rbExternalHooks?: object }).__rbExternalHooks = { savePath: () => to }; }, target);
  await button('Export LaTeX').click();
  await expect.poll(() => (fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '')).toContain('\\caption{Caches \\& more}');
  expect(fs.readFileSync(target, 'utf8')).toMatch(/A Synthetic Cache~\\cite\{[^}]+\}.*Two of three traces improve.*It needs no second store/);
});

test('a table offers remarks on a paper that is not open, goes on after a nugget in it is deleted, and changes in a row keep each other (reviews M38-01 to M38-03)', async () => {
  const work = await paper();
  await call('updateWork', [work, { title: 'A Synthetic Cache', year: 2024 }]);
  const versionId = (await call<{ works: { versions: { version: { id: string } }[] }[] }>('getSnapshot')).works[0]!.versions[0]!.version.id;
  await call('addAnnotation', [{ workId: work, anchor: { versionId, pieceId: 'page-2', page: 2, quote: 'It improved two', prefix: '', suffix: '', start: 0, end: 15 }, category: 'evidence', audience: { kind: 'private' }, body: 'Two of three traces' }]);
  const nugget = await call<string>('saveNugget', [{ workId: work, kind: 'claim', text: 'It is faster', quote: '', pieceId: 'page-2', checked: true }]);
  // The paper has no tab: the projection has no remark of it.
  expect((await call<{ annotations: unknown[] }>('getSnapshot')).annotations).toEqual([]);
  const id = await call<string>('saveTable', [{ title: 'Caches', projectId: null, workIds: [work], columns: [{ id: 'column-1', label: 'Evidence' }, { id: 'column-2', label: 'Results' }] }]);
  await area();
  await page.getByRole('radio', { name: /Compare papers/ }).click();
  await button(/Caches/).click();
  await button('Use “Two of three traces” for Evidence of A Synthetic Cache').click();
  await button('Use “It is faster” for Results of A Synthetic Cache').click();
  const cells = async () => (await snap()).tables[0]!.cells[work] ?? {};
  await expect.poll(async () => [(await cells())['column-1']?.text, (await cells())['column-2']?.nuggetIds.length]).toEqual(['Two of three traces', 1]);

  // The first answer is still under way when the next change is made.
  await page.getByLabel('Title of the table').fill('Another title');
  await page.getByLabel('Name of column Evidence').fill('Proof');
  await page.getByLabel('Name of column Results').fill('Found');
  await button('Add column').click();
  await expect.poll(async () => { const t = (await snap()).tables[0]!; return [t.title, ...t.columns.map((c) => c.label)]; }).toEqual(['Another title', 'Proof', 'Found', 'Column 3']);

  await call('removeNugget', [nugget]);
  await expect(page.getByText('It is faster')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Found of A Synthetic Cache' }).fill('In my words');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await cells())['column-2']).toEqual({ text: 'In my words', nuggetIds: [] });
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(id).toBeTruthy();
});
