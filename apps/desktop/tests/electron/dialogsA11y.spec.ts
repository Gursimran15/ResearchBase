/// <reference types="node" />
// Accessibility of what ux.spec.ts and sizes.spec.ts do not open (REQ-UX-03, TC-UX-03): every section of Settings and
// the dialogs a person meets on this computer alone, in both themes, with no serious or critical axe-core violation
// (WCAG 2.1 A and AA), and a tour under way. Nothing here reaches the network or a service: the Zotero import (which would ask
// localhost:23119) and the online lookups are left out; the group dialogs that need a server are in groups.spec.ts.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { axeViolations, launch, removeDir, tempData } from './launch';

let dataDir: string;
let app: ElectronApplication;
let page: Page;
test.beforeEach(async () => {
  dataDir = tempData();
  // Shown: axe's colour checks need painted pixels (ux.spec.ts).
  ({ app, page } = await launch(dataDir, { RB_HIDDEN: '0' }));
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

const SECTIONS = ['Appearance', 'AI and privacy', 'Members and permissions', 'Devices', 'Zotero and Microsoft', 'Discovery services', 'Backup and restore', 'Updates', 'Diagnostics', 'About'];

test('every Settings section and the dialogs of one computer, in light and dark, have no serious accessibility violation', async () => {
  test.setTimeout(300_000);
  const problems: string[] = [];
  const check = async (label: string) => { problems.push(...(await axeViolations(page)).map((v) => `${label}: ${v}`)); };
  const main = page.getByRole('main');
  const goTo = async (name: string) => {
    await page.keyboard.press('ControlOrMeta+K');
    await page.keyboard.type(`Go to ${name}`);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
  };
  const closeDialog = async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };

  // The first start.
  await expect(page.getByRole('dialog', { name: /Welcome to ResearchBase/ })).toBeVisible();
  await check('welcome');
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
  await page.getByRole('button', { name: 'Look at an example' }).click();
  await expect(page.getByText('The example is here')).toBeVisible({ timeout: 60_000 });

  const dialogs: [string, () => Promise<void>][] = [
    ['command palette', async () => { await page.keyboard.press('ControlOrMeta+K'); await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible(); }],
    ['keyboard shortcuts', async () => { await goTo('Library'); await main.click({ position: { x: 5, y: 5 } }); await page.keyboard.press('?'); await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible(); }],
    ...([['import PDFs', /^Import PDFs/, 'Import PDFs'], ['import a folder', /^Import a folder/, 'Import a folder'], ['import references', /^Import references/, 'Import references'], ['add by identifier', /^Add by DOI or arXiv ID/, 'Add by DOI or arXiv ID']] as const)
      .map(([label, item, title]): [string, () => Promise<void>] => [label, async () => {
        await goTo('Library');
        await main.getByRole('button', { name: 'Import', exact: true }).click();
        await page.getByRole('menuitem', { name: item }).click();
        await expect(page.getByRole('dialog', { name: title })).toBeVisible();
      }]),
    ['new wiki page', async () => { await goTo('Wiki'); await main.getByRole('button', { name: 'New page' }).first().click(); await expect(page.getByRole('dialog', { name: 'New wiki page' })).toBeVisible(); }],
    ['tours', async () => { await goTo('Help'); await main.getByRole('button', { name: 'Tours', exact: true }).click(); await expect(page.getByRole('dialog', { name: 'Tours' })).toBeVisible(); }],
    ['export everything', async () => { await goTo('Settings'); await main.getByRole('button', { name: 'Backup and restore' }).click(); await main.getByRole('button', { name: 'Export everything…' }).click(); await expect(page.getByRole('dialog', { name: 'Export everything' })).toBeVisible(); }],
    ['join a group', async () => { await goTo('Sync and storage'); await main.getByRole('button', { name: 'Join with an invitation' }).click(); await expect(page.getByRole('dialog', { name: 'Join a group' })).toBeVisible(); }],
  ];

  for (const theme of ['Light', 'Dark']) {
    await goTo('Settings');
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme }).click();
    for (const s of SECTIONS) {
      await main.getByRole('button', { name: s, exact: true }).click();
      await check(`${theme} Settings › ${s}`);
    }
    for (const [label, open] of dialogs) {
      await open();
      await check(`${theme} ${label}`);
      await closeDialog();
    }
    // Creating a group: each way the dialog offers, as an administrator who is not technical meets them.
    await goTo('Sync and storage');
    await main.getByRole('button', { name: 'Create a group on a server' }).click();
    const create = page.getByRole('dialog', { name: 'Create a group' });
    await check(`${theme} create a group`);
    await create.getByLabel('No, I want to run one').check();
    for (const way of ['At Cloudflare, prepared by ResearchBase (recommended for a group)', 'On a computer of the group, prepared by ResearchBase', 'Several computers, with a sign-in provider I have', 'Only this computer, to try it']) {
      await create.getByLabel(way).check();
      await check(`${theme} create a group: ${way}`);
    }
    await closeDialog();
    // A tour under way (review R4-4-04): its panel over the application, at a step that waits and at one that does not.
    await goTo('Help');
    await main.getByRole('button', { name: 'Tours', exact: true }).click();
    await page.getByRole('button', { name: 'Start the tour: The library' }).click();
    const tour = page.getByRole('region', { name: 'The library' });
    await expect(tour.getByText('Step 1 of 7')).toBeVisible();
    await check(`${theme} a tour, step 1`);
    await tour.getByRole('button', { name: 'Next' }).click();
    await expect(tour.getByText('Step 2 of 7')).toBeVisible();
    await expect(tour.getByRole('button', { name: 'Show me' })).toBeEnabled();
    await check(`${theme} a tour, step 2`);
    await tour.getByRole('button', { name: 'Leave the tour' }).click();
    await expect(tour).toHaveCount(0);
  }
  expect(problems).toEqual([]);
});
