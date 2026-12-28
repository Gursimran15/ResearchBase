import { expect, test, type Page } from '@playwright/test';
import { core, freshStart, goArea } from './helpers';

/**
 * The prototype acceptance walk-through from the Phase 0 review (P1-1):
 * shared access, the guided reader's Pass 2 lock, rights-aware sharing,
 * offline conflict, revocation, bibliography export and keyboard use.
 * Runs against the demo build in the installed Microsoft Edge.
 */

const persona = (page: Page, id: string) => page.locator('#persona-select').selectOption(id);
const banner = (page: Page) => page.getByRole('region', { name: 'Prototype notice' });

test.beforeEach(async ({ page }) => {
  // The prototype must never talk to the network beyond the local preview server.
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && u.protocol !== 'data:') throw new Error(`External request: ${r.url()}`);
  });
});

test('first start offers local use first and can be completed', async ({ page }) => {
  await freshStart(page, { onboarded: false });
  await persona(page, 'm-ben');
  const dialog = page.getByRole('dialog', { name: /Welcome to ResearchBase/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Continue locally');
  await expect(dialog).toContainText(/Never required for a group/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(banner(page)).toContainText('Synthetic demo');
  await expect(banner(page)).toContainText('no files uploaded');
});

test('journey 1: guided reading hides AI on unread pieces in Pass 2 until marked read', async ({ page }) => {
  await freshStart(page);
  await page.getByRole('button', { name: /Resume/ }).nth(1).click();
  await expect(page.locator('.doc-page').first()).toContainText('Lattice');
  await page.locator('select.mode-select').selectOption('pass2');
  // Jump to a piece that is still unread.
  const outline = page.locator('.outline-item');
  const unread = outline.filter({ hasText: '§3' }).first();
  await unread.click();
  await expect(page.getByText(/Mark this section as read first/).first()).toBeVisible();
  await page.getByRole('button', { name: /^Mark §3 Design as read/ }).click();
  await expect(page.getByRole('button', { name: /Ask me a question/ })).toBeVisible();
  expect(await core<Record<string, string>>(page, 'getSnapshot').then((s) => (s as unknown as { works: { work: { id: string }; reader: { pieces: Record<string, string> } }[] }).works.find((w) => w.work.id === 'w-lattice')!.reader.pieces['lat-s3'])).toBe('read');
  // Setting it back hides the AI content again.
  await page.getByRole('button', { name: /Set back to unread/ }).click();
  await expect(page.getByText(/Mark this section as read first/).first()).toBeVisible();
  await expect(page.getByText(/Guided reading follows S\. Keshav and Yashar Ganjali/)).toBeVisible();
});

test('journey 2: a new member opens the exact shared PDF without re-importing, and cannot see restricted work', async ({ page }) => {
  await freshStart(page);
  await persona(page, 'm-ben');
  await core(page, 'completeOnboarding', 'join');
  await goArea(page, 'Shared with me');
  const main = page.getByRole('main');
  await expect(main).toContainText('Adaptive Edge Caching');
  await expect(main).not.toContainText('Proposal: cache-aware routing (2027)');
  await goArea(page, 'Projects');
  await expect(page.getByRole('main')).not.toContainText('Proposal: cache-aware routing');
  await goArea(page, 'Shared with me');
  await main.getByRole('button', { name: /^Open Lattice/ }).first().click();
  await expect(page.locator('.doc-page').first()).toContainText('Lattice');
  // The version shown is the camera-ready one shared with the project, opened on demand.
  await expect(page.getByRole('main')).toContainText(/v2|camera-ready/);
});

test('journey 3: unknown rights share a link only; an open licence uploads the file', async ({ page }) => {
  await freshStart(page);
  await goArea(page, 'Library');
  await page.getByRole('searchbox', { name: 'Search library' }).fill('Compact Frequency');
  await page.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1).click();
  await page.getByRole('button', { name: /Share file/ }).first().click();
  const dialog = page.getByRole('dialog');
  // Unknown rights are the default: no bytes leave the computer.
  await expect(dialog.getByRole('radio', { name: /I don’t know/ })).toBeChecked();
  const decision = dialog.getByTestId('share-decision');
  await expect(decision).toContainText('Only metadata and the source link will be shared');
  await dialog.getByRole('radio', { name: /Publisher restricts/ }).check();
  await expect(decision).toContainText('Only metadata and the source link will be shared');
  await dialog.getByRole('radio', { name: /Open licence/ }).check();
  await dialog.getByRole('textbox', { name: 'Licence or permission record' }).fill('CC BY 4.0');
  // D-46: the uploader confirms before any byte leaves the computer.
  await expect(decision).toContainText('The file can be shared once you confirm');
  await expect(dialog.getByRole('button', { name: 'Confirm to share the file' })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /I confirm that passing this file on/ }).check();
  await expect(decision).toContainText('The file will be uploaded and shared');
  await dialog.getByRole('button', { name: 'Share file' }).click();
  const result = page.getByRole('dialog', { name: 'Sharing result' });
  await expect(result).toContainText('Upload started');
  await result.getByRole('button', { name: 'Show transfer in Sync' }).click();
  await expect(page.getByRole('main')).toContainText(/upload/i);
});

test('journey 4: an offline edit that meets a remote edit becomes a conflict the researcher resolves', async ({ page }) => {
  await freshStart(page);
  await banner(page).getByRole('button', { name: 'Online' }).click();
  await expect(banner(page).getByRole('button', { name: 'Offline' })).toBeVisible();
  await goArea(page, 'Wiki');
  await page.getByRole('main').locator('button.wikilink', { hasText: 'Cache admission control' }).click();
  const editor = page.locator('textarea.md-editor');
  if (!(await editor.isVisible())) await page.getByRole('radio', { name: 'Source' }).or(page.getByRole('button', { name: 'Source' })).first().click();
  await editor.click();
  await editor.press('End');
  await editor.pressSequentially('\nAn offline thought.');
  await editor.press('Control+s');
  // A second save while still offline must not hide the coming conflict (review P1-01).
  await editor.pressSequentially(' And a second one.');
  await editor.press('Control+s');
  await expect(page.getByText(/Queued/).first()).toBeVisible();
  await goArea(page, 'Sync and storage');
  await page.getByRole('button', { name: /Simulate a remote edit/ }).click();
  await banner(page).getByRole('button', { name: 'Offline' }).click();
  const conflicts = page.locator('section, div').filter({ has: page.getByRole('button', { name: /Keep both/ }) }).first();
  await expect(conflicts).toBeVisible();
  await page.getByRole('button', { name: /Keep both/ }).first().click();
  await expect(page.getByRole('button', { name: /Keep both/ })).toHaveCount(0);
});

test('journey 5: a revoked device locks shared content at next contact and keeps personal work', async ({ page }) => {
  await freshStart(page);
  await persona(page, 'm-chandra');
  await core(page, 'updateSettings', { onboarded: true });
  await goArea(page, 'Settings');
  await page.getByRole('button', { name: 'Devices' }).first().click();
  const row = page.getByRole('table', { name: 'Devices' }).getByRole('row').filter({ hasText: /Ben/ }).filter({ hasText: /new laptop/i }).first();
  await row.getByRole('button', { name: /Revoke/ }).click();
  const confirm = page.getByRole('dialog');
  if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: /Revoke/ }).last().click();
  await persona(page, 'm-ben');
  await core(page, 'updateSettings', { onboarded: true });
  await core(page, 'syncNow');
  await goArea(page, 'Sync and storage');
  await expect(page.getByRole('main')).toContainText(/ended/i);
  await expect(page.getByRole('main')).toContainText(/cannot be recalled/i);
});

