/// <reference types="node" />
// Groups in a shared folder in the real application (ADR 0062, D-182): two computers, each with its own data folder, and
// one folder both see, as a synchronized folder would be once the provider has copied it. The system's folder dialog is
// answered by the test. No provider, account or network is involved: this checks ResearchBase's side only.
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syntheticPdf } from '../../../../packages/core/src/testing';
import { axeViolations as violations, keepsSecrets, launch, removeDir, tempData } from './launch';

let dirs: string[];
let running: ElectronApplication[];
test.beforeEach(() => { [dirs, running] = [[], []]; });
test.afterEach(async () => {
  for (const a of running) await a.close().catch(() => undefined);
  for (const d of dirs) removeDir(d);
});
test.setTimeout(240_000);

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown }> } };
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) });
const pictures = process.env.RB_TEST_PICTURES;
const picture = async (page: Page, name: string) => { if (pictures) await page.screenshot({ path: path.join(pictures, `folder-group-${name}.png`) }); };

async function computer(folder: string, again?: string): Promise<{ app: ElectronApplication; page: Page; dataDir: string }> {
  const dataDir = again ?? tempData();
  if (!again) dirs.push(dataDir);
  const { app, page } = await launch(dataDir);
  running.push(app);
  await app.evaluate((_e, to) => { (globalThis as unknown as { __rbExternalHooks: unknown }).__rbExternalHooks = { folder: () => to }; }, folder);
  const local = page.getByRole('button', { name: /Continue locally/ });
  const sync = page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' });
  await expect(local.or(sync).first()).toBeVisible({ timeout: 30_000 });
  if (await local.isVisible()) await local.click();
  await sync.click();
  await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
  return { app, page, dataDir };
}

/** Every file under a folder, with its bytes. */
const filesOf = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

test('A creates a group in a shared folder, B joins with the invitation and the check code, A approves; nothing readable is in the folder', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring): a folder group\u2019s keys need the system\u2019s protection (ADR 0062 §4)');

  // Computer A: the eight steps.
  await button(a.page, 'Create a group in a shared folder').click();
  const create = a.page.getByRole('dialog', { name: 'Create a group in a shared folder' });
  await create.getByLabel('OneDrive').check();
  await create.getByLabel('Name of the group').fill('Quokka reading group');
  await create.getByLabel('Your name, as the others will see it').fill('Ada Test');
  await picture(a.page, '1-create');
  await create.getByRole('button', { name: 'Choose the folder and create' }).click();
  const ready = a.page.getByRole('dialog', { name: 'Your group is ready' });
  await expect(ready.getByLabel('Recovery code', { exact: true })).not.toBeEmpty();
  await ready.getByLabel(/I have kept the recovery code/).check();
  await ready.getByLabel(/Member: reads and adds/).check();
  await ready.getByRole('button', { name: 'Make an invitation' }).click();
  const invitation = await ready.getByLabel('Invitation code', { exact: true }).inputValue();
  expect(invitation).toMatch(/^rbg1\./);
  await picture(a.page, '2-ready');
  await ready.getByRole('button', { name: 'Done' }).click();
  const cardA = a.page.getByRole('listitem', { name: 'Quokka reading group' });
  await expect(cardA).toContainText('Joined');
  await expect(cardA).toContainText(shared);

  // Computer B: the steps of joining.
  const b = await computer(shared);
  await button(b.page, 'Join a group in a shared folder').click();
  const join = b.page.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await join.getByLabel('Invitation code', { exact: true }).fill(invitation);
  await join.getByLabel('Your name, as the others will see it').fill('Grace Test');
  await join.getByRole('button', { name: 'Choose the folder and ask to join' }).click();
  const told = b.page.getByRole('dialog', { name: /Read the check code/ });
  const check = (await told.getByLabel('Check code', { exact: true }).textContent())!.trim();
  expect(check.length).toBeGreaterThan(8);
  await picture(b.page, '3-check-code');
  await told.getByRole('button', { name: 'Done' }).click();
  await expect(b.page.getByRole('listitem').filter({ hasText: /Waiting for approval/ })).toBeVisible();

  // A approves with the check code B read out; a wrong code is refused first.
  await button(a.page, /Exchange now/).click();
  await cardA.getByRole('button', { name: 'Requests to join…' }).click();
  const requests = a.page.getByRole('dialog', { name: /Requests to join/ });
  await expect(requests).toContainText('Grace Test asks to join as a member');
  await requests.getByLabel('Check code they read to you').fill('aaaa-bbbb-cccc');
  await requests.getByRole('button', { name: 'Approve' }).click();
  await expect(requests.getByRole('alert')).toBeVisible();
  await requests.getByLabel('Check code they read to you').fill(check);
  await requests.getByRole('button', { name: 'Approve' }).click();
  await expect(requests).toContainText('Grace Test was approved');
  await picture(a.page, '4-approved');
  await requests.getByRole('button', { name: 'Close' }).last().click();

  // B opens the group once the approval came through the folder, and sees the same people.
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    await expect(b.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  const cardB = b.page.getByRole('listitem', { name: 'Quokka reading group' });
  await cardB.getByRole('button', { name: 'People…' }).click();
  const people = b.page.getByRole('dialog', { name: /People of/ });
  await expect(people).toContainText('Ada Test: owner');
  await expect(people).toContainText('Grace Test (you): member');
  await picture(b.page, '5-people');
  await people.getByRole('button', { name: 'Close' }).last().click();

  // A project of A reaches B.
  await cardA.getByRole('button', { name: 'New project…' }).click();
  await a.page.getByRole('dialog', { name: /New project/ }).getByLabel('Name of the project').fill('Quokka caching');
  await a.page.getByRole('dialog', { name: /New project/ }).getByRole('button', { name: 'Create the project' }).click();
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    const id = await b.page.evaluate(async () => ((await (globalThis as unknown as Rb).rb.call('getSnapshot', [])).value as { groups: { groups: { workspaceId: string; name: string }[] } }).groups.groups.find((g) => g.name === 'Quokka reading group')!.workspaceId);
    const view = await b.page.evaluate(async (w) => (await (globalThis as unknown as Rb).rb.call('groupLibrary', [w])).value, id);
    expect(JSON.stringify(view)).toContain('Quokka caching');
  }).toPass({ timeout: 60_000 });

  // The shared folder holds no database, and no name, project or invitation in readable form.
  const inFolder = filesOf(shared);
  expect(inFolder.some((f) => /\.(sqlite|db|wal|shm)$/i.test(f) || /-journal$/.test(f))).toBe(false);
  for (const word of ['Quokka', 'Ada Test', 'Grace Test', check]) {
    expect([word, inFolder.filter((f) => fs.readFileSync(f).includes(Buffer.from(word))).map((f) => path.relative(shared, f))]).toEqual([word, []]);
  }
  // Each computer's own data stay in its data folder.
  for (const c of [a, b]) expect(fs.existsSync(path.join(c.dataDir, 'data', 'folder-groups'))).toBe(true);
});

