import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { launch, removeDir, tempDataAtHome } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { readingPieces } from '../../../../packages/domain/src/ai/pieces';
import type { PageTextMap } from '../../../../packages/domain/src/pdftext';

// ADR 0051 and ADR 0057, end to end on this computer: the built extension script, run with Node as an AI application
// would run it (Claude Desktop from the extension; ChatGPT desktop and Codex from the copy ResearchBase writes), reads the
// library through the running application, only while sharing is on and only what the rules and the grants allow.
// Synthetic papers; no AI application, no network.
let dataDir: string;
let app: ElectronApplication;
let page: Page;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist-electron', 'researchbase-mcp.cjs');

/** The extension's script, spoken to as an AI application would: one JSON-RPC message per line. */
function extension(file = script, env: Record<string, string> = { RESEARCHBASE_FOLDER: dataDir }): { ask: (m: object) => Promise<Record<string, unknown>>; stop: () => void; stdout: string[] } {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [file], { env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1' } });
  const lines: string[] = [];
  const waiting: ((l: string) => void)[] = [];
  let kept = '';
  child.stdout.on('data', (d: Buffer) => {
    kept += d.toString('utf8');
    let at: number;
    while ((at = kept.indexOf('\n')) >= 0) { const l = kept.slice(0, at); kept = kept.slice(at + 1); lines.push(l); waiting.shift()?.(l); }
  });
  return {
    stdout: lines,
    ask: (m) => new Promise((ok) => { waiting.push((l) => ok(JSON.parse(l) as Record<string, unknown>)); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); }),
    stop: () => child.kill(),
  };
}
const text = (r: Record<string, unknown>) => ((r.result as { content: { text: string }[] }).content[0]!.text);

test.beforeAll(async () => {
  dataDir = tempDataAtHome();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const from = path.join(dataDir, 'in');
  fs.mkdirSync(from);
  const files = [['Moss on Walls', 'Moss grows on the north side.'], ['CANARY kept here', 'Words that stay on this computer.']].map(([title, words]) => {
    const f = path.join(from, `${title}.pdf`);
    fs.writeFileSync(f, syntheticPdf([[title!, words!]], { title }));
    return f;
  });
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles(files);
  await page.getByRole('button', { name: 'Import 2' }).click();
  await expect.poll(async () => (await call<{ works: unknown[] }>('getSnapshot')).works.length).toBe(2);
});
test.afterAll(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterAll] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

/** The entries of a stored (uncompressed) zip, each checked against its CRC-32. */
function storedZip(bytes: Buffer): { name: string; data: Buffer }[] {
  const out: { name: string; data: Buffer }[] = [];
  let at = 0;
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    const method = bytes.readUInt16LE(at + 8);
    const crc = bytes.readUInt32LE(at + 14);
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const extra = bytes.readUInt16LE(at + 28);
    const name = bytes.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const data = bytes.subarray(at + 30 + nameLength + extra, at + 30 + nameLength + extra + size);
    expect(method, name).toBe(0);
    expect(zlib.crc32(data) >>> 0, name).toBe(crc);
    out.push({ name, data: Buffer.from(data) });
    at += 30 + nameLength + extra + size;
  }
  expect(bytes.readUInt32LE(at), 'the central directory follows the entries').toBe(0x02014b50);
  return out;
}