test('journey 6: export a selection as BibTeX with stable keys', async ({ page }) => {
  await freshStart(page);
  await goArea(page, 'Library');
  const rows = page.getByRole('grid', { name: 'Papers' }).getByRole('row');
  await rows.nth(1).getByRole('checkbox').check();
  await rows.nth(2).getByRole('checkbox').check();
  await expect(page.getByText('2 selected')).toBeVisible();
  await page.getByRole('button', { name: /^Export/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('pre, textarea').first()).toContainText('@');
  await expect(dialog).toContainText(/Keys are stable/);
});

test('keyboard: command palette, shortcuts sheet and tab switching', async ({ page }) => {
  await freshStart(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog');
  await expect(palette).toBeVisible();
  await page.keyboard.type('Library');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tablist', { name: 'Open tabs' })).toContainText('Library');
  await goArea(page, 'Home');
  await page.locator('body').press('Control+2');
  await expect(page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: /^Library/ })).toHaveAttribute('aria-current', 'page');
  await page.locator('body').press('?');
  await expect(page.getByRole('dialog')).toContainText(/shortcut/i);
});

test('state survives a reload and reset restores the synthetic start', async ({ page }) => {
  await freshStart(page);
  await core(page, 'createProject', { workspaceId: 'ws-personal-ada', name: 'Reload check', description: '', visibility: 'private' });
  await page.reload();
  await goArea(page, 'Projects');
  await expect(page.getByRole('main')).toContainText('Reload check');
  await banner(page).getByRole('button', { name: /Reset demo/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Reset/ }).last().click();
  await goArea(page, 'Projects');
  await expect(page.getByRole('main')).not.toContainText('Reload check');
});

