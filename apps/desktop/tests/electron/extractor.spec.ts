// Review M2-06: the real extractor process, its crash and its time limit, in Electron. TC-SEC-03: a PDF that ends
// the extractor ends only the extractor; the core stays up and the next file is read by a new process.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launch, packagedExe, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

type Rb = { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string } }> };
const rbCall = (page: Page, method: string, args: unknown[]) =>
  page.evaluate(async ([m, a]) => (globalThis as unknown as { rb: Rb }).rb.call(m as string, a as unknown[]), [method, args] as const);
type Stats = { extractorStarts: number; coreExits: number[] };
const stats = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __rbStats: Stats }).__rbStats);

let dataDir: string;
let app: ElectronApplication;
let page: Page;
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

/** A PDF whose text takes the extractor some seconds to read. */
function longPdf(pages = 5000): Uint8Array {
  return syntheticPdf(Array.from({ length: pages }, (_, p) => Array.from({ length: 30 }, (_, l) => `Page ${p} line ${l} of a long synthetic document with words`)));
}

async function start(env: Record<string, string> = {}) {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir, env));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
}

async function importFile(name: string, bytes: Uint8Array) {
  const file = path.join(dataDir, name);
  fs.writeFileSync(file, bytes);
  await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect(page.getByRole('dialog', { name: 'Import PDFs' })).toBeHidden();
}

async function textOf(title: RegExp) {
  const r = await rbCall(page, 'getSnapshot', []);
  const works = (r.value as { works: { work: { title: string }; versions: { version: { id: string; text?: { state: string; reason?: string; code?: string; attempts?: number } } }[] }[] }).works;
  return works.find((w) => title.test(w.work.title))?.versions[0]?.version;
}

/** The pid of the extractor process, from main's process list. */
const extractorPid = () => app.evaluate(({ app: a }) => a.getAppMetrics().find((m) => m.type === 'Utility' && (m.serviceName === 'ResearchBase PDF reader' || m.name === 'ResearchBase PDF reader'))?.pid ?? null);

test('killing the extractor while it reads fails that file only; the core stays up and a new process reads the next file', async () => {
  test.setTimeout(180_000);
  await start();
  await importFile('Long document.pdf', longPdf());
  await expect.poll(extractorPid, { timeout: 30_000 }).not.toBeNull();
  // Reading is under way: the file is still pending.
  expect((await textOf(/Long document/))!.text?.state).toBe('pending');
  const before = await stats(app);
  process.kill((await extractorPid())!);
  await expect.poll(async () => (await textOf(/Long document/))?.text?.state, { timeout: 30_000 }).toBe('failed');
  const failed = (await textOf(/Long document/))!.text!;
  expect(failed.reason).toMatch(/stopped while reading/);
  expect(failed).toMatchObject({ code: 'failed', attempts: 1 });
  expect((await stats(app)).coreExits).toEqual([]);
  // The next file is read by a new extractor process.
  await importFile('Next paper.pdf', syntheticPdf([['Next paper', 'Body text after the crash.']]));
  await expect.poll(async () => (await textOf(/Next paper/))?.text?.state, { timeout: 60_000 }).toBe('ready');
  expect((await stats(app)).extractorStarts).toBeGreaterThan(before.extractorStarts);
  // Details offer to read the failed file again.
  expect((await rbCall(page, 'retryExtraction', [(await textOf(/Long document/))!.id])).ok).toBe(true);
  expect((await textOf(/Long document/))!.text?.state).toBe('pending');
});

test('the extraction time limit stops a long reading; the next file is read (unpacked build, shortened limit)', async () => {
  test.skip(packagedExe() !== null, 'The shortened limit is honoured only by an unpacked build.');
  test.setTimeout(180_000);
  await start({ RB_EXTRACT_LIMIT_MS: '1500' });
  await importFile('Long document.pdf', longPdf());
  await expect.poll(async () => (await textOf(/Long document/))?.text?.state, { timeout: 60_000 }).toBe('failed');
  expect((await textOf(/Long document/))!.text!.reason).toMatch(/took longer than 2 s/);
  expect((await stats(app)).coreExits).toEqual([]);
  await importFile('Next paper.pdf', syntheticPdf([['Next paper', 'Body text after the time limit.']]));
  await expect.poll(async () => (await textOf(/Next paper/))?.text?.state, { timeout: 60_000 }).toBe('ready');
});