test('a folder that is not empty is refused before anything is written', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  fs.writeFileSync(path.join(shared, 'notes.txt'), 'someone else\u2019s file');
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  await button(a.page, 'Create a group in a shared folder').click();
  const create = a.page.getByRole('dialog', { name: 'Create a group in a shared folder' });
  await create.getByLabel('Name of the group').fill('Quokka');
  await create.getByLabel('Your name, as the others will see it').fill('Ada Test');
  await create.getByRole('button', { name: 'Choose the folder and create' }).click();
  await expect(create.getByRole('alert')).toContainText(/not empty/);
  expect(fs.readdirSync(shared)).toEqual(['notes.txt']);
});

test('the owner adds a second computer of their own: it joins as the same person, not a second member (§7.4)', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  await button(a.page, 'Create a group in a shared folder').click();
  const create = a.page.getByRole('dialog', { name: 'Create a group in a shared folder' });
  await create.getByLabel('Name of the group').fill('Quokka reading group');
  await create.getByLabel('Your name, as the others will see it').fill('Ada Test');
  await create.getByRole('button', { name: 'Choose the folder and create' }).click();
  await a.page.getByRole('dialog', { name: 'Your group is ready' }).getByRole('button', { name: 'Done' }).click();
  const cardA = a.page.getByRole('listitem', { name: 'Quokka reading group' });
  await cardA.getByRole('button', { name: 'Add another of my computers…' }).click();
  const device = a.page.getByRole('dialog', { name: /Add another of your computers/ });
  await device.getByRole('button', { name: 'Make a code for my other computer' }).click();
  const code = await device.getByLabel('Invitation code', { exact: true }).inputValue();
  await device.getByRole('button', { name: 'Done' }).click();

  const laptop = await computer(shared);
  await button(laptop.page, 'Join a group in a shared folder').click();
  const join = laptop.page.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await join.getByLabel('Invitation code', { exact: true }).fill(code);
  await join.getByLabel('Your name, as the others will see it').fill('Ada laptop');
  await join.getByRole('button', { name: 'Choose the folder and ask to join' }).click();
  const check = (await laptop.page.getByRole('dialog', { name: /Read the check code/ }).getByLabel('Check code', { exact: true }).textContent())!.trim();
  await laptop.page.getByRole('dialog', { name: /Read the check code/ }).getByRole('button', { name: 'Done' }).click();

  await button(a.page, /Exchange now/).click();
  await cardA.getByRole('button', { name: 'Requests to join…' }).click();
  const requests = a.page.getByRole('dialog', { name: /Requests to join/ });
  await expect(requests).toContainText('Another computer of yours (Ada laptop)');
  await requests.getByLabel('Check code your other computer shows').fill(check);
  await requests.getByRole('button', { name: 'Approve' }).click();
  await expect(requests).toContainText('was approved');
  await requests.getByRole('button', { name: 'Close' }).last().click();

  await expect(async () => {
    await button(laptop.page, /Exchange now/).click();
    await expect(laptop.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await laptop.page.getByRole('listitem', { name: 'Quokka reading group' }).getByRole('button', { name: 'People…' }).click();
  const people = laptop.page.getByRole('dialog', { name: /People of/ });
  await expect(people.getByRole('listitem')).toHaveCount(1);
  await expect(people).toContainText('Ada Test (you): owner, 2 computers');
});

test('recovering ownership, then cutting the lost computer from the group\u2019s own entry after a restart (§8.6, R6-3-06)', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  await button(a.page, 'Create a group in a shared folder').click();
  const create = a.page.getByRole('dialog', { name: 'Create a group in a shared folder' });
  await create.getByLabel('Name of the group').fill('Quokka reading group');
  await create.getByLabel('Your name, as the others will see it').fill('Ada Test');
  await create.getByRole('button', { name: 'Choose the folder and create' }).click();
  const ready = a.page.getByRole('dialog', { name: 'Your group is ready' });
  const recovery = (await ready.getByLabel('Recovery code', { exact: true }).textContent())!.trim();
  await ready.getByLabel(/I have kept the recovery code/).check();
  await ready.getByLabel(/Member: reads and adds/).check();
  await ready.getByRole('button', { name: 'Make an invitation' }).click();
  const invitation = await ready.getByLabel('Invitation code', { exact: true }).inputValue();
  await ready.getByRole('button', { name: 'Done' }).click();

  const b = await computer(shared);
  await button(b.page, 'Join a group in a shared folder').click();
  const join = b.page.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await join.getByLabel('Invitation code', { exact: true }).fill(invitation);
  await join.getByLabel('Your name, as the others will see it').fill('Grace Test');
  await join.getByRole('button', { name: 'Choose the folder and ask to join' }).click();
  const check = (await b.page.getByRole('dialog', { name: /Read the check code/ }).getByLabel('Check code', { exact: true }).textContent())!.trim();
  await b.page.getByRole('dialog', { name: /Read the check code/ }).getByRole('button', { name: 'Done' }).click();
  const cardA = a.page.getByRole('listitem', { name: 'Quokka reading group' });
  await button(a.page, /Exchange now/).click();
  await cardA.getByRole('button', { name: 'Requests to join…' }).click();
  const requests = a.page.getByRole('dialog', { name: /Requests to join/ });
  await requests.getByLabel('Check code they read to you').fill(check);
  await requests.getByRole('button', { name: 'Approve' }).click();
  await expect(requests).toContainText('was approved');
  await requests.getByRole('button', { name: 'Close' }).last().click();
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    await expect(b.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  // A is lost.
  await a.app.close();
  running.splice(running.indexOf(a.app), 1);

  // A new computer recovers with the code; the dialog is closed without cutting.
  const n = await computer(shared);
  await button(n.page, 'Recover my group with its recovery code…').click();
  const recover = n.page.getByRole('dialog', { name: 'Recover your group with its recovery code' });
  await recover.getByLabel('Recovery code', { exact: true }).fill(recovery);
  await recover.getByLabel('A name for this computer').fill('Ada new');
  await recover.getByLabel(/Every other computer of mine in this group is lost/).check();
  await recover.getByRole('button', { name: 'Choose the folder and recover' }).click();
  const recovered = n.page.getByRole('dialog', { name: 'This computer is now the owner\u2019s' });
  await expect(recovered).toContainText('Cut my lost computers');
  await recovered.getByRole('button', { name: 'Done' }).click();

  // A restart of the new computer: the group's own entry offers the cut.
  await n.app.close();
  running.splice(running.indexOf(n.app), 1);
  const again = await computer(shared, n.dataDir);
  const card = again.page.getByRole('listitem', { name: 'Quokka reading group' });
  await button(b.page, /Exchange now/).click();
  await expect(async () => {
    await button(again.page, /Exchange now/).click();
    await expect(card.getByRole('button', { name: 'Cut my lost computers…' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await card.getByRole('button', { name: 'Cut my lost computers…' }).click();
  const cut = again.page.getByRole('dialog', { name: /Cut lost computers of yours/ });
  // The computer recorded as lost at recovery, by its name, chosen already (R6-3b-08).
  await expect(cut.getByRole('checkbox', { name: 'Ada Test' })).toBeChecked();
  await picture(again.page, '6-cut');
  await cut.getByLabel('Recovery code', { exact: true }).fill('aaaaa-bbbbb-ccccc-ddddd-eeeee-f');
  // Before Grace's computer gave this one the keys, the cut waits, unless cut now; either way a wrong code is refused.
  const waits = await cut.getByText(/Waiting for keys/).isVisible();
  if (waits) await cut.getByLabel(/Cut now anyway/).check();
  await cut.getByRole('button', { name: waits ? 'Cut them now' : 'Cut it' }).click();
  await expect(cut.getByRole('alert')).toBeVisible();
  await cut.getByLabel('Recovery code', { exact: true }).fill(recovery);
  await cut.getByRole('button', { name: waits ? 'Cut them now' : 'Cut it' }).click();
  await expect(again.page.getByRole('dialog', { name: 'Your lost computers' })).toContainText('The computer was cut');
  await again.page.getByRole('dialog', { name: 'Your lost computers' }).getByRole('button', { name: 'Done' }).click();
  await expect(async () => {
    await button(again.page, /Exchange now/).click();
    await expect(card.getByRole('button', { name: 'Cut my lost computers…' })).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
});

test('a paper\u2019s PDF through the folder: shared by A in the window, saved by B, withdrawn by A; the folder holds it sealed only (M4)', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  const call = async <T>(page: Page, m: string, args: unknown[] = []): Promise<T> => {
    const r = await page.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, args] as const);
    expect([m, r.ok]).toEqual([m, true]);
    return r.value as T;
  };
  // The group, its project and B's joining go through the commands the dialogs call; the test above walks them in the window.
  const { workspaceId: ws } = await call<{ workspaceId: string }>(a.page, 'folderGroupCreate', ['Quokka reading group', 'Ada Test']);
  const invitation = await call<string>(a.page, 'folderGroupInvite', [ws, 'member']);
  const b = await computer(shared);
  const asked = await call<{ checkCode: string }>(b.page, 'folderGroupJoin', [invitation, 'Grace Test']);
  await expect(async () => {
    await button(a.page, /Exchange now/).click();
    expect((await call<{ id: string }[]>(a.page, 'folderGroupRequests', [ws])).length).toBe(1);
  }).toPass({ timeout: 60_000 });
  const [request] = await call<{ id: string }[]>(a.page, 'folderGroupRequests', [ws]);
  await call(a.page, 'folderGroupApprove', [ws, request!.id, asked.checkCode]);
  await call(a.page, 'folderGroupCreateProject', [ws, 'Caching']);
  await button(a.page, /Exchange now/).click();
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    await expect(b.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });

  const to = (page: Page, where: string) => page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  // Larger than one part of 8 MB, so that it travels in two.
  const pdf = Buffer.concat([Buffer.from(syntheticPdf([['Zyxfiles in folder groups', 'A synthetic test document.']])), Buffer.alloc(9 * 1024 * 1024, 10)]);
  const file = path.join(a.dataDir, 'Files_in_folder_groups.pdf');
  fs.writeFileSync(file, pdf);
  const digest = (x: Buffer) => createHash('sha256').update(x).digest('hex');

  // A: the PDF into A's own library, the paper to the group's project, the file shared.
  await to(a.page, 'Library');
  await a.page.getByRole('button', { name: 'Import', exact: true }).click();
  await a.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await a.page.getByTestId('import-input').setInputFiles(file);
  await a.page.getByRole('button', { name: 'Import 1' }).click();
  await a.page.getByRole('checkbox', { name: /^Select Files in folder groups/ }).click();
  await a.page.getByRole('button', { name: 'Share with a group\u2026' }).click();
  const copy = a.page.getByRole('dialog', { name: 'Share 1 paper with a group' });
  await copy.getByLabel(/Project or folder/).selectOption({ label: 'Caching' });
  await copy.getByRole('button', { name: 'Copy to the group' }).click();
  await expect(a.page.getByRole('dialog', { name: 'Shared with the group' })).toContainText('1 paper copied.');
  await a.page.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();

  const files = async (page: Page): Promise<Locator> => {
    await to(page, 'Library');
    await page.getByRole('group', { name: 'Group Quokka reading group' }).getByRole('button', { name: /^Caching/ }).click();
    await page.getByRole('table', { name: 'The group\u2019s papers' }).getByRole('checkbox', { name: /^Select Files in folder groups/ }).click();
    await page.getByRole('button', { name: 'Files\u2026' }).click();
    const d = page.getByRole('dialog', { name: /^Files of/ });
    await expect(d.getByRole('heading', { name: 'Files shared in the group' })).toBeVisible();
    return d;
  };
  // The paper is written to the group folder at an exchange; a file is shared only after it.
  let d!: Locator;
  await expect(async () => {
    await to(a.page, 'Sync and storage');
    await button(a.page, /Exchange now/).click();
    d = await files(a.page);
    try {
      await expect(d.getByRole('combobox', { name: 'File', exact: true })).toBeVisible({ timeout: 3_000 });
    } catch (e) {
      await d.getByRole('button', { name: 'Close' }).last().click();
      throw e;
    }
  }).toPass({ timeout: 60_000 });
  await expect(d.getByRole('combobox', { name: 'File', exact: true }).locator('option:checked')).toContainText('Files_in_folder_groups.pdf');
  await d.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await d.getByRole('checkbox', { name: /I confirm/ }).check();
  expect(await violations(a.page)).toEqual([]);
  await picture(a.page, '7-share-file');
  await d.getByRole('button', { name: 'Share the file' }).click();
  await expect(d.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await expect(d.getByRole('listitem', { name: 'Files_in_folder_groups.pdf' })).toContainText('shared by Ada Test');

  // The folder holds the file sealed: neither its text nor its bytes are readable there, and no database.
  const inFolder = filesOf(shared);
  expect(inFolder.some((f) => /\.rbf$/.test(f))).toBe(true);
  const head = pdf.subarray(0, 4096);
  expect(inFolder.filter((f) => { const x = fs.readFileSync(f); return x.includes(Buffer.from('Zyxfiles')) || x.includes(Buffer.from('Files in folder groups')) || x.includes(head) || x.includes(Buffer.from('%PDF')); }).map((f) => path.relative(shared, f))).toEqual([]);
  expect(inFolder.some((f) => /\.(sqlite|db|wal|shm)$/i.test(f))).toBe(false);

  // B: the paper arrives through the folder; B saves a copy of the file, which is A's bytes.
  await to(b.page, 'Sync and storage');
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    const view = await call<{ papers: { title?: string }[] }>(b.page, 'groupLibrary', [ws]);
    expect(JSON.stringify(view)).toContain('Files in folder groups');
  }).toPass({ timeout: 60_000 });
  const saved = path.join(b.dataDir, 'saved.pdf');
  await b.app.evaluate((_e, to2) => { const g = globalThis as unknown as { __rbExternalHooks: object }; g.__rbExternalHooks = { ...g.__rbExternalHooks, savePath: () => to2 }; }, saved);
  const his = await files(b.page);
  const row = his.getByRole('listitem', { name: 'Files_in_folder_groups.pdf' });
  await row.getByRole('button', { name: 'Save a copy\u2026' }).click();
  await expect.poll(() => (fs.existsSync(saved) ? digest(fs.readFileSync(saved)) : ''), { timeout: 60_000 }).toBe(digest(pdf));
  // A file another member shared is not B's to withdraw.
  await expect(row.getByRole('button', { name: /^Withdraw/ })).toHaveCount(0);
  expect(await violations(b.page)).toEqual([]);
  await picture(b.page, '8-saved');
  await his.getByRole('button', { name: 'Close' }).last().click();

  // A withdraws it; B, after the next exchange, has no file to open, and keeps what B saved.
  await d.getByRole('button', { name: /^Withdraw from Caching/ }).click();
  await a.page.getByRole('dialog', { name: /^Withdraw Files_in_folder_groups\.pdf/ }).getByRole('button', { name: 'Withdraw the file' }).click();
  await expect(d.getByText('The file was withdrawn.')).toBeVisible();
  await d.getByRole('button', { name: 'Close' }).last().click();
  await to(a.page, 'Sync and storage');
  await button(a.page, /Exchange now/).click();
  await to(b.page, 'Sync and storage');
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    const listed = await call<{ versions: unknown[] }>(b.page, 'groupVersions', [ws, (await call<{ papers: { id: string }[] }>(b.page, 'groupLibrary', [ws])).papers[0]!.id, true]);
    expect(listed.versions).toEqual([]);
  }).toPass({ timeout: 60_000 });
  expect(fs.existsSync(saved)).toBe(true);
});

test('an administrator of a folder group (K-110): made by the owner in the window, B invites and approves C; once it is ended, B is refused', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  const call = async <T>(page: Page, m: string, args: unknown[] = []): Promise<{ ok: boolean; value?: T; error?: { message?: string } }> =>
    page.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, args] as const) as Promise<{ ok: boolean; value?: T; error?: { message?: string } }>;
  const ok = async <T>(page: Page, m: string, args: unknown[] = []): Promise<T> => {
    const r = await call<T>(page, m, args);
    expect([m, r.ok]).toEqual([m, true]);
    return r.value as T;
  };
  /** One computer asks to join with an invitation; `by` approves it; the joiner exchanges until it is in. */
  const join = async (by: { page: Page }, invitation: string, name: string) => {
    const x = await computer(shared);
    const asked = await ok<{ checkCode: string }>(x.page, 'folderGroupJoin', [invitation, name]);
    await expect(async () => {
      await button(by.page, /Exchange now/).click();
      expect((await ok<{ id: string }[]>(by.page, 'folderGroupRequests', [ws])).length).toBeGreaterThan(0);
    }).toPass({ timeout: 60_000 });
    const [request] = await ok<{ id: string }[]>(by.page, 'folderGroupRequests', [ws]);
    await ok(by.page, 'folderGroupApprove', [ws, request!.id, asked.checkCode]);
    await button(by.page, /Exchange now/).click();
    await expect(async () => {
      await button(x.page, /Exchange now/).click();
      await expect(x.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined', { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    return x;
  };
  const { workspaceId: ws } = await ok<{ workspaceId: string }>(a.page, 'folderGroupCreate', ['Quokka reading group', 'Ada Test']);
  const b = await join(a, await ok<string>(a.page, 'folderGroupInvite', [ws, 'member']), 'Grace Test');

  // Before: B's invitation is refused.
  const before = await call(b.page, 'folderGroupInvite', [ws, 'member']);
  expect(before.ok).toBe(false);

  // A makes B an administrator from the people of the group.
  await button(a.page, /Exchange now/).click();
  await a.page.getByRole('listitem', { name: 'Quokka reading group' }).getByRole('button', { name: 'People…' }).click();
  const people = a.page.getByRole('dialog', { name: /People of/ });
  await people.getByRole('button', { name: 'Make an administrator…' }).click();
  expect(await violations(a.page)).toEqual([]);
  await picture(a.page, '9-make-admin');
  await people.getByRole('button', { name: 'Make Grace Test an administrator' }).click();
  await expect(people).toContainText('Grace Test is now an administrator');
  await expect(people).toContainText('Grace Test: administrator');
  await people.getByRole('button', { name: 'Close' }).last().click();
  await button(a.page, /Exchange now/).click();

  // B, after an exchange, invites and approves C, who joins and is counted by A.
  let invitation = '';
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    const r = await call<string>(b.page, 'folderGroupInvite', [ws, 'reader']);
    expect(r.ok).toBe(true);
    invitation = r.value!;
  }).toPass({ timeout: 60_000 });
  const c = await join(b, invitation, 'Lin Test');
  await expect(c.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined');
  await expect(async () => {
    await button(a.page, /Exchange now/).click();
    const all = await ok<{ name: string; role: string }[]>(a.page, 'folderGroupPeople', [ws]);
    expect(all.find((p) => p.name === 'Lin Test')?.role).toBe('reader');
  }).toPass({ timeout: 60_000 });

  // A ends it; B, after an exchange, is refused again.
  await a.page.getByRole('listitem', { name: 'Quokka reading group' }).getByRole('button', { name: 'People…' }).click();
  await people.getByRole('button', { name: 'End administration…' }).click();
  await people.getByRole('button', { name: 'End Grace Test\u2019s administration' }).click();
  await expect(people).toContainText('Grace Test is no longer an administrator');
  await people.getByRole('button', { name: 'Close' }).last().click();
  await button(a.page, /Exchange now/).click();
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    const after = await call(b.page, 'folderGroupInvite', [ws, 'member']);
    expect(after.ok).toBe(false);
  }).toPass({ timeout: 60_000 });
});

