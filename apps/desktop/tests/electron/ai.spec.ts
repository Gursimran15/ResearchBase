/// <reference types="node" />
// AI-assisted reading in the application itself, with a stand-in for a model server on this computer (ADR 0025). No
// model is involved: the stand-in gives fixed answers, so this shows what is sent, shown and kept, not how good it is.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { keepsSecrets, launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { testPicture } from '../../../../packages/core/src/service/picture';

const PAPER = [
  ['A Synthetic Cache', 'Abstract', 'We ask whether a cache can learn from its past.', '1 Introduction', 'Memory is slow and caches hide it.'],
  ['2 Method', 'We assume a steady load on every machine.', 'The cache keeps what was used last.', '3 Conclusion', 'It improved two of three traces.'],
];
const KEY = 'synthetic-key-for-this-test';
interface Asked { path: string; key: string | undefined; messages: { role: string; content: string }[]; /** The picture sent with it, in base64. */ picture?: string; ended: boolean }

let dataDir: string;
let app: ElectronApplication;
let page: Page;
let server: http.Server;
let asked: Asked[];
/** Whether the stand-in has eyes: then it names the colours of the picture it is tested with. */
let sees: boolean;
type Sent = { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] };
const textOf = (c: Sent['content']) => (typeof c === 'string' ? c : c.map((p) => p.text ?? '').join(''));
const pictureOf = (c: Sent['content']) => (typeof c === 'string' ? undefined : c.find((p) => p.image_url)?.image_url?.url.replace('data:image/png;base64,', ''));
function coloursOf(data: string): { left: string; right: string } {
  for (let l = 0; l < 6; l++) for (let r = 0; r < 5; r++) {
    const turns = [l, r];
    const made = testPicture(() => turns.shift()!);
    if (made.data === data) return { left: made.left, right: made.right };
  }
  throw new Error('not the test picture');
}
/** What the stand-in answers; null lets the request wait. */
let items: (text: string) => unknown[] | null;

