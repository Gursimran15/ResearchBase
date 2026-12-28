/// <reference types="node" />
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { core, freshStart, goArea } from '../e2e/helpers';

const OUT = path.join('test-results', 'walkthrough');
type Obs = { step: string; ok: boolean; notes: string[]; error?: string; shots: string[] };
const log: Obs[] = [];
let shotNo = 0;

async function step(page: Page, name: string, fn: (note: (s: string) => void, shot: (label: string) => Promise<void>) => Promise<void>) {
  const o: Obs = { step: name, ok: true, notes: [], shots: [] };
  const shot = async (label: string) => {
    const file = `${String(++shotNo).padStart(2, '0')}-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
    await page.screenshot({ path: path.join(OUT, file) });
    o.shots.push(file);
  };
  try { await fn((s) => o.notes.push(s), shot); }
  catch (e) { o.ok = false; o.error = String((e as Error).message).split('\n').slice(0, 4).join(' | '); await shot(`${name}-failure`).catch(() => undefined); }
  log.push(o);
  // Close stray dialogs so one failure cannot block the next step.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape').catch(() => undefined);
}
const persona = (page: Page, id: string) => page.locator('#persona-select').selectOption(id);
const banner = (page: Page) => page.getByRole('region', { name: 'Prototype notice' });
const main = (page: Page) => page.getByRole('main');
const snap = <T,>(page: Page) => core<T>(page, 'getSnapshot');

test.beforeAll(() => { fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true }); });
test.afterAll(() => { fs.writeFileSync(path.join(OUT, 'observations.json'), JSON.stringify(log, null, 2)); });

test('prototype walkthrough (Run 2 section 5)', async ({ page }) => {
  const external: string[] = [];
  const consoleErrors: string[] = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', 'localhost'].includes(u.hostname) && u.protocol !== 'data:' && u.protocol !== 'blob:') external.push(r.url()); });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  await freshStart(page);

  await step(page, 'home', async (note, shot) => {
    await goArea(page, 'Home'); await shot('home');
    note('Home text: ' + (await main(page).innerText()).slice(0, 300).replace(/\s+/g, ' '));
  });

  await step(page, 'library browsing, search and sorting', async (note, shot) => {
    await goArea(page, 'Library'); await shot('library');
    const grid = page.getByRole('grid', { name: 'Papers' });
    const rows = await grid.getByRole('row').count();
    note(`rows incl. header: ${rows}`);
    const headers = await grid.getByRole('columnheader').allInnerTexts();
    note('columns: ' + headers.join(' | '));
    await page.getByRole('searchbox', { name: 'Search library' }).fill('cache');
    note(`rows after search "cache": ${await grid.getByRole('row').count()}`);
    await shot('library-search');
    await page.getByRole('searchbox', { name: 'Search library' }).fill('');
    const sortable = grid.getByRole('columnheader').filter({ hasText: /Year/ }).first();
    if (await sortable.count()) {
      const before = (await grid.getByRole('row').nth(1).innerText()).slice(0, 60);
      await sortable.click(); await sortable.click();
      const after = (await grid.getByRole('row').nth(1).innerText()).slice(0, 60);
      note(`sort by year: first row before "${before.replace(/\s+/g, ' ')}" after "${after.replace(/\s+/g, ' ')}"; aria-sort=${await sortable.getAttribute('aria-sort')}`);
    } else note('no Year column header found');
    await shot('library-sorted');
  });

  await step(page, 'multiple-paper selection and citation export', async (note, shot) => {
    await goArea(page, 'Library');
    const rows = page.getByRole('grid', { name: 'Papers' }).getByRole('row');
    for (const i of [1, 2, 3]) await rows.nth(i).getByRole('checkbox').check();
    note('selection text: ' + (await page.getByText(/selected/).first().innerText()));
    await shot('library-multiselect');
    await page.getByRole('button', { name: /^Export/ }).first().click();
    const d = page.getByRole('dialog');
    note('export dialog: ' + (await d.innerText()).slice(0, 400).replace(/\s+/g, ' '));
    await shot('export-dialog');
    for (const fmt of ['BibLaTeX', 'TeX']) {
      const tab = d.getByRole('radio', { name: new RegExp(fmt) }).or(d.getByRole('tab', { name: new RegExp(fmt) })).or(d.getByRole('button', { name: new RegExp(`^${fmt}`) })).first();
      if (await tab.count()) { await tab.click(); note(`${fmt}: ` + (await d.locator('pre, textarea').first().innerText()).slice(0, 160).replace(/\s+/g, ' ')); }
      else note(`no ${fmt} control`);
    }
    await shot('export-tex');
  });

  await step(page, 'project creation, organization and nested collections', async (note, shot) => {
    await goArea(page, 'Projects'); await shot('projects');
    const newBtn = main(page).getByRole('button', { name: /New project/ }).first();
    await newBtn.click();
    const d = page.getByRole('dialog');
    await shot('new-project-dialog');
    await d.getByRole('textbox').first().fill('Walkthrough project');
    await d.getByRole('button', { name: /Create/ }).last().click();
    await expect(main(page)).toContainText('Walkthrough project');
    const s = await snap<{ projects: { id: string; name: string }[] }>(page);
    const p = s.projects.find((x) => x.name === 'Walkthrough project')!;
    const c1 = await core<string>(page, 'createCollection', p.id, null, 'Methods');
    await core(page, 'createCollection', p.id, c1, 'Sampling');
    note('created project and nested collection Methods/Sampling through the core (UI control for nesting looked for below)');
    await main(page).getByText('Walkthrough project').first().click();
    await shot('project-workspace');
    note('project sections: ' + (await page.getByRole('tab').allInnerTexts()).join(' | '));
    note('nested collection visible: ' + (await page.getByText('Sampling').count()));
  });

  await step(page, 'zotero import demonstration', async (note, shot) => {
    await goArea(page, 'Library');
    await page.getByRole('button', { name: /^Import/ }).first().click();
    await shot('import-menu');
    const z = page.getByRole('button', { name: /Zotero/ }).or(page.getByRole('menuitem', { name: /Zotero/ })).or(page.getByRole('tab', { name: /Zotero/ })).first();
    await z.click();
    await shot('zotero-dialog');
    note('zotero dialog: ' + (await page.getByRole('dialog').last().innerText()).slice(0, 500).replace(/\s+/g, ' '));
  });

  await step(page, 'paper opening and all three guided passes', async (note, shot) => {
    await goArea(page, 'Home');
    await page.getByRole('button', { name: /Resume/ }).nth(1).click();
    await expect(page.locator('.doc-page').first()).toBeVisible();
    await shot('reader-default');
    const box = await page.locator('.doc-page').first().boundingBox();
    note(`document page width ${Math.round(box?.width ?? 0)} px of 1440 window`);
    for (const mode of ['pass1', 'pass2', 'pass3', 'review']) {
      const sel = page.locator('select.mode-select');
      const options = await sel.locator('option').allInnerTexts();
      if (mode === 'pass1') note('modes: ' + options.join(' | '));
      const value = await sel.locator('option').evaluateAll((os, m) => (os as HTMLOptionElement[]).map((o) => o.value).find((v) => v.startsWith(m)) ?? '', mode);
      if (!value) { note(`no mode ${mode}`); continue; }
      await sel.selectOption(value);
      await page.waitForTimeout(300);
      const b = await page.locator('.doc-page').first().boundingBox();
      note(`${value}: document width ${Math.round(b?.width ?? 0)} px; side panel text: ` + (await page.locator('aside').last().innerText()).slice(0, 160).replace(/\s+/g, ' '));
      await shot(`reader-${value}`);
    }
  });

  await step(page, 'contextual annotation interactions', async (note, shot) => {
    const para = page.locator('.doc-page p').first();
    await para.click({ clickCount: 3 });
    await page.waitForTimeout(300);
    await shot('selection-toolbar');
    const toolbar = page.getByRole('toolbar').first();
    note('selection toolbar: ' + ((await toolbar.count()) ? (await toolbar.innerText()).replace(/\s+/g, ' ') : 'none'));
    const hl = toolbar.getByRole('button').first();
    if (await hl.count()) { await hl.click(); await page.waitForTimeout(300); await shot('after-annotation'); }
    const s = await snap<{ annotations?: unknown[] }>(page);
    note('annotations in state: ' + (Array.isArray(s.annotations) ? s.annotations.length : 'n/a'));
    await page.keyboard.press('r'); await page.waitForTimeout(200); await shot('region-tool');
    note('region tool active indicator: ' + (await page.getByText(/region/i).count()));
  });

  await step(page, 'focus mode and panels', async (note, shot) => {
    const focus = page.getByRole('button', { name: /Focus/ }).first();
    if (await focus.count()) { await focus.click(); await page.waitForTimeout(300); await shot('focus-mode');
      const b = await page.locator('.doc-page').first().boundingBox(); note(`focus mode document width ${Math.round(b?.width ?? 0)} px`);
      note('main navigation visible in focus: ' + (await page.getByRole('complementary', { name: 'Main areas' }).isVisible()));
      await focus.click().catch(() => undefined);
    } else note('no Focus control');
    note('buttons in reader header: ' + (await page.locator('header button, .reader-toolbar button').allInnerTexts()).slice(0, 30).join(' | ').replace(/\s+/g, ' '));
  });

  await step(page, 'graph exploration, discovery and import of selected papers', async (note, shot) => {
    await goArea(page, 'Discover'); await shot('discover');
    note('discover text: ' + (await main(page).innerText()).slice(0, 400).replace(/\s+/g, ' '));
    const run = main(page).getByRole('button', { name: /Find|Discover|Search|Explore/ }).first();
    if (await run.count()) {
      await run.click();
      const confirm = page.getByRole('dialog', { name: /Send this request/ });
      if (await confirm.isVisible().catch(() => false)) { await shot('discover-consent'); note('consent dialog shown before the first provider request'); await confirm.getByRole('button', { name: /Send and search/ }).click(); }
      await page.waitForTimeout(800); await shot('discover-results');
    }
    const boxes = main(page).getByRole('checkbox');
    const n = await boxes.count(); note(`result checkboxes: ${n}`);
    if (n >= 2) { await boxes.nth(0).check(); await boxes.nth(1).check();
      const imp = main(page).getByRole('button', { name: /Import/ }).first();
      if (await imp.count()) { await imp.click(); await page.waitForTimeout(300); await shot('discover-import'); note('after import: ' + (await page.getByRole('dialog').count() ? (await page.getByRole('dialog').last().innerText()).slice(0, 300).replace(/\s+/g, ' ') : 'no dialog')); } }
    await goArea(page, 'Projects');
    await main(page).getByText('Adaptive Edge Caching').first().click();
    await page.getByRole('tab', { name: /^Graph/ }).or(page.getByRole('button', { name: /^Graph/ })).first().click();
    await page.waitForTimeout(500); await shot('project-graph');
    note(`graph nodes: ${await page.locator('[data-node-id], .graph-node, circle').count()}`);
  });

  await step(page, 'wiki editing and backlinks', async (note, shot) => {
    await goArea(page, 'Wiki'); await shot('wiki');
    await main(page).locator('button.wikilink').first().click();
    await page.waitForTimeout(300); await shot('wiki-page');
    note('wiki page text: ' + (await main(page).innerText()).slice(0, 300).replace(/\s+/g, ' '));
    note('backlinks section: ' + (await page.getByText(/Backlinks|Linked from|Links here/i).count()));
  });

  await step(page, 'research idea management', async (note, shot) => {
    await goArea(page, 'Ideas'); await shot('ideas');
    note('ideas text: ' + (await main(page).innerText()).slice(0, 400).replace(/\s+/g, ' '));
    const first = main(page).getByRole('button').filter({ hasText: /./ }).nth(3);
    await first.click().catch(() => undefined); await page.waitForTimeout(300); await shot('idea-open');
  });

  await step(page, 'sharing attachments', async (note, shot) => {
    await goArea(page, 'Library');
    await page.getByRole('searchbox', { name: 'Search library' }).fill('Compact Frequency');
    await page.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1).click();
    await shot('paper-details');
    await page.getByRole('button', { name: /Share file/ }).first().click();
    await shot('share-dialog');
    note('share dialog: ' + (await page.getByRole('dialog').innerText()).slice(0, 600).replace(/\s+/g, ' '));
  });

  await step(page, 'switching simulated users', async (note, shot) => {
    await goArea(page, 'Library'); await page.getByRole('searchbox', { name: 'Search library' }).fill('');
    for (const id of ['m-ben', 'm-chandra', 'm-ada']) {
      await persona(page, id);
      await core(page, 'updateSettings', { onboarded: true });
      await goArea(page, 'Library'); await page.waitForTimeout(200);
      note(`${id}: library rows ${await page.getByRole('grid', { name: 'Papers' }).getByRole('row').count().catch(() => -1)}`);
      await shot(`persona-${id}`);
    }
  });

  await step(page, 'synchronization interface and residency settings', async (note, shot) => {
    await goArea(page, 'Sync and storage'); await shot('sync');
    note('sync text: ' + (await main(page).innerText()).slice(0, 900).replace(/\s+/g, ' '));
    const opts = await page.locator('select').evaluateAll((ss) => (ss as HTMLSelectElement[]).map((s) => [...s.options].map((o) => o.text).join('/')));
    note('select options on sync screen: ' + opts.join(' || '));
  });

  await step(page, 'offline synchronization, concurrent editing and conflict resolution', async (note, shot) => {
    await banner(page).getByRole('button', { name: 'Online' }).click();
    await goArea(page, 'Wiki');
    await main(page).locator('button.wikilink', { hasText: 'Cache admission control' }).click();
    const editor = page.locator('textarea.md-editor');
    if (!(await editor.isVisible())) await page.getByRole('radio', { name: 'Source' }).or(page.getByRole('button', { name: 'Source' })).first().click();
    await editor.click(); await editor.press('End'); await editor.pressSequentially('\nWalkthrough offline edit.'); await editor.press('Control+s');
    await shot('offline-edit');
    await goArea(page, 'Sync and storage');
    await page.getByRole('button', { name: /Simulate a remote edit/ }).click();
    await banner(page).getByRole('button', { name: 'Offline' }).click();
    await page.waitForTimeout(500); await shot('conflict');
    note('conflict card: ' + (await page.getByRole('button', { name: /Keep both/ }).count()));
    await page.getByRole('button', { name: /Keep both/ }).first().click();
    await shot('conflict-resolved');
  });

  await step(page, 'revocation', async (note, shot) => {
    await persona(page, 'm-chandra'); await core(page, 'updateSettings', { onboarded: true });
    await goArea(page, 'Settings'); await page.getByRole('button', { name: 'Devices' }).first().click();
    await shot('devices');
    const row = page.getByRole('table', { name: 'Devices' }).getByRole('row').filter({ hasText: /Ben/ }).filter({ hasText: /new laptop/i }).first();
    await row.getByRole('button', { name: /Revoke/ }).click();
    const confirm = page.getByRole('dialog');
    if (await confirm.isVisible().catch(() => false)) { await shot('revoke-confirm'); note('confirm: ' + (await confirm.innerText()).slice(0, 400).replace(/\s+/g, ' ')); await confirm.getByRole('button', { name: /Revoke/ }).last().click(); }
    await persona(page, 'm-ben'); await core(page, 'updateSettings', { onboarded: true }); await core(page, 'syncNow');
    await goArea(page, 'Sync and storage'); await shot('revoked-ben');
    note('Ben after revocation: ' + (await main(page).innerText()).slice(0, 500).replace(/\s+/g, ' '));
    await persona(page, 'm-ada'); await core(page, 'updateSettings', { onboarded: true });
  });

  await step(page, 'backup and recovery', async (note, shot) => {
    await goArea(page, 'Settings');
    const b = page.getByRole('button', { name: /Backup|Back up/ }).first();
    if (await b.count()) { await b.click(); await page.waitForTimeout(300); }
    await shot('settings-backup');
    note('backup text: ' + ((await page.getByText(/backup/i).allInnerTexts()).slice(0, 6).join(' | ').replace(/\s+/g, ' ')));
  });

  await step(page, 'command palette, shortcuts, themes and density', async (note, shot) => {
    await page.keyboard.press('Control+k'); await shot('palette');
    note('palette: ' + (await page.getByRole('dialog').innerText()).slice(0, 300).replace(/\s+/g, ' '));
    await page.keyboard.press('Escape');
    await page.locator('body').press('?'); await shot('shortcuts'); await page.keyboard.press('Escape');
    await core(page, 'updateSettings', { theme: 'dark' }); await goArea(page, 'Library'); await shot('library-dark');
    const s = await snap<{ settings: Record<string, unknown> }>(page);
    note('settings keys: ' + Object.keys(s.settings).join(', '));
    await core(page, 'updateSettings', { theme: 'light' });
  });

  await step(page, 'window sizes', async (note, shot) => {
    for (const [w, h] of [[1024, 700], [1280, 800], [1920, 1080]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await goArea(page, 'Library'); await page.waitForTimeout(200);
      const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth - window.innerWidth }));
      note(`${w}x${h}: horizontal overflow ${overflow.doc} px`);
      await shot(`library-${w}`);
      await goArea(page, 'Home'); await page.getByRole('button', { name: /Resume/ }).nth(1).click(); await page.waitForTimeout(200);
      const box = await page.locator('.doc-page').first().boundingBox();
      note(`${w}x${h}: reader document width ${Math.round(box?.width ?? 0)} px (${Math.round(100 * (box?.width ?? 0) / w)} % of window)`);
      await shot(`reader-${w}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  log.push({ step: 'network and console', ok: external.length === 0, notes: [`external requests: ${external.length}`, `console errors: ${consoleErrors.length}`, ...consoleErrors.slice(0, 10)], shots: [] });
});
