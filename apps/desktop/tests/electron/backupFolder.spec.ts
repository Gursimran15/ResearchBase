/// <reference types="node" />
// Encrypted copies of backups in a folder of the person's choice, in the application itself (D-104): chosen, copied, and had
// back on another computer. The system's dialog is answered by the test.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';

let dirs: string[];
let running: ElectronApplication[];
test.beforeEach(() => { [dirs, running] = [[], []]; });
test.afterEach(async () => {
  for (const a of running) await a.close().catch(() => undefined);
  for (const d of dirs) removeDir(d);
});
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown }> } };
const call = <T>(page: Page, m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => (await (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[])).value, [m, a] as const) as Promise<T>;
interface Snap { workspaces: { id: string }[]; projects: { name: string }[] }

async function computer(folder: string, key: string): Promise<{ app: ElectronApplication; page: Page; dataDir: string }> {
  const dataDir = tempData();
  dirs.push(dataDir);
  const { app, page } = await launch(dataDir);
  running.push(app);
  await app.evaluate((_e, to) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { folder: () => to.folder, savePath: () => to.key }; }, { folder, key });
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  return { app, page, dataDir };
}
const backups = async (page: Page) => { await button(page, 'Settings').first().click(); await button(page, 'Backup and restore').click(); };

test('each backup is copied to the chosen folder, encrypted, and the library is had back elsewhere with the key file', async () => {
  const usb = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-usb-'));
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-keys-'));
  dirs.push(usb, keys);
  const key = path.join(keys, 'key.txt');
  const a = await computer(usb, key);
  const { workspaces } = await call<Snap>(a.page, 'getSnapshot');
  await call(a.page, 'createProject', [{ workspaceId: workspaces[0]!.id, name: 'Quokka project', description: '', visibility: 'private' }]);
  await backups(a.page);
  await button(a.page, 'Choose a folder…').click();
  await expect(a.page.getByTestId('backup-folder')).toHaveText(fs.realpathSync.native(usb));
  await expect(a.page.getByText(/on the same disk as your library/)).toBeVisible();
  await button(a.page, 'Save the backup key…').click();
  await expect(a.page.getByText(/Keep it where the copies are not/)).toBeVisible();
  await button(a.page, 'Back up now').click();
  await expect(a.page.getByText(/^Last copy /)).toBeVisible({ timeout: 30_000 });
  const [copy] = fs.readdirSync(usb);
  expect(copy).toMatch(/\.rbb$/);
  expect(fs.readFileSync(path.join(usb, copy!)).includes('Quokka')).toBe(false);
  if (process.env.RB_TEST_PICTURES) await a.page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, 'backup-folder.png'), fullPage: true });
  await a.app.close();

  const b = await computer(usb, key);
  await backups(b.page);
  await button(b.page, 'Choose a folder…').click();
  await b.page.getByLabel('Use a key file from another computer').setInputFiles(key);
  await expect(b.page.getByText('This key is used on this computer now.')).toBeVisible();
  await button(b.page, 'Show the copies in the folder').click();
  await button(b.page, /^Bring here/).click();
  await expect(b.page.getByText(/Choose it under Restore below/)).toBeVisible();
  await button(b.page, 'Restore…').click();
  await button(b.page, 'Restore and restart').click();
  await expect.poll(async () => (await call<Snap>(b.page, 'getSnapshot').catch(() => null))?.projects?.map((p) => p.name) ?? [], { timeout: 30_000 }).toContain('Quokka project');
});