test('journey 7: a PDF from the personal library is shared with the group and the second member opens that exact file in the reader', async ({ page }) => {
  await freshStart(page);
  // Copy the personal Lattice paper (with its local PDF) into the caching project.
  await core(page, 'addToProject', ['wp-lattice'], 'p-cache', null);
  const ids = await page.evaluate(() => {
    const s = (window as unknown as { __rbCore: { getSnapshot: () => { works: { work: { id: string; workspaceId: string; importedFrom: string } ; versions: { version: { id: string } }[] }[] } } }).__rbCore.getSnapshot();
    const w = s.works.find((x) => x.work.workspaceId === 'ws-lab' && x.work.importedFrom === 'shared')!;
    return { workId: w.work.id, versionId: w.versions[0]!.version.id };
  });
  await goArea(page, 'Library');
  await page.getByRole('searchbox', { name: 'Search library' }).fill('Lattice');
  const grid = page.getByRole('grid', { name: 'Papers' });
  const rows = grid.getByRole('row');
  const n = await rows.count();
  // Pick the group copy: the row whose details offer "Share file".
  let shared = false;
  for (let i = 1; i < n && !shared; i++) {
    await rows.nth(i).click();
    // The details panel appears a moment after the first selection (W-I03); wait for it before looking inside.
    await expect(page.getByRole('complementary', { name: 'Paper details' })).toBeVisible();
    const share = page.getByRole('button', { name: /^Share file$/ });
    if (await share.isVisible().catch(() => false)) {
      await share.click();
      const dialog = page.getByRole('dialog');
      const fileSelect = dialog.getByRole('combobox').first();
      if (await fileSelect.isVisible().catch(() => false)) await fileSelect.selectOption(ids.versionId).catch(() => undefined);
      if ((await dialog.getByText(/This file is not on this computer/).count()) > 0) continue;
      await dialog.getByRole('radio', { name: /Open licence/ }).check();
      await dialog.getByRole('textbox', { name: 'Licence or permission record' }).fill('CC BY 4.0');
      await dialog.getByRole('checkbox', { name: /I confirm that passing this file on/ }).check();
      await dialog.getByRole('button', { name: 'Share file' }).click();
      const result = page.getByRole('dialog', { name: 'Sharing result' });
      if ((await result.getByText('Upload started').count()) === 0) {
        await result.getByRole('button', { name: 'Done' }).click();
        continue;
      }
      await result.getByRole('button', { name: 'Done' }).click();
      shared = true;
    }
  }
  expect(shared).toBe(true);
  // Wait for the simulated verified upload.
  await expect
    .poll(async () => page.evaluate((v) => (window as unknown as { __rbCore: { getSnapshot: () => { sync: { transfers: { versionId: string; state: string }[] } } } }).__rbCore.getSnapshot().sync.transfers.find((t) => t.versionId === v)?.state, ids.versionId), { timeout: 20_000 })
    .toBe('done');
  await persona(page, 'm-ben');
  await core(page, 'completeOnboarding', 'join');
  const ben = await page.evaluate((w) => (window as unknown as { __rbCore: { getSnapshot: () => { works: { work: { id: string }; versions: { version: { id: string }; fileAvailable: boolean }[] }[] } } }).__rbCore.getSnapshot().works.find((x) => x.work.id === w)!.versions.map((v) => [v.version.id, v.fileAvailable]), ids.workId);
  expect(ben).toEqual([[ids.versionId, true]]);
  // Ben opens that copy in the reader and reads its pages (review R2-04).
  await goArea(page, 'Library');
  await page.getByRole('searchbox', { name: 'Search library' }).fill('Lattice');
  await page.locator(`[data-id="${ids.workId}"]`).click();
  await page.getByRole('button', { name: /^Open$/ }).first().click();
  await expect(page.locator('.doc-page').first()).toContainText('Lattice');
  await expect(page.getByRole('main')).not.toContainText('no page text');
});

test('AI off removes AI suggestions from graphs as well as from the reader', async ({ page }) => {
  await freshStart(page);
  await core(page, 'updateSettings', { aiEnabled: false });
  await goArea(page, 'Projects');
  await page.getByRole('main').getByText('Adaptive Edge Caching').first().click();
  await page.getByRole('tab', { name: /^Graph/ }).or(page.getByRole('button', { name: /^Graph/ })).first().click();
  await expect(page.locator('[data-edge-kind="ai-suggested"]')).toHaveCount(0);
  await expect(page.getByText('AI suggestions (pending)')).toHaveCount(0);
});
