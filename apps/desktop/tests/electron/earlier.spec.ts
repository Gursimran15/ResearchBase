/// <reference types="node" />
// A library made by 1.0.0-rc.1, opened by this version in the real application (milestone 8 of Run 3): a copy of
// it in a folder of the test's own, never the person's library. The library was written by 1.0.0-rc.1's own code
// (packages/core/src/fixtures/library-1.0.0-rc.1.json.gz, see rc1Library.test.ts). With RB_PACKAGED=1 the packaged
// build opens it.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { appDir, launch, removeDir, tempData } from './launch';

const FIXTURE = path.resolve(appDir, '..', '..', 'packages', 'core', 'src', 'fixtures', 'library-1.0.0-rc.1.json.gz');
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
interface Snap {
  works: { work: { id: string; title: string; status?: string; citationKey: string; keyAliases?: string[] } }[];
  sharedKeys: { key: string }[];
}

let dirs: string[] = [];
test.afterEach(() => { for (const d of dirs) removeDir(d); dirs = []; });

test('a library of 1.0.0-rc.1 opens whole, after a copy of it was made, and nothing of it is changed by itself', async () => {
  const root = tempData();
  dirs.push(root);
  const files = JSON.parse(gunzipSync(fs.readFileSync(FIXTURE)).toString('utf8')) as Record<string, string>;
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(root, 'data', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  }
  const expected = JSON.parse(fs.readFileSync(path.join(root, 'data', 'expected.json'), 'utf8')) as { ids: Record<string, string>; works: Record<string, { title: string; citationKey: string; status?: string }> };
  fs.rmSync(path.join(root, 'data', 'expected.json'));

  const { app, page } = await launch(root);
  try {
    const snap = await page.evaluate(async () => {
      const r = await (globalThis as unknown as Rb).rb.call('getSnapshot', []);
      if (!r.ok) throw new Error(r.error?.message);
      return r.value;
    }) as Snap;
    // Every paper is there with its own title, the two in Trash too, and no other (review M53-A-09).
    const byId = new Map(snap.works.map((w) => [w.work.id, w.work]));
    expect([...byId.keys()].sort()).toEqual(Object.keys(expected.works).sort());
    const here = Object.keys(expected.works);
    for (const id of here) expect(byId.get(id)!.title).toBe(expected.works[id]!.title);
    // Nothing was confirmed or changed by itself: the draft stays unpublished, no stored key was made.
    expect(byId.get(expected.ids.draft!)?.status).toBe('unpublished');
    for (const id of here) expect(byId.get(id)!.citationKey).toBe(expected.works[id]!.citationKey);
    // Keys that 1.0.0-rc.1 gave several papers are left to the person.
    expect(snap.sharedKeys.length).toBe(2);
    // A copy of the library as it was lies beside it, made before anything was changed.
    const workspace = path.join(root, 'data', 'workspaces', fs.readdirSync(path.join(root, 'data', 'workspaces'))[0]!);
    expect(fs.readdirSync(path.join(workspace, 'backups'))).toEqual([expect.stringMatching(/^workspace-schema13-.*\.db$/)]);
    // In the Library, the person is asked about the shared keys. The library was written by 1.0.0-rc.1's code, not
    // through its first start, so the first start's question comes.
    const local = page.getByRole('button', { name: /Continue locally/ });
    const library = page.getByRole('navigation').getByRole('button', { name: 'Library' });
    await expect(local.or(library).first()).toBeVisible();
    if (await local.isVisible()) await local.click();
    await library.click();
    await expect(page.getByRole('button', { name: /Decide/ }).first()).toBeVisible();
    // The note written in 1.0.0-rc.1 is there when the paper is read.
    await page.getByRole('row', { name: new RegExp(expected.works[expected.ids.single!]!.title) }).first().dblclick();
    await page.getByRole('tab', { name: /^Notes/ }).click();
    await expect(page.getByText('A note of the old version').first()).toBeVisible({ timeout: 15_000 });
    if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'earlier-library.png') });
  } finally {
    await app.close();
  }
});