test.beforeEach(async () => {
  asked = [];
  sees = false;
  items = () => [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => { body += d.toString(); });
    req.on('end', () => {
      const given = body ? (JSON.parse(body) as { messages: Sent[] }).messages : [];
      const picture = given.map((m) => pictureOf(m.content)).find((x) => x);
      const a: Asked = { path: req.url ?? '', key: req.headers.authorization, messages: given.map((m) => ({ role: m.role, content: textOf(m.content) })), ...(picture ? { picture } : {}), ended: false };
      asked.push(a);
      res.on('close', () => { a.ended = true; });
      const text = a.messages.at(-1)?.content ?? '';
      const json = (x: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(x));
      if (a.path === '/v1/models') return json({ data: [{ id: 'small-model' }, { id: 'other-model' }] });
      const test = text.includes('left and the right half');
      if (test && !sees) return res.writeHead(400).end();
      const found = test ? [coloursOf(picture!)] : text.includes('{"items":[{"text":"ready"}]}') ? [{ text: 'ready' }] : items(text);
      if (found) json({ choices: [{ message: { content: JSON.stringify({ items: found }) }, finish_reason: 'stop' }] });
      return undefined;
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => {
  const r = await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]);
  if (!r.ok) throw new Error(`${mm as string}: ${r.error?.message}`);
  return r.value;
}, [m, a] as const) as Promise<T>;
interface Snap { works: { work: { id: string; title: string }; versions: { version: { text?: { state: string } } }[] }[]; projects: { id: string }[]; aiFragments: { kind: string; text: string; checked: boolean }[] }
const base = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
const area = (name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
const button = (name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const dialog = () => page.getByRole('dialog', { name: 'Before it is sent' });
/** The exact text of the request, message by message: folded away while it stays on this computer. */
const exact = async () => {
  await dialog().getByText(/^Exactly this, about/).click();
  return dialog().getByRole('region', { name: 'The text that is sent' }).locator('pre').allTextContents();
};
/** What reached the stand-in about a paper. */
const about = () => asked.filter((a) => a.messages.some((m) => m.content.includes('A Synthetic Cache')));

async function openSettings() {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox').last().fill('Settings');
  await page.keyboard.press('Enter');
  await button('AI and privacy').click();
}
async function setUp(key = '') {
  await openSettings();
  // The core decides and the window follows, so the box changes a moment after the click.
  await page.getByRole('checkbox', { name: 'AI features enabled' }).click();
  await expect(page.getByRole('checkbox', { name: 'AI features enabled' })).toBeChecked();
  const form = page.getByRole('form', { name: 'Model provider' });
  await form.getByLabel('Where the model runs').selectOption('local');
  await form.getByLabel('Address').fill(base());
  await form.getByLabel('Model', { exact: true }).fill('small-model');
  if (key) await form.getByLabel('Key', { exact: true }).fill(key);
  await form.getByRole('button', { name: 'Save and check' }).click();
  await expect(form.getByRole('status')).toHaveText(sees ? /^The model answers\. It recognises pictures/ : /^The model answers\. It did not recognise a picture/);
}
async function importAndOpen() {
  const file = path.join(dataDir, 'cache.pdf');
  fs.writeFileSync(file, syntheticPdf(PAPER, { title: 'A Synthetic Cache' }));
  await area('Library');
  await button('Import').first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await button('Import 1').click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works[0]?.versions[0]?.version.text?.state, { timeout: 30_000 }).toBe('ready');
  await openPaper();
}
async function openPaper() {
  await area('Library');
  await page.getByRole('row', { name: /A Synthetic Cache/ }).first().dblclick();
  await expect(page.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
}
const mode = (m: string) => page.getByRole('combobox', { name: 'Reading mode' }).selectOption(m);
const send = async () => { await dialog().getByRole('button', { name: 'Send to small-model' }).click(); await expect(dialog()).toHaveCount(0); };

test('what is sent is shown first and is exactly that; answers show their passage on the page and stay after a restart (REQ-AI-01, REQ-AI-02, REQ-AI-06)', async () => {
  await importAndOpen();
  await expect(page.getByTitle('AI is turned off in Settings.')).toBeVisible();
  await setUp(KEY);
  await picture('ai-settings');
  await openPaper();
  await mode('pass1');
  // One from the text that was sent, one from a section that was not, one from nowhere.
  items = () => [{ category: 'claim', quote: 'It improved two of three traces.' }, { category: 'assumption', quote: 'We assume a steady load on every machine.' }, { category: 'claim', quote: 'It improved every trace.' }];
  await button('Propose highlights').click();
  await expect(dialog()).toContainText('It stays on this computer');
  const shown = await exact();
  expect(shown).toHaveLength(2);
  await picture('ai-preview');
  expect(about()).toEqual([]);
  await send();
  await expect.poll(() => about().length).toBe(1);
  expect(about()[0]!.messages.map((m) => m.content)).toEqual(shown);
  expect(about()[0]!.key).toBe(`Bearer ${KEY}`);

  // The quotation is marked on its page and says where it stands; the others were not taken, and that is said beside the button.
  await expect(page.getByRole('region', { name: '3 · Highlights' }).getByText(/^2 proposed highlights were left out/)).toBeVisible();
  const real = button(/^Go to passage: /);
  await expect(real).toHaveText(/It improved two of three traces\..*§3 Conclusion, p\. 2/);
  await real.click();
  await expect(page.locator('[data-pdf-page="2"]')).toBeInViewport();
  await expect(page.locator('[data-pdf-page="2"] .pdf-mark.kind-ai.hl-claim').first()).toBeVisible();
  await picture('ai-highlights');

  await page.getByRole('tab', { name: 'Ask' }).click();
  items = () => [{ text: 'That the load is steady.', quote: 'We assume a steady load on every machine.', basis: 'paper' }];
  await page.getByRole('textbox', { name: 'Question about this paper' }).fill('What does it assume?');
  await button('Ask').click();
  await dialog().getByRole('checkbox', { name: /Send without showing it/ }).check();
  await send();
  await expect(page.getByText('That the load is steady.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Question about this paper' })).toHaveValue('');
  // From now on it is sent at once, on this computer.
  await page.getByRole('textbox', { name: 'Question about this paper' }).fill('And then?');
  await button('Ask').click();
  await expect.poll(() => about().length).toBe(3);

  await app.close();
  // Nothing on the disk holds the key as it was typed.
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  expect(files(dataDir).filter((f) => fs.readFileSync(f).includes(KEY))).toEqual([]);
  ({ app, page } = await launch(dataDir));
  await openPaper();
  await page.getByRole('tab', { name: 'Ask' }).click();
  await expect(page.getByText('That the load is steady.').first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Question about this paper' }).fill('Once more?');
  await button('Ask').click();
  if (!(await keepsSecrets(app))) {
    // Without the system's protection (Linux without a keyring) the key lasted until ResearchBase closed: nothing is sent
    // without it, and the person is told to enter it again (D-130).
    await expect(page.getByText(/The key for this model server is no longer on this computer/).first()).toBeVisible();
    expect(about()).toHaveLength(3);
    test.skip(true, 'this system keeps no keys between starts (no keyring): the refusal was checked, sending with the kept key needs one');
  }
  await expect.poll(() => about().length).toBe(4);
  expect(about()[3]!.key).toBe(`Bearer ${KEY}`);
});

test('in Pass 2 a section gives nothing away before it is marked as read, and an answer is compared with the text (READ-MODE-03, READ-PTWO-01 to 04)', async () => {
  await importAndOpen();
  await setUp();
  await openPaper();
  await mode('pass2');
  const outline = page.getByRole('navigation', { name: 'Paper outline' });
  await expect(outline.getByRole('button')).toHaveText([/^Title and beginning/, /^Abstract/, /^§1 Introduction/, /^§2 Method/, /^§3 Conclusion/]);
  await outline.getByRole('button', { name: /Method/ }).click();
  await expect(page.getByText('Mark this section as read first.')).toBeVisible();
  await expect(button('Ask me a question')).toHaveCount(0);
  await button(/^Mark §2 Method as read/).click();
  items = () => [{ text: 'What does the method take for granted?' }];
  await button('Ask me a question').click();
  // Only the section marked as read is sent.
  const text = (await exact()).join('\n');
  expect(text).toContain('We assume a steady load');
  expect(text).not.toContain('caches hide it');
  expect(text).not.toContain('two of three traces');
  await send();
  await expect(page.getByText('What does the method take for granted?')).toBeVisible();
  await page.getByRole('textbox', { name: 'Your answer' }).fill('A steady load.');
  items = () => [{ side: 'right', text: 'The load is named.', quote: 'We assume a steady load on every machine.' }, { side: 'missed', text: 'What is kept.', quote: 'The cache keeps what was used last.' }];
  await button('Check my answer against the text').click();
  await expect(dialog()).toContainText('A steady load.');
  await send();
  await expect(page.getByText('The load is named.')).toBeVisible();
  await expect(page.getByText('Your answer: A steady load.')).toBeVisible();
  await button('Save as my note').first().click();
  await expect(page.getByText('Saved in Notes, private.')).toBeVisible();
  const notes = () => call<{ annotations: { body: string; anchor: { quote: string; page: number } }[] }>('getSnapshot').then((s) => s.annotations.map((a) => [a.body, a.anchor.quote, a.anchor.page]));
  await expect.poll(notes).toEqual([[expect.stringMatching(/^Q: What does the method take for granted\?\nA: A steady load\.\nIn the paper: “We assume a steady load on every machine\.” \(§2 Method, p\. 2\)/), 'We assume a steady load on every machine.', 2]]);
  await picture('ai-pass2');
  // Set back to unread, everything about it is away again, in the window too.
  await button('Set back to unread').click();
  await expect(page.getByText('The load is named.')).toHaveCount(0);
  await expect.poll(async () => (await call<Snap>('getSnapshot')).aiFragments.length).toBe(0);
  // The reader's own note stays.
  expect(await notes()).toHaveLength(1);
});

test('in Pass 2 the paper stands beside a neighbour kept in Pass 1: both are quoted, the relation is the reader’s, and one not read is called so (READ-PTWO-06, TC-RD-07)', async () => {
  await importAndOpen();
  await setUp();
  const file = path.join(dataDir, 'old.pdf');
  fs.writeFileSync(file, syntheticPdf([['Old Caches', 'Abstract', 'Loads are rarely steady at night.', '1 Introduction', 'Nights are long.']], { title: 'Old Caches' }));
  await area('Library');
  await button('Import').first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await button('Import 1').click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.map((w) => w.versions[0]?.version.text?.state), { timeout: 30_000 }).toEqual(['ready', 'ready']);
  const ids = Object.fromEntries((await call<Snap>('getSnapshot')).works.map((w) => [w.work.title, w.work.id]));
  const [mine, old] = [ids['A Synthetic Cache']!, ids['Old Caches']!];
  await call('updatePass1', [mine, { neighbours: [old] }]);
  await openPaper();
  await mode('pass2');
  const beside = page.getByRole('group', { name: 'Neighbour: Old Caches' });
  await expect(beside).toContainText('You have not read it.');
  await expect(beside.getByRole('button', { name: 'Compare with “Old Caches”' })).toBeDisabled();
  await page.getByRole('navigation', { name: 'Paper outline' }).getByRole('button', { name: /Method/ }).click();
  await button(/^Mark §2 Method as read/).click();
  items = () => [
    { relation: 'contradicts', text: 'They differ about the load.', quote: 'We assume a steady load on every machine.', other: 'Loads are rarely steady at night.' },
    { relation: 'agrees', text: 'Not read yet.', quote: 'It improved two of three traces.', other: 'Nights are long.' },
  ];
  await beside.getByRole('button', { name: 'Compare with “Old Caches”' }).click();
  // Of this paper what was read; of the other what the reader may see of it.
  const text = (await exact()).join('\n');
  expect(text).toContain('We assume a steady load');
  expect(text).not.toContain('two of three traces');
  expect(text).toContain('[The other paper: “Old Caches”]');
  expect(text).toContain('Loads are rarely steady at night.');
  await send();
  await expect(beside).toContainText('1 comparison was left out: without a passage of each paper');
  await expect(beside).toContainText('The other paper, p. 1:');
  const keep = beside.getByRole('button', { name: 'Keep comparison' });
  await expect(keep).toBeDisabled();
  await beside.scrollIntoViewIfNeeded();
  await picture('neighbour-proposed');
  await beside.getByRole('button', { name: 'Unchecked' }).click();
  await keep.click();
  const kept = beside.getByRole('group', { name: 'Link to “Old Caches”' });
  await expect(kept).toContainText('(p. 1 of the other paper)');
  await kept.getByRole('combobox', { name: 'Relation to “Old Caches”' }).selectOption('extends');
  await expect(kept).toContainText('This paper extends Old Caches');
  // By hand, with a passage that is not in the other paper: kept, and said.
  await beside.getByText('Compare them yourself').click();
  await beside.getByRole('combobox', { name: 'How this paper is related to it' }).selectOption('agrees');
  await beside.getByRole('textbox', { name: 'Passage of this paper' }).fill('The cache keeps what was used last.');
  await beside.getByRole('textbox', { name: 'Passage of the other paper' }).fill('Nobody wrote this.');
  await beside.getByRole('button', { name: 'Add comparison' }).click();
  await expect(beside.getByText('(not found in a text of the other paper)')).toBeVisible();
  await expect(beside).toContainText('You have not read it.');
  await kept.first().scrollIntoViewIfNeeded();
  await picture('neighbour-kept');
  const links = (await call<{ edges: { from: string; to: string; kind: string; label?: string }[] }>('paperLinks', [[mine, old], 'no'])).edges;
  expect(links.map((e) => [e.from, e.to, e.kind, e.label]).sort()).toEqual([[mine, old, 'researcher', 'agrees'], [mine, old, 'researcher', 'extends']]);
  await app.close();
  ({ app, page } = await launch(dataDir));
  await openPaper();
  await expect(page.getByRole('group', { name: 'Link to “Old Caches”' })).toHaveCount(2);
});

test('finish one paper, then start a related one: what was collected is there, and goes to the model only as shown (READ-PRIN-02, TC-RD-03)', async () => {
  await importAndOpen();
  await setUp();
  const first = (await call<Snap>('getSnapshot')).works[0]!.work.id;
  // A nugget as Pass 3 will keep it; the window for that comes with v0.4.
  await call('saveNugget', [{ workId: first, kind: 'claim', text: 'A steady load is what makes it work', quote: 'We assume a steady load on every machine.', pieceId: 'piece-0001', checked: true }]);
  const file = path.join(dataDir, 'second.pdf');
  fs.writeFileSync(file, syntheticPdf([['Caches under changing load', 'Abstract', 'We ask what a cache does when the load changes.', 'References', '[1] A. Roe. A Synthetic Cache. 2024.']], { title: 'Caches under changing load' }));
  await area('Library');
  await button('Import').first().click();
  const menu = page.getByRole('menuitem', { name: 'Import PDFs…' });
  if (await menu.isVisible().catch(() => false)) await menu.click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await button('Import 1').click();
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.map((w) => w.versions[0]?.version.text?.state), { timeout: 30_000 }).toEqual(['ready', 'ready']);
  await area('Library');
  await page.getByRole('row', { name: /Caches under changing load/ }).first().dblclick();
  await mode('pass1');
  const list = page.getByRole('list', { name: 'Related papers you know' });
  await expect(list).toContainText('A Synthetic Cache');
  await list.getByText('What you wrote about it (1)').click();
  await expect(list).toContainText('Collected: A steady load is what makes it work');
  await picture('related');
  // Written while this paper is open: there without opening it again.
  await call('saveNugget', [{ workId: first, kind: 'idea', text: 'Try it with bursts', quote: '', pieceId: 'piece-0001', checked: true }]);
  await expect(list).toContainText('Try it with bursts');

  items = () => [{ c: 'context', text: 'It follows the earlier paper.' }];
  await button('Draft the five Cs').click();
  const also = dialog().getByRole('checkbox', { name: 'Also what you wrote about 1 related paper' });
  await expect(also).toBeChecked();
  expect((await exact()).join('\n')).toContain('A steady load is what makes it work');
  await picture('related-sent');
  await also.click();
  await expect(also).not.toBeChecked();
  const shown = await dialog().getByRole('region', { name: 'The text that is sent' }).locator('pre').allTextContents();
  expect(shown.join('\n')).not.toContain('A steady load is what makes it work');
  await send();
  await expect.poll(() => asked.filter((a) => a.messages.some((m) => m.content.includes('changing load'))).map((a) => a.messages.map((m) => m.content))).toEqual([shown]);
});

test('a running request can be stopped, a question not wanted is not sent, and the rules of paper and project hold (REQ-AI-03, REQ-AI-04, TC-AI-04)', async () => {
  await importAndOpen();
  await setUp();
  await openPaper();
  await page.getByRole('tab', { name: 'Ask' }).click();
  const question = page.getByRole('textbox', { name: 'Question about this paper' });
  await question.fill('What does it assume?');
  await button('Ask').click();
  await dialog().getByRole('button', { name: 'Do not send' }).click();
  await expect(question).toHaveValue('What does it assume?');
  expect(about()).toEqual([]);

  items = () => null;
  await button('Ask').click();
  await send();
  await expect.poll(() => about().length).toBe(1);
  await expect(page.getByText(/small-model is answering/)).toBeVisible();
  await button('Stop').click();
  await expect.poll(() => about()[0]!.ended).toBe(true);
  await expect(page.getByText(/small-model is answering/)).toHaveCount(0);
  await expect(question).toHaveValue('What does it assume?');

  // The paper's own rule, set in its details.
  const work = (await call<Snap>('getSnapshot')).works[0]!.work.id;
  await area('Library');
  await page.getByRole('row', { name: /A Synthetic Cache/ }).first().click();
  await page.getByRole('combobox', { name: 'AI for this paper' }).selectOption('disabled');
  await openPaper();
  await expect(page.getByTitle('AI is turned off for this paper, in its Details.')).toBeVisible();
  await expect(button('AI off for this paper')).toBeVisible();
  await page.getByRole('tab', { name: 'Ask' }).click();
  await expect(page.getByText(/AI is turned off for this paper, in its Details/).first()).toBeVisible();
  await call('setPaperAiRule', [work, null]);
  await expect(question).toBeVisible();

  // With the setting for models on this computer, a cloud service is refused before anything is sent.
  await call('setAiProvider', [{ kind: 'cloud', endpoint: 'https://api.example.com/v1', model: 'far-model', room: 8000 }]);
  await question.fill('What does it assume?');
  await button('Ask').click();
  await expect(page.getByText(/Sending to a cloud service is not allowed by your own setting\. Nothing was sent\./)).toBeVisible();
  await expect(dialog()).toHaveCount(0);
  expect(about()).toHaveLength(1);
});

/** How many dark points an image has. */
const dark = (el: Element): number => {
  const i = el as HTMLImageElement;
  const c = document.createElement('canvas');
  [c.width, c.height] = [i.naturalWidth, i.naturalHeight];
  const g = c.getContext('2d')!;
  g.drawImage(i, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let k = 0; k < d.length; k += 4) if (d[k]! < 100) n++;
  return n;
};

test('a marked part of a page goes to the model as the picture that was shown, and a question can follow on an answer (REQ-RDR-07, REQ-AI-07, B-56)', async () => {
  sees = true;
  items = (text) => (text.includes('attached picture') ? [{ text: 'Two lines of words.', basis: 'picture' }] : text.includes('Earlier in this conversation') ? [{ text: 'Then it is not said.', basis: 'interpretation' }] : [{ text: 'A steady load.', quote: 'We assume a steady load on every machine.', basis: 'paper' }]);
  await setUp();
  await importAndOpen();

  await page.getByRole('button', { name: /^Region tool/ }).click();
  const overlay = page.getByRole('button', { name: /^Select a region of page 1/ });
  await overlay.waitFor();
  const box = (await overlay.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.05, box.y + box.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.up();
  const note = page.getByRole('dialog', { name: 'Note on a region' });
  await note.getByRole('button', { name: 'Explain this' }).click();
  const image = dialog().getByRole('img', { name: /as it is sent/ });
  await expect(image).toBeVisible();
  // Something is drawn on it: not one colour from edge to edge.
  const shown = (await image.getAttribute('src'))!.replace('data:image/png;base64,', '');
  const colours = await image.evaluate((el) => {
    const i = el as HTMLImageElement;
    const c = document.createElement('canvas');
    [c.width, c.height] = [i.naturalWidth, i.naturalHeight];
    const g = c.getContext('2d')!;
    g.drawImage(i, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let k = 0; k < d.length; k += 4) if (d[k]! < 100) dark++;
    return { dark, ratio: c.width / c.height };
  });
  expect(colours.dark).toBeGreaterThan(500);
  expect(colours.ratio).toBeCloseTo((box.width * 0.7) / (box.height * 0.25), 1);
  await picture('region-sent');
  expect(about()).toEqual([]);
  await button('Send to small-model').click();
  await expect(note.getByText('Two lines of words.')).toBeVisible();
  await expect(note.getByText(/Read off the picture/)).toBeVisible();
  expect(about()).toHaveLength(1);
  expect(about()[0]!.picture).toBe(shown);
  await picture('region-answer');
  await note.getByRole('button', { name: 'Cancel' }).click();

  // Back to the marked part, outlined where it was drawn (review M35-03).
  await page.getByRole('tab', { name: /^Ask/ }).click();
  await page.getByRole('button', { name: 'Show this part' }).click();
  const outline = page.getByRole('img', { name: 'The marked part' });
  await expect(outline).toBeInViewport();
  const [where, sheet] = [(await outline.boundingBox())!, (await page.locator('.pdf-page').first().boundingBox())!];
  expect((where.x - sheet.x) / sheet.width).toBeCloseTo(0.05, 1);
  expect(where.width / sheet.width).toBeCloseTo(0.7, 1);
  expect(where.height / sheet.height).toBeCloseTo(0.25, 1);
  await picture('region-shown');

  // It is that part which is drawn: where the page is empty, nothing dark is on the picture (review M35-08).
  await page.getByRole('button', { name: /^Region tool/ }).click();
  await overlay.waitFor();
  const low = (await overlay.boundingBox())!;
  const view = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  const bottom = Math.min(low.y + low.height, view.height) - 10;
  await page.mouse.move(low.x + low.width * 0.6, bottom - 120);
  await page.mouse.down();
  await page.mouse.move(low.x + low.width * 0.95, bottom, { steps: 5 });
  await page.mouse.up();
  await note.getByRole('button', { name: 'Explain this' }).click();
  await expect(image).toBeVisible();
  expect(await image.evaluate(dark)).toBe(0);
  await button('Do not send').click();
  await note.getByRole('button', { name: 'Cancel' }).click();

  await page.getByLabel('Question about this paper').fill('What does it assume?');
  await button('Ask').click();
  await button('Send to small-model').click();
  const talk = page.getByRole('region', { name: 'Conversation: What does it assume?' });
  await expect(talk.getByText('A steady load.')).toBeVisible();
  await talk.getByLabel('Follow-up question').fill('And if the load is not steady?');
  await talk.getByRole('button', { name: 'Ask further' }).click();
  expect((await exact())[1]).toContain('[Earlier in this conversation]\nQuestion: What does it assume?\nAnswer: A steady load.');
  await button('Send to small-model').click();
  await expect(talk.getByText('Then it is not said.')).toBeVisible();
  await picture('conversation');
});

test('what is being typed is there after the program was closed with the cursor still in the box (review M36-10)', async () => {
  await importAndOpen();
  await mode('pass3');
  const rebuild = () => page.getByRole('textbox', { name: /Rebuild it yourself/ });
  type Read = { works: { reader: { pass3: { rebuild: string } } | null }[]; wikiPages: { title: string; body: string }[] };
  const kept = async () => (await call<Read>('getSnapshot')).works[0]!.reader?.pass3.rebuild;
  // After a pause it is kept, with nothing left or pressed.
  await rebuild().fill('A cache learns');
  await expect.poll(kept).toBe('A cache learns');
  for (const [words, close] of [['A cache learns from the past', () => app.close()], ['A cache learns from the past. And so on.', async () => { const ended = app.waitForEvent('close'); await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.close(); }); await ended; }]] as const) {
    await rebuild().fill(words);
    await close();
    ({ app, page } = await launch(dataDir));
    await expect.poll(kept).toBe(words);
    await openPaper();
    await expect(rebuild()).toHaveValue(words);
  }
  const workspaceId = (await call<{ workspaces: { id: string }[] }>('getSnapshot')).workspaces[0]!.id;
  await call('saveWikiPage', [{ title: 'Loads', body: 'Before', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId }]);
  await area('Wiki');
  await page.getByText('Loads', { exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Markdown source' }).fill('After');
  await app.close();
  ({ app, page } = await launch(dataDir));
  await expect.poll(async () => (await call<Read>('getSnapshot')).wikiPages.map((p) => p.body)).toEqual(['After']);
});

test('Pass 3: from the rebuild to a handout, with a model and with what is kept after a restart (READ-PTHR-01 to 09, TC-RD-13 to 15)', async () => {
  items = (text) =>
    text.includes('Give one hint') ? [{ text: 'What must hold for the load?' }]
    : text.includes("[The reader's rebuild]") ? [{ side: 'left-out', text: 'That the load is steady', quote: 'We assume a steady load on every machine.', basis: 'paper' }, { side: 'added', text: 'A second store', quote: 'It also has a second store' }]
    : text.includes('[What they may be linked to]') ? [{ n: 1, to: 1, relation: 'changes', text: 'It leaves out bursts', quote: 'bursty loads' }]
    : text.includes('[Gaps and contradictions]') ? [{ text: 'Does it hold under bursts?', why: 'Real loads are bursty', n: 1, gap: 1 }]
    : text.includes('[Open problems the reader kept]') ? [{ n: 1, text: 'It works while the load is steady.' }]
    : [{ kind: 'claim', text: 'It needs a steady load', quote: 'We assume a steady load on every machine.' }];
  await setUp();
  await call('createProject', [{ workspaceId: (await call<{ workspaces: { id: string }[] }>('getSnapshot')).workspaces[0]!.id, name: 'Thesis', description: 'Caches for bursty loads', visibility: 'private' }]);
  await importAndOpen();
  await page.getByRole('combobox', { name: 'Reading mode' }).selectOption('pass3');
  const go = async (name: string | RegExp) => { await button(name).click(); await button('Send to small-model').click(); await expect(dialog()).toHaveCount(0); };
  const section = (name: RegExp) => page.getByRole('region', { name });

  const rebuild = page.getByRole('textbox', { name: /Rebuild it yourself/ });
  await rebuild.fill('A cache learns from the past. It also has a second store.');
  await go(/one hint/);
  await expect(page.getByText('What must hold for the load?')).toBeVisible();
  await expect(page.getByText('1 hint used')).toBeVisible();
  await expect(button('Compare with the paper')).toHaveCount(0);
  await button('I have finished my rebuild').click();
  await go('Compare with the paper');
  await expect(section(/Compare/).getByText('That the load is steady')).toBeVisible();
  await expect(section(/Compare/).getByText('In your rebuild: “It also has a second store”')).toBeVisible();
  await picture('pass3-compare');

  await go('Propose nuggets');
  await section(/Nuggets/).getByRole('button', { name: 'Keep' }).click();
  await expect(section(/Nuggets/).getByText('in a model’s words')).toBeVisible();
  await go('Suggest links');
  const accept = section(/Links/).getByRole('button', { name: 'Accept link' });
  await expect(accept).toBeDisabled();
  await picture('pass3-link');
  await section(/Links/).getByRole('button', { name: 'Unchecked' }).click();
  await accept.click();
  await expect(section(/Links/).getByRole('button', { name: 'Remove the link to “Thesis”' })).toBeVisible();
  // No text of the paper goes with these, only what was kept.
  expect(about().at(-1)!.messages.at(-1)!.content).not.toContain('It improved two of three traces.');
  await go('Find open problems');
  await section(/Open problems/).getByRole('button', { name: 'Save as open problem' }).click();
  await expect(section(/Open problems/).getByText('Why it matters: Real loads are bursty')).toBeVisible();

  // By hand, from a passage in the paper.
  await page.keyboard.press('ControlOrMeta+f');
  const find = page.getByLabel('Find in paper', { exact: true });
  await find.fill('keeps what was used last');
  await find.press('Enter');
  await expect(page.locator('[data-find-index="0"]').first()).toBeInViewport();
  await find.press('ControlOrMeta+Enter');
  await button('Keep as a nugget').click();
  await page.getByRole('textbox', { name: 'What to keep of the selection' }).fill('Last used stays');
  await page.keyboard.press('Enter');
  await expect(section(/Nuggets/).getByText('Last used stays')).toBeVisible();

  await go('Help with the wording');
  await button('Use it').click();
  await button('Put the handout together…').click();
  const handout = page.getByRole('dialog', { name: 'Handout' });
  const text = await handout.getByRole('textbox', { name: 'Text' }).inputValue();
  expect(text).toContain('It works while the load is steady.');
  expect(text.match(/\*\*Question to discuss:\*\*/g)).toHaveLength(1);
  expect(text.match(/\|p\. 2\]\]/g)!.length).toBeGreaterThanOrEqual(2);
  await handout.getByRole('button', { name: 'Preview' }).click();
  await picture('pass3-handout');
  await handout.getByRole('button', { name: 'Save in my wiki' }).click();
  await expect(page.getByText('Does it hold under bursts?').first()).toBeVisible();

  await app.close();
  ({ app, page } = await launch(dataDir));
  interface Kept { nuggets: { text: string; at?: { page: number } }[]; nuggetLinks: { relation: string }[]; problems: { title: string }[]; wikiPages: { title: string; tags: string[] }[] }
  const kept = () => call<Kept>('getSnapshot');
  await expect.poll(async () => (await kept()).nuggets.map((n) => [n.text, n.at?.page]).sort()).toEqual([['It needs a steady load', 2], ['Last used stays', 2]]);
  const s = await kept();
  expect([s.nuggetLinks.map((l) => l.relation), s.problems.map((p) => p.title), s.wikiPages.map((p) => [p.title, p.tags])]).toEqual([['changes'], ['Does it hold under bursts?'], [['Handout: A Synthetic Cache', ['handout']]]]);
});