test('one of a member\u2019s two computers cut by the owner in People (§14.3, D-15, R6-4f-03): the person stays with the other, the cut one\u2019s access ends', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  await button(a.page, 'Create a group in a shared folder').click();
  const create = a.page.getByRole('dialog', { name: 'Create a group in a shared folder' });
  await create.getByLabel('Name of the group').fill('Quokka reading group');
  await create.getByLabel('Your name, as the others will see it').fill('Ada Test');
  await create.getByRole('button', { name: 'Choose the folder and create' }).click();
  const ready = a.page.getByRole('dialog', { name: 'Your group is ready' });
  await ready.getByLabel(/I have kept the recovery code/).check();
  await ready.getByLabel(/Member: reads and adds/).check();
  await ready.getByRole('button', { name: 'Make an invitation' }).click();
  const invitation = await ready.getByLabel('Invitation code', { exact: true }).inputValue();
  await ready.getByRole('button', { name: 'Done' }).click();
  const cardA = a.page.getByRole('listitem', { name: 'Quokka reading group' });

  // Grace joins on her laptop, approved by the owner.
  const b = await computer(shared);
  await button(b.page, 'Join a group in a shared folder').click();
  const join = b.page.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await join.getByLabel('Invitation code', { exact: true }).fill(invitation);
  await join.getByLabel('Your name, as the others will see it').fill('Grace laptop');
  await join.getByRole('button', { name: 'Choose the folder and ask to join' }).click();
  const told = b.page.getByRole('dialog', { name: /Read the check code/ });
  const check = (await told.getByLabel('Check code', { exact: true }).textContent())!.trim();
  await told.getByRole('button', { name: 'Done' }).click();
  await button(a.page, /Exchange now/).click();
  await cardA.getByRole('button', { name: 'Requests to join…' }).click();
  const requests = a.page.getByRole('dialog', { name: /Requests to join/ });
  await requests.getByLabel('Check code they read to you').fill(check);
  await requests.getByRole('button', { name: 'Approve' }).click();
  await expect(requests).toContainText('Grace laptop was approved');
  await requests.getByRole('button', { name: 'Close' }).last().click();
  const cardB = b.page.getByRole('listitem', { name: 'Quokka reading group' });
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    await expect(cardB).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });

  // Her desk joins as the same person, approved from her laptop.
  await cardB.getByRole('button', { name: 'Add another of my computers…' }).click();
  const device = b.page.getByRole('dialog', { name: /Add another of your computers/ });
  await device.getByRole('button', { name: 'Make a code for my other computer' }).click();
  const code = await device.getByLabel('Invitation code', { exact: true }).inputValue();
  await device.getByRole('button', { name: 'Done' }).click();
  const desk = await computer(shared);
  await button(desk.page, 'Join a group in a shared folder').click();
  const joinDesk = desk.page.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await joinDesk.getByLabel('Invitation code', { exact: true }).fill(code);
  await joinDesk.getByLabel('Your name, as the others will see it').fill('Grace desk');
  await joinDesk.getByRole('button', { name: 'Choose the folder and ask to join' }).click();
  const deskCheck = (await desk.page.getByRole('dialog', { name: /Read the check code/ }).getByLabel('Check code', { exact: true }).textContent())!.trim();
  await desk.page.getByRole('dialog', { name: /Read the check code/ }).getByRole('button', { name: 'Done' }).click();
  await button(b.page, /Exchange now/).click();
  await cardB.getByRole('button', { name: 'Requests to join…' }).click();
  const deskRequests = b.page.getByRole('dialog', { name: /Requests to join/ });
  await expect(deskRequests).toContainText('Another computer of yours (Grace desk)');
  await deskRequests.getByLabel('Check code your other computer shows').fill(deskCheck);
  await deskRequests.getByRole('button', { name: 'Approve' }).click();
  await expect(deskRequests).toContainText('was approved');
  await deskRequests.getByRole('button', { name: 'Close' }).last().click();
  const cardDesk = desk.page.getByRole('listitem', { name: 'Quokka reading group' });
  await expect(async () => {
    await button(desk.page, /Exchange now/).click();
    await expect(cardDesk).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });

  // The owner sees Grace with two computers and cuts the desk, told to have it signed out of her storage account.
  const people = a.page.getByRole('dialog', { name: /People of/ });
  await expect(async () => {
    await button(a.page, /Exchange now/).click();
    await cardA.getByRole('button', { name: 'People…' }).click();
    try {
      await expect(people).toContainText('Grace laptop: member, 2 computers', { timeout: 2_000 });
    } catch (e) {
      // The open dialog would cover *Exchange now* on the next try (release run 53012150972, Windows).
      await people.getByRole('button', { name: 'Close' }).last().click();
      throw e;
    }
  }).toPass({ timeout: 60_000 });
  await people.getByRole('button', { name: 'Cut Grace desk…' }).click();
  await expect(people).toContainText(/Cut Grace desk, one of Grace laptop’s computers\?/);
  await expect(people).toContainText(/sign that computer out of their storage provider’s account/);
  await picture(a.page, '9-cut-computer');
  await people.getByRole('button', { name: /^Cut Grace desk( now)?$/ }).click();
  await expect(people).toContainText('Grace desk was cut');
  await expect(people).toContainText('Grace laptop: member, 1 computer');
  await expect(people.getByRole('button', { name: /^Cut / })).toHaveCount(0);

  // The desk's access ends at its next look; the laptop goes on.
  await expect(async () => {
    await button(desk.page, /Exchange now/).click();
    await expect(cardDesk).toContainText(/Your access to this group ended/, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await button(b.page, /Exchange now/).click();
  await expect(cardB).toContainText('Joined');
});

test('Internal Research Group Reading through a shared folder on three computers: turned on by the owner in the window, a licensed PDF shared in a batch, read by B and never saved, listed for C; off again, neither opens it (D-235, TC-SHR-08, TC-SHR-09)', async () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-shared-'));
  dirs.push(shared);
  const a = await computer(shared);
  test.skip(!(await keepsSecrets(a.app)), 'this system keeps no secrets (no keyring)');
  const tryCall = async (page: Page, m: string, args: unknown[] = []) => page.evaluate(async ([mm, aa]) => (globalThis as unknown as { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } }).rb.call(mm as string, aa as unknown[]), [m, args] as const);
  const call = async <T>(page: Page, m: string, args: unknown[] = []): Promise<T> => {
    const r = await tryCall(page, m, args);
    expect([m, r.ok]).toEqual([m, true]);
    return r.value as T;
  };
  const { workspaceId: ws } = await call<{ workspaceId: string }>(a.page, 'folderGroupCreate', ['Quokka reading group', 'Ada Test']);
  const invitation = await call<string>(a.page, 'folderGroupInvite', [ws, 'member']);
  const b = await computer(shared);
  const asked = await call<{ checkCode: string }>(b.page, 'folderGroupJoin', [invitation, 'Grace Test']);
  await expect(async () => {
    await button(a.page, /Exchange now/).click();
    expect((await call<{ id: string }[]>(a.page, 'folderGroupRequests', [ws])).length).toBe(1);
  }).toPass({ timeout: 60_000 });
  const [request] = await call<{ id: string }[]>(a.page, 'folderGroupRequests', [ws]);
  await call(a.page, 'folderGroupApprove', [ws, request!.id, asked.checkCode]);
  const toReader = await call<string>(a.page, 'folderGroupInvite', [ws, 'reader']);
  const c = await computer(shared);
  const askedC = await call<{ checkCode: string }>(c.page, 'folderGroupJoin', [toReader, 'Lin Test']);
  let requestC: { id: string; name: string } | undefined;
  await expect(async () => {
    await button(a.page, /Exchange now/).click();
    requestC = (await call<{ id: string; name: string }[]>(a.page, 'folderGroupRequests', [ws])).find((q) => q.name === 'Lin Test');
    expect(requestC).toBeDefined();
  }).toPass({ timeout: 60_000 });
  await call(a.page, 'folderGroupApprove', [ws, requestC!.id, askedC.checkCode]);
  await call(a.page, 'folderGroupCreateProject', [ws, 'Caching']);
  await button(a.page, /Exchange now/).click();
  for (const x of [b, c]) {
    await expect(async () => {
      await button(x.page, /Exchange now/).click();
      await expect(x.page.getByRole('listitem', { name: 'Quokka reading group' })).toContainText('Joined', { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
  }
  const to = (page: Page, where: string) => page.getByRole('navigation').getByRole('button', { name: where, exact: true }).click();
  const project = async (page: Page) => {
    await to(page, 'Library');
    await page.getByRole('group', { name: 'Group Quokka reading group' }).getByRole('button', { name: /^Caching/ }).click();
  };
  const closed = async (d: Locator) => { await d.getByRole('button', { name: 'Close' }).last().click(); await expect(d).toBeHidden(); };

  // A, the owner, turns it on in the project's PDF sharing; the option is a record of the group, signed by A.
  await project(a.page);
  await a.page.getByRole('button', { name: 'PDF sharing…' }).click();
  const sharing = a.page.getByRole('dialog', { name: 'PDF sharing in Caching' });
  await sharing.getByRole('button', { name: 'Turn it on…' }).click();
  await sharing.getByRole('button', { name: 'Turn it on for Caching' }).click();
  await expect(sharing.getByText('Internal Research Group Reading is on.')).toBeVisible();
  expect(await violations(a.page)).toEqual([]);
  await closed(sharing);

  // A imports a PDF read through the institution's licence, copies the paper and shares its PDF in the same go.
  const pdf = Buffer.from(syntheticPdf([['Zyxlicensed', 'zyxinternal words on its page.']]));
  const file = path.join(a.dataDir, 'Licensed_in_folder.pdf');
  fs.writeFileSync(file, pdf);
  await to(a.page, 'Library');
  await a.page.getByRole('button', { name: /^All papers/ }).click();
  await a.page.getByRole('button', { name: 'Import', exact: true }).click();
  await a.page.getByRole('menuitem', { name: /Import PDFs/ }).click();
  await a.page.getByTestId('import-input').setInputFiles(file);
  await a.page.getByRole('button', { name: 'Import 1' }).click();
  await a.page.getByRole('checkbox', { name: /^Select Licensed in folder/ }).click();
  await a.page.getByRole('button', { name: 'Share with a group…' }).click();
  const copy = a.page.getByRole('dialog', { name: 'Share 1 paper with a group' });
  await copy.getByLabel(/Project or folder/).selectOption({ label: 'Caching' });
  await copy.getByRole('checkbox', { name: 'Then share their PDFs…' }).check();
  await copy.getByRole('button', { name: 'Copy to the group' }).click();
  const batch = a.page.getByRole('dialog', { name: 'Share PDFs with Caching' });
  await expect(batch).toBeVisible({ timeout: 60_000 });
  await batch.getByRole('combobox', { name: 'Why may these files be passed on?' }).selectOption('institutional-licence');
  await batch.getByRole('listitem', { name: 'Licensed in folder' }).getByRole('checkbox', { name: /published, accepted or a preprint/ }).check();
  await batch.getByRole('checkbox', { name: /passing these files on to the members of Caching is permitted/ }).check();
  await batch.getByRole('checkbox', { name: /authorized user under my institution’s licence/ }).check();
  expect(await violations(a.page)).toEqual([]);
  await batch.getByRole('button', { name: 'Share 1 PDF' }).click();
  const report = a.page.getByRole('dialog', { name: 'PDFs shared with Caching' });
  await expect(report.getByRole('status')).toContainText('1 PDF shared, 0 skipped, 0 failed.', { timeout: 60_000 });
  await expect(report.getByRole('region', { name: 'Shared for internal reading' })).toContainText('Licensed in folder');
  await closed(report);
  // Sealed in the folder, as any file: nothing of it readable there.
  expect(filesOf(shared).filter((f) => { const x = fs.readFileSync(f); return x.includes(Buffer.from('zyxinternal')) || x.includes(Buffer.from('%PDF')); })).toEqual([]);
  await to(a.page, 'Sync and storage');
  await button(a.page, /Exchange now/).click();

  // B: the paper and its file arrive; for internal reading, read here, no Save a copy, and the core refuses one.
  await to(b.page, 'Sync and storage');
  let paperId = '';
  await expect(async () => {
    await button(b.page, /Exchange now/).click();
    const view = await call<{ papers: { id: string; title?: string }[] }>(b.page, 'groupLibrary', [ws]);
    paperId = view.papers.find((p) => p.title === 'Licensed in folder')?.id ?? '';
    expect(paperId).not.toBe('');
    expect((await call<{ versions: unknown[] }>(b.page, 'groupVersions', [ws, paperId, true])).versions).toHaveLength(1);
  }).toPass({ timeout: 60_000 });
  const files = async (page: Page) => {
    await project(page);
    await page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: /^Select Licensed in folder/ }).click();
    await page.getByRole('button', { name: 'Files…' }).click();
    return page.getByRole('dialog', { name: /^Files of/ });
  };
  const his = await files(b.page);
  const row = his.getByRole('listitem', { name: 'Licensed_in_folder.pdf' });
  await expect(row).toContainText('For internal reading in the project only: it is read in ResearchBase, not saved or printed outside it.');
  await expect(row).toContainText('shared by Ada Test, for internal reading');
  await expect(row.getByRole('button', { name: 'Save a copy…' })).toHaveCount(0);
  expect(await violations(b.page)).toEqual([]);
  const { versions } = await call<{ versions: { id: string }[] }>(b.page, 'groupVersions', [ws, paperId, true]);
  const refused = await tryCall(b.page, 'groupSaveVersion', [ws, paperId, versions[0]!.id]);
  expect(refused).toMatchObject({ ok: false, error: { message: expect.stringMatching(/internal reading in its project only/) } });
  await row.getByRole('button', { name: /^(Download and read|Read) Licensed_in_folder\.pdf$/ }).click();
  const first = b.page.locator('[data-pdf-page="1"]');
  await expect(first).toHaveAttribute('data-state', 'drawn', { timeout: 30_000 });
  await expect(first).toContainText('zyxinternal words');

  // C, a reader on a third computer, is given it too by the folder, and may not save it either.
  await to(c.page, 'Sync and storage');
  await expect(async () => {
    await button(c.page, /Exchange now/).click();
    expect((await call<{ versions: unknown[] }>(c.page, 'groupVersions', [ws, paperId, true])).versions).toHaveLength(1);
  }).toPass({ timeout: 60_000 });
  expect(await tryCall(c.page, 'groupSaveVersion', [ws, paperId, versions[0]!.id])).toMatchObject({ ok: false, error: { message: expect.stringMatching(/internal reading in its project only/) } });

  // A turns it off: B and C, after their next exchange, have no file of it to open; the grant stays in the record.
  await project(a.page);
  await a.page.getByRole('button', { name: 'PDF sharing…' }).click();
  const again = a.page.getByRole('dialog', { name: 'PDF sharing in Caching' });
  await again.getByRole('button', { name: 'Turn it off' }).click();
  await expect(again.getByText(/Internal Research Group Reading is off\./)).toBeVisible();
  await closed(again);
  await to(a.page, 'Sync and storage');
  await button(a.page, /Exchange now/).click();
  for (const x of [b, c]) {
    await to(x.page, 'Sync and storage');
    await expect(async () => {
      await button(x.page, /Exchange now/).click();
      expect((await call<{ versions: unknown[] }>(x.page, 'groupVersions', [ws, paperId, true])).versions).toEqual([]);
    }).toPass({ timeout: 60_000 });
  }
});
