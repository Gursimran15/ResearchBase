/// <reference types="node" />
// The five gates of rc.3's empty answers (ADR 0057 "Context", acceptance D-1, review R5-3-10), reproduced on rc.3
// itself: its packaged build, its own extension script read out of the researchbase.mcpb it ships, and a library with
// default settings. Each gate is shown refusing a paper that the next step makes readable, so that the refusal is the
// gate's and not a broken connection. Opt-in: RB_TEST_RC3_EXE names rc.3's packaged ResearchBase (the unpacked
// Windows ZIP of release/1.0.0-rc.3). Synthetic papers; no AI application, no network. What each answer said is
// printed, as "[gate] …" lines, for the evidence file.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { launch, removeDir, tempDataAtHome } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

const RC3 = process.env.RB_TEST_RC3_EXE;
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value?: unknown; error?: { message: string } }> } };

/** One entry of a stored zip, as rc.3's build wrote the extension. */
function entry(zip: Buffer, name: string): Buffer {
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const n = zip.readUInt16LE(at + 26);
    const extra = zip.readUInt16LE(at + 28);
    const start = at + 30 + n + extra;
    if (zip.subarray(at + 30, at + 30 + n).toString('utf8') === name) return Buffer.from(zip.subarray(start, start + size));
    at = start + size;
  }
  throw new Error(`${name} is not in the extension`);
}

let dir = '';
let app: ElectronApplication | null = null;
test.afterEach(async () => {
  await app?.close().catch(() => {});
  if (dir) removeDir(dir);
});

test('rc.3 on a library with default settings: each of the five gates leaves the answers empty (D-1)', async () => {
  test.skip(!RC3, 'Set RB_TEST_RC3_EXE to the packaged rc.3 to reproduce its gates.');
  dir = tempDataAtHome();
  const started = await launch(dir, {}, RC3);
  app = started.app;
  const page: Page = started.page;
  const call = async <T>(m: string, a: unknown[] = []) => {
    const r = await page.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, a] as const);
    expect(r.error, `${m}: ${r.error?.message}`).toBeUndefined();
    return r.value as T;
  };
  expect(await app.evaluate(({ app: a }) => a.getVersion())).toBe('1.0.0-rc.3');
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  const from = path.join(dir, 'in');
  fs.mkdirSync(from);
  const file = path.join(from, 'Moss on Walls.pdf');
  fs.writeFileSync(file, syntheticPdf([['Moss on Walls', 'Moss grows on the north side.']], { title: 'Moss on Walls' }));
  await page.getByRole('button', { name: /^import/i }).first().click();
  await page.getByTestId('import-input').setInputFiles([file]);
  await page.getByRole('button', { name: 'Import 1' }).click();
  await expect.poll(async () => (await call<{ works: unknown[] }>('getSnapshot')).works.length).toBe(1);
  const snap = await call<{ works: { work: { id: string; status: string } }[]; workspaces: { id: string }[]; settings: { aiEnabled: boolean; aiMode: string } }>('getSnapshot');
  const id = snap.works[0]!.work.id;
  // As rc.3 leaves a new library: AI off, the paper's status unknown; a new project with its default rule.
  expect(snap.settings.aiEnabled).toBe(false);
  expect(snap.works[0]!.work.status).toBe('unknown');
  const project = await call<string>('createProject', [{ workspaceId: snap.workspaces[0]!.id, name: 'Mosses', description: '', visibility: 'private' }]);
  await call('addToProject', [[id], project, null]);
  await call('setServing', [true]);

  // rc.3's own script, as Claude Desktop ran it from rc.3's extension.
  const resources = path.join(path.dirname(RC3!), 'resources');
  const script = path.join(dir, 'rc3-researchbase-mcp.cjs');
  fs.writeFileSync(script, entry(fs.readFileSync(path.join(resources, 'researchbase.mcpb')), 'server/researchbase-mcp.cjs'));
  const child = spawn(process.execPath, [script], { env: { ...process.env, RESEARCHBASE_FOLDER: dir, ELECTRON_RUN_AS_NODE: '1' } });
  const waiting: ((l: string) => void)[] = [];
  let kept = '';
  child.stdout.on('data', (d: Buffer) => {
    kept += d.toString('utf8');
    let at: number;
    while ((at = kept.indexOf('\n')) >= 0) { const l = kept.slice(0, at); kept = kept.slice(at + 1); waiting.shift()?.(l); }
  });
  let n = 0;
  const rpc = (method: string, params: object) => new Promise<Record<string, unknown>>((ok) => { waiting.push((l) => ok(JSON.parse(l) as Record<string, unknown>)); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params })}\n`); });
  const tool = async (gate: string, name: string, args: object) => {
    const r = (await rpc('tools/call', { name, arguments: args })).result as { content: { text: string }[]; isError?: boolean };
    const said = r.content[0]!.text;
    // The envelope's random marker changes at each call; the rest is printed as said.
    console.log(`[gate] ${gate} | ${name} ${JSON.stringify(args).replace(id, '<paper id>')} | isError=${!!r.isError} | ${said.replace(/[0-9a-f]{16}/g, '<marker>').replace(id, '<paper id>').replace(/\s+/g, ' ').slice(0, 400)}`);
    return said;
  };
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'rc3-gates', version: '1' } });
    const tools = ((await rpc('tools/list', {})).result as { tools: { name: string }[] }).tools.map((t) => t.name);
    console.log(`[gate] rc.3 tools: ${tools.join(', ')}`);

    // Gate 1: AI is off by default.
    expect(await tool('1 AI off by default', 'search_papers', { query: 'moss' })).not.toContain(id);
    // Gate 2: turning AI on chooses "this computer only", which the pipe takes as no.
    await call('updateSettings', [{ aiEnabled: true }]);
    expect((await call<{ settings: { aiMode: string } }>('getSnapshot')).settings.aiMode).toBe('local-only');
    expect(await tool('2 AI on, local only', 'search_papers', { query: 'moss' })).not.toContain(id);
    // Gate 3: "ask each time" also counts as no.
    await call('updateSettings', [{ aiMode: 'cloud-confirm' }]);
    expect(await tool('3 ask each time', 'search_papers', { query: 'moss' })).not.toContain(id);
    // Gate 4: under "cloud allowed", the default project asks for confirmation: no project is named, its paper refused,
    // even once the paper is confirmed public.
    await call('updateSettings', [{ aiMode: 'cloud-allowed' }]);
    await call('updateWork', [id, { status: 'published' }]);
    expect(await tool('4 default project', 'list_projects', {})).not.toContain('Mosses');
    expect(await tool('4 default project', 'get_paper', { id })).not.toContain('Moss on Walls');
    // Gate 5: with the project's rule opened, a paper whose status nobody confirmed is still refused…
    await call('updateProject', [project, { aiPolicy: 'cloud-allowed' }]);
    await call('updateWork', [id, { status: 'unknown' }]);
    expect(await tool('5 status not confirmed', 'get_paper', { id })).not.toContain('Moss on Walls');
    // …and the same paper is read once its status is confirmed public: the connection itself works.
    await call('updateWork', [id, { status: 'published' }]);
    expect(await tool('control: every gate open', 'get_paper', { id })).toContain('Moss on Walls');
  } finally {
    child.kill();
  }
});