test('a link that a model proposes is pending in the graph, and goes with AI; the paper it names in Trash takes nothing else along (review M39-01, M39-12)', async () => {
  items = (text) => {
    const to = /^(\d+)[.:)]? .*Older Caches/m.exec(text.split('[What they may be linked to]')[1] ?? '')?.[1];
    return text.includes('[What they may be linked to]') ? [{ n: 1, to: Number(to), relation: 'extends', text: 'It learns as well', quote: 'Old caches forget.' }] : [];
  };
  await setUp();
  const ws = (await call<{ workspaces: { id: string }[] }>('getSnapshot')).workspaces[0]!.id;
  const project = await call<string>('createProject', [{ workspaceId: ws, name: 'Thesis', description: '', visibility: 'private' }]);
  await importAndOpen();
  const work = (await call<Snap>('getSnapshot')).works[0]!.work.id;
  const add = (title: string, pages: string[][]) => page.evaluate(async ([name, bytes, projectId]) => {
    const r = await (globalThis as unknown as Rb).rb.call('importPdf', [new Uint8Array(bytes as number[]), name, { projectId, collectionId: null }]);
    return (r.value as { workId: string }).workId;
  }, [`${title}.pdf`, [...syntheticPdf(pages, { title })], project] as const);
  const old = await add('Older Caches', [['Older Caches', 'Abstract', 'Old caches forget.']]);
  await call('updateWork', [old, { title: 'Older Caches', year: 2001, authors: [{ given: 'Ada', family: 'Ruiz' }] }]);
  const citing = await add('Later Caches', [['Later Caches', 'It was measured.', 'References', '[1] A. Ruiz. Older Caches. 2001. doi:10.1234/old']]);
  await call('updateWork', [citing, { title: 'Later Caches' }]);
  await call('updateWork', [old, { doi: '10.1234/old' }]);
  await call('addToProject', [[work], project, null]);
  // Both papers have something of the reader's: only then are they offered for a link.
  await call('saveNugget', [{ workId: old, kind: 'claim', text: 'Old caches forget', quote: 'Old caches forget.', pieceId: 'page-1', checked: true }]);
  await call('saveNugget', [{ workId: work, kind: 'claim', text: 'It needs a steady load', quote: 'We assume a steady load on every machine.', pieceId: 'page-2', checked: true }]);

  await page.getByRole('combobox', { name: 'Reading mode' }).selectOption('pass3');
  await button('Suggest links').click();
  await button('Send to small-model').click();
  await expect(dialog()).toHaveCount(0);
  await expect(page.getByRole('region', { name: /Links/ }).getByRole('button', { name: 'Accept link' })).toBeVisible();

  await area('Projects');
  await page.getByRole('main').getByText('Thesis', { exact: true }).click();
  await page.getByRole('tab', { name: /^Graph/ }).click();
  const edges = (kind: string) => page.locator(`[data-edge-kind="${kind}"]`);
  await expect(edges('ai-suggested')).toHaveCount(1);
  await expect(edges('cites')).toHaveCount(1);
  await picture('graph-proposal');
  // The rule of one of the two papers changes while the graph is open (review M39-06).
  await call('setPaperAiRule', [work, 'disabled']);
  await expect(edges('ai-suggested')).toHaveCount(0);
  await expect(edges('cites')).toHaveCount(1);
  await call('setPaperAiRule', [work, null]);
  await expect(edges('ai-suggested')).toHaveCount(1);
  await call('trashWorks', [[old]]);
  await expect(edges('ai-suggested')).toHaveCount(0);
  await expect(page.locator(`[data-node-id="${citing}"]`)).toHaveCount(1);
  await expect(page.getByText(/^The links could not be read/)).toHaveCount(0);
  await call('restoreFromTrash', [old]);
  await expect(edges('ai-suggested')).toHaveCount(1);
  await expect(edges('cites')).toHaveCount(1);
});