test('the extension reads what the rules allow while serving is on, and nothing once it is off (ADR 0051)', async () => {
  expect(fs.existsSync(script)).toBe(true);
  const snap = await call<{ works: { work: { id: string; title: string } }[] }>('getSnapshot');
  const moss = snap.works.find((w) => w.work.title === 'Moss on Walls')!.work.id;
  const kept = snap.works.find((w) => w.work.title.startsWith('CANARY'))!.work.id;
  await call('updateWork', [moss, { status: 'published' }]);
  await call('updateSettings', [{ aiEnabled: true, aiMode: 'cloud-allowed' }]);
  // Off at first: no connection file, and the script says what to do.
  expect(fs.existsSync(path.join(dataDir, 'mcp-connection.json'))).toBe(false);
  const ext = extension();
  try {
    expect(await ext.ask({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })).toMatchObject({ result: { protocolVersion: '2025-06-18', serverInfo: { name: 'researchbase' } } });
    expect(text(await ext.ask({ id: 2, method: 'tools/call', params: { name: 'search_papers', arguments: { query: 'moss' } } }))).toMatch(/not serving the library/);
    // Turned on in Settings, as a person does.
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox').last().fill('Settings');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'AI applications' }).click();
    const box = page.getByRole('checkbox', { name: 'Share with AI applications on this computer' });
    // The core decides and the window follows, so the box changes a moment after the click.
    await box.click();
    await expect(box).toBeChecked();
    await expect(page.getByText('Sharing is on.', { exact: true })).toBeVisible();
    // The extension saved as a person does, and read back: a stored zip with the manifest and the script (review R4-M7-03).
    const saved = path.join(dataDir, 'saved-extension.mcpb');
    await app.evaluate((_e, to) => { const g = globalThis as unknown as { __rbExternalHooks: object }; g.__rbExternalHooks = { ...g.__rbExternalHooks, savePath: () => to }; }, saved);
    await page.getByRole('button', { name: 'Save the extension…' }).click();
    await expect(page.getByText('The extension was saved.')).toBeVisible();
    await expect.poll(() => fs.existsSync(saved) && fs.statSync(saved).size > 0).toBe(true);
    const entries = storedZip(fs.readFileSync(saved));
    expect(entries.map((e) => e.name).sort()).toEqual(['manifest.json', 'server/researchbase-mcp.cjs']);
    const manifest = JSON.parse(entries.find((e) => e.name === 'manifest.json')!.data.toString('utf8')) as { manifest_version: string; name: string; server: { type: string; entry_point: string } };
    expect(manifest).toMatchObject({ manifest_version: '0.3', name: 'researchbase', server: { type: 'node', entry_point: 'server/researchbase-mcp.cjs' } });
    expect(entries.find((e) => e.name === 'server/researchbase-mcp.cjs')!.data.equals(fs.readFileSync(script))).toBe(true);
    // The status bar says so in every area, with a way to stop.
    await expect(page.getByRole('group', { name: 'Serving the library' })).toBeVisible();
    await expect(page.getByTestId('ai-applications')).toContainText('1 of your 2 papers');
    const list = await ext.ask({ id: 3, method: 'tools/list' });
    expect((list.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(['search_papers', 'get_paper', 'read_passage', 'list_projects', 'get_notes']);
    const found = text(await ext.ask({ id: 4, method: 'tools/call', params: { name: 'search_papers', arguments: { query: 'moss' } } }));
    expect(found).toContain(moss);
    // The text is read in the background after the import: waited for, not assumed, as in the test below (the Intel Mac
    // asked before it was read, release run 53033319572).
    const mossVersion = (await call<{ works: { work: { id: string }; versions: { version: { id: string } }[] }[] }>('getSnapshot')).works.find((w) => w.work.id === moss)!.versions[0]!.version.id;
    await expect.poll(async () => (await call<unknown>('readTextMap', [mossVersion])) !== null, { timeout: 30_000 }).toBe(true);
    expect(text(await ext.ask({ id: 5, method: 'tools/call', params: { name: 'read_passage', arguments: { id: moss, page: 1 } } }))).toContain('Moss grows on the north side.');
    // A paper nobody said is public is not there, by id or by words.
    expect(text(await ext.ask({ id: 6, method: 'tools/call', params: { name: 'get_paper', arguments: { id: kept } } }))).toMatch(/^No paper with this id can be read/);
    expect(text(await ext.ask({ id: 7, method: 'tools/call', params: { name: 'search_papers', arguments: { query: 'canary' } } }))).not.toContain('CANARY');
    // What was read is listed in Settings, with the paper's title shown here only.
    await page.getByRole('button', { name: 'What was read' }).click();
    await expect(page.getByRole('table', { name: 'What was read' })).toContainText('Moss on Walls');
    // Off: the file is gone, the connection ends, and the script says so again.
    await box.click();
    await expect(box).not.toBeChecked();
    await expect(page.getByText(/Every connection was ended/)).toBeVisible();
    await expect(page.getByRole('group', { name: 'Serving the library' })).toHaveCount(0);
    expect(fs.existsSync(path.join(dataDir, 'mcp-connection.json'))).toBe(false);
    expect(text(await ext.ask({ id: 8, method: 'tools/call', params: { name: 'get_paper', arguments: { id: moss } } }))).toMatch(/not serving the library/);
    // On again, then stopped from the status bar.
    await box.click();
    await expect(page.getByRole('group', { name: 'Serving the library' })).toBeVisible();
    // Keyboard focus on Stop draws its ring inside the button, which the bar does not cut (R6-5b-02).
    const stop = page.getByRole('group', { name: 'Serving the library' }).getByRole('button', { name: 'Stop' });
    await stop.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const ring = await stop.evaluate((el) => ({ visible: el.matches(':focus-visible'), offset: parseFloat(getComputedStyle(el).outlineOffset), width: parseFloat(getComputedStyle(el).outlineWidth) }));
    expect(ring.visible && ring.width > 0 && -ring.offset >= ring.width, JSON.stringify(ring)).toBe(true);
    await expect(stop).toBeInViewport({ ratio: 1 });
    expect(await stop.evaluate((el) => el.scrollWidth - el.clientWidth), 'Stop reads whole').toBeLessThanOrEqual(0);
    if (process.env.RB_SHOT_DIR) await page.locator('.statusbar').screenshot({ path: `${process.env.RB_SHOT_DIR}/statusbar-focus-stop.png`, timeout: 5_000 }).catch((e: Error) => console.log(`[picture skipped] ${e.message.split('\n')[0]}`));
    await stop.click();
    await expect(page.getByRole('group', { name: 'Serving the library' })).toHaveCount(0);
    expect(fs.existsSync(path.join(dataDir, 'mcp-connection.json'))).toBe(false);
    // Only protocol messages went to standard output.
    for (const l of ext.stdout) expect(JSON.parse(l)).toMatchObject({ jsonrpc: '2.0' });
  } finally {
    ext.stop();
  }
});

test('on a library with default rules, what a person shares from its menus is read through all five tools, as ChatGPT desktop would run the script (ADR 0057, D-137)', async () => {
  // Its own application and library, so that it holds whatever ran before it (review R5-3-09): three papers as an
  // import leaves them, none confirmed public; "ask each time"; a new project with its default rule.
  const dir = tempDataAtHome();
  const own = await launch(dir);
  const page = own.page;
  const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
  let ext: ReturnType<typeof extension> | null = null;
  try {
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    const from = path.join(dir, 'in');
    fs.mkdirSync(from);
    const files = [['Moss on Walls', 'Moss grows on the north side.'], ['Lichen on Roofs', 'Lichen covers the slates.'], ['CANARY kept here', 'Words that stay on this computer.']].map(([title, words]) => {
      const f = path.join(from, `${title}.pdf`);
      fs.writeFileSync(f, syntheticPdf([[title!, words!]], { title }));
      return f;
    });
    await page.getByRole('button', { name: /^import/i }).first().click();
    await page.getByTestId('import-input').setInputFiles(files);
    await page.getByRole('button', { name: 'Import 3' }).click();
    await expect.poll(async () => (await call<{ works: unknown[] }>('getSnapshot')).works.length).toBe(3);
    const snap = await call<{ works: { work: { id: string; title: string; status: string }; versions: { version: { id: string } }[] }[]; workspaces: { id: string }[] }>('getSnapshot');
    const of = (title: string) => snap.works.find((w) => w.work.title.startsWith(title))!;
    const moss = of('Moss on Walls');
    const lichen = of('Lichen on Roofs').work.id;
    const kept = of('CANARY').work.id;
    expect(snap.works.map((w) => w.work.status)).toEqual(['unknown', 'unknown', 'unknown']);
    // AI stays as a new library has it, off: the dialog's own box turns it on (review R5-3b-02).
    expect((await call<{ settings: { aiEnabled: boolean } }>('getSnapshot')).settings).toMatchObject({ aiEnabled: false });
    const project = await call<string>('createProject', [{ workspaceId: snap.workspaces[0]!.id, name: 'Mosses', description: '', visibility: 'private' }]);
    await call('addToProject', [[moss.work.id, lichen, kept], project, null]);
    const versionId = moss.versions[0]!.version.id;
    // The text is read in the background after the import: waited for, not assumed.
    await expect.poll(async () => (await call<PageTextMap | null>('readTextMap', [versionId])) !== null, { timeout: 30_000 }).toBe(true);
    const map = await call<PageTextMap>('readTextMap', [versionId]);
    const piece = readingPieces(map, versionId)[0]!;
    await call('addAnnotation', [{ workId: moss.work.id, anchor: { versionId, pieceId: piece.id, quote: 'Moss grows', prefix: '', suffix: '', start: 0, end: 10, page: 1 }, category: 'question', body: 'Which side exactly?', audience: { kind: 'private' } }]);
    await call('setServing', [true]);

    // Settings › AI applications: the script for ChatGPT desktop, written where the screen says.
    const settings = async () => {
      await page.keyboard.press('ControlOrMeta+k');
      await page.getByRole('combobox').last().fill('Settings');
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'AI applications' }).click();
    };
    await settings();
    await expect(page.getByText(/Not tried with a real ChatGPT desktop or Codex/)).toBeVisible();
    await page.getByRole('button', { name: 'Prepare the script' }).click();
    const fields = page.getByRole('table', { name: 'Settings for ChatGPT desktop' });
    await expect(fields).toContainText('STDIO');
    const scriptAt = (await fields.getByRole('row', { name: /Arguments/ }).locator('code').textContent())!;
    const folder = (await fields.getByRole('row', { name: /Environment variable/ }).locator('code').textContent())!.replace(/^RESEARCHBASE_FOLDER=/, '');
    expect(path.resolve(folder)).toBe(path.resolve(dir));
    expect(fs.readFileSync(scriptAt).equals(fs.readFileSync(script))).toBe(true);
    // With AI off, the wizard points at that first.
    await page.getByRole('button', { name: /Why can’t Claude or ChatGPT see my papers/ }).click();
    await expect(page.getByLabel('Why can’t Claude or ChatGPT see my papers?').locator('[aria-current="step"]')).toContainText('AI is turned off in ResearchBase.');

    ext = extension(scriptAt, { RESEARCHBASE_FOLDER: folder });
    await ext.ask({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    // Nothing shared, AI off: the answer says why, naming no paper.
    const before = text(await ext.ask({ id: 2, method: 'tools/call', params: { name: 'search_papers', arguments: { query: 'moss' } } }));
    expect(before).toMatch(/AI is turned off in ResearchBase, so nothing is served/);
    expect(before).not.toContain(moss.work.id);

    // Two papers chosen together in the library and shared from the right-click menu, with their notes and marked
    // passages, their unknown status confirmed in the dialog by its tick, as the owner would (review R5-3-09).
    await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    const row = (id: string) => page.locator(`tr[data-id="${id}"]`);
    await row(moss.work.id).click();
    await row(lichen).click({ modifiers: ['ControlOrMeta'] });
    await row(lichen).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Share with AI applications…' }).click();
    // Each paper of unknown status is confirmed by its own tick (the owner's decision D-146); none is confirmed with others.
    const dialog = page.getByRole('dialog', { name: 'Share with AI applications' });
    await expect(dialog.getByRole('checkbox', { name: /, whose status is not known$/ })).toHaveCount(2);
    await expect(dialog.getByRole('checkbox', { name: /whose status is not confirmed/ })).toHaveCount(0);
    await expect(dialog).not.toContainText('CANARY');
    await page.getByRole('checkbox', { name: /^The passages you marked/ }).check();
    await page.getByRole('checkbox', { name: /^Your own notes/ }).check();
    await dialog.getByRole('checkbox', { name: 'Share “Moss on Walls”, whose status is not known' }).check();
    await dialog.getByRole('checkbox', { name: 'Share “Lichen on Roofs”, whose status is not known' }).check();
    await expect(page.getByRole('checkbox', { name: /^Turn on AI features, with “Local only”/ })).toBeChecked();
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(page.getByText(/^Shared: 2 papers/)).toBeVisible();
    await expect(page.getByText(/AI features are on now, with “Local only”\./)).toBeVisible();
    expect((await call<{ settings: { aiEnabled: boolean; aiMode: string } }>('getSnapshot')).settings).toMatchObject({ aiEnabled: true, aiMode: 'local-only' });
    await page.getByRole('button', { name: 'Done' }).click();
    // The project from its page: it opens no paper of unconfirmed status.
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox').last().fill('Mosses');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Share with AI applications…' }).click();
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Papers that stay unreadable' })).toContainText('CANARY');
    await page.getByRole('button', { name: 'Done' }).click();
    // The reader says, for each paper, whether AI applications can read it now (Run 5 G-3), by the rule they are
    // served by: Moss yes; CANARY shared with its project but refused by its status.
    for (const [id, says] of [[moss.work.id, 'AI applications can read it'], [kept, 'Shared with AI applications, not readable now']] as const) {
      await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
      await row(id).dblclick();
      await expect(page.getByTestId('ai-reach')).toHaveText(says);
      await page.keyboard.press('ControlOrMeta+W');
    }

    const ask = async (id: number, name: string, args: object) => text(await ext!.ask({ id, method: 'tools/call', params: { name, arguments: args } }));
    const answers = {
      search: await ask(3, 'search_papers', { query: 'wall' }),
      // As a model asks (review R5-3-12): common words are left out.
      asked: await ask(4, 'search_papers', { query: 'papers about lichen' }),
      paper: await ask(5, 'get_paper', { id: moss.work.id }),
      passage: await ask(6, 'read_passage', { id: moss.work.id, page: 1 }),
      projects: await ask(7, 'list_projects', {}),
      notes: await ask(8, 'get_notes', { id: moss.work.id }),
      other: await ask(9, 'read_passage', { id: lichen, page: 1 }),
    };
    expect(answers.search).toContain(moss.work.id);
    expect(answers.asked).toContain(lichen);
    expect(answers.paper).toContain('Moss on Walls');
    expect(answers.passage).toContain('Moss grows on the north side.');
    expect(answers.projects).toContain('Mosses');
    expect(answers.projects).toContain(moss.work.id);
    expect(answers.notes).toContain('Which side exactly?');
    expect(answers.notes).toContain('Moss grows');
    expect(answers.other).toContain('Lichen covers the slates.');
    // The unconfirmed paper stays out of every answer, also in the shared project.
    const all = [...Object.values(answers), await ask(10, 'get_paper', { id: kept }), await ask(11, 'search_papers', { query: 'canary' })].join('\n');
    expect(all).not.toContain('CANARY');
    // Statuses are as they were: sharing never changes them.
    expect((await call<{ works: { work: { status: string } }[] }>('getSnapshot')).works.map((w) => w.work.status)).toEqual(['unknown', 'unknown', 'unknown']);

    // The screen: the grants, an application connected, and why the other paper is not readable.
    await settings();
    await expect(page.getByRole('table', { name: 'What is shared' })).toContainText('Paper: Moss on Walls');
    await expect(page.getByRole('table', { name: 'What is shared' })).toContainText('Paper: Lichen on Roofs');
    await expect(page.getByRole('table', { name: 'What is shared' })).toContainText('Project: Mosses');
    // ResearchBase's own test is not an application (review R5-3-03): after it alone, the wizard would say none connected;
    // the extension above has connected, so every reason passes.
    await page.getByRole('button', { name: 'Test connection' }).click();
    await expect(page.getByRole('status', { name: 'Test connection' })).toContainText('The connection works.');
    await page.getByRole('button', { name: /Why can’t Claude or ChatGPT see my papers/ }).click();
    // Every reason passes now: none is pointed at.
    await expect(page.getByLabel('Why can’t Claude or ChatGPT see my papers?').locator('[aria-current="step"]')).toHaveCount(0);
    await page.getByLabel('Find a paper by its title').fill('CANARY');
    await page.getByRole('button', { name: /CANARY kept here/ }).click();
    await expect(page.getByRole('status', { name: 'Why this paper' })).toContainText(/Not readable\..*Nobody has confirmed/);

    // Revoked: the next call reads nothing.
    await page.getByRole('button', { name: 'Revoke all' }).click();
    expect(await ask(12, 'get_paper', { id: moss.work.id })).toMatch(/^No paper with this id can be read/);
    for (const l of ext.stdout) expect(JSON.parse(l)).toMatchObject({ jsonrpc: '2.0' });
  } finally {
    ext?.stop();
    await own.app.close().catch((e: Error) => console.log(`[test 2] app.close failed: ${e.message}`));
    removeDir(dir);
  }
});