test('the assistant asks about the open paper by the reader’s path, and asks a question with no paper with nothing of any paper in it (REQ-AI-13, TC-AI-09)', async () => {
  await setUp();
  await importAndOpen();
  items = (text) => (text.includes('What is a cache for?') ? [{ text: 'It keeps what was used lately near.' }] : [{ text: 'A steady load.', quote: 'We assume a steady load on every machine.', basis: 'paper' }]);
  await page.keyboard.press('ControlOrMeta+Shift+A');
  const panel = page.getByRole('complementary', { name: 'Assistant' });
  await expect(panel.getByText('About: A Synthetic Cache')).toBeVisible();
  await panel.getByLabel('Your question about this paper').fill('What does it assume?');
  await panel.getByRole('button', { name: /^Ask \(Ctrl\+Enter\)/ }).click();
  await send();
  await expect(panel.getByText('A steady load.')).toBeVisible();
  expect(about().length).toBeGreaterThan(0);

  // Without the paper: only the words typed reach the model.
  const before = asked.length;
  await panel.getByRole('button', { name: 'Ask without “A Synthetic Cache”' }).click();
  await panel.getByLabel('Your question (no paper goes with it)').fill('What is a cache for?');
  await page.keyboard.press('ControlOrMeta+Enter');
  await send();
  await expect(panel.getByText(/It keeps what was used lately near\./)).toBeVisible();
  const free = asked.slice(before);
  expect(free).toHaveLength(1);
  expect(free[0]!.messages.at(-1)!.content).toBe('What is a cache for?');
  expect(JSON.stringify(free[0]!.messages)).not.toMatch(/Synthetic Cache|steady load|two of three traces/);
  // It is shown and not kept: no answer was added to the paper for it.
  const kept = (await call<Snap>('getSnapshot')).aiFragments.filter((f) => f.text.includes('lately near'));
  expect(kept).toEqual([]);
});
