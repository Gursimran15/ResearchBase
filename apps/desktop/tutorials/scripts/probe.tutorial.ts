/// <reference types="node" />
// Not a video: writes the accessibility snapshot of every area to test-results/tutorials-probe, for writing scripts
// against the names a screen reader hears. Run: npx playwright test -c playwright.tutorials.config.ts --grep probe
// (the config's testDir is tutorials/scripts; this file is run by path).
import { test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { Director, narrator } from '../director';
import { standardSetup } from '../tutorial';
import { appDir } from '../../tests/electron/launch';

test('probe', async () => {
  test.skip(process.env.RB_PROBE !== '1', 'only with RB_PROBE=1');
  const out = path.join(appDir, 'test-results', 'tutorials-probe');
  fs.mkdirSync(out, { recursive: true });
  const d = new Director({ id: 'probe', title: 'probe', summary: '', covers: [] });
  const me = await standardSetup(d);
  const p = me.page;
  const save = async (name: string) => fs.writeFileSync(path.join(out, `${name}.yml`), await p.locator('body').ariaSnapshot());
  const areas = (process.env.PROBE_AREAS ?? 'Home,Library,Projects,Graph,Discover,Wiki,Ideas,Reading group,Shared with me,Trash,Sync and storage,Settings,Help').split(',');
  for (const a of areas) {
    await p.getByRole('button', { name: a, exact: true }).first().click();
    await p.waitForTimeout(800);
    await save(a.replace(/\W+/g, '-').toLowerCase());
  }
  if (process.env.PROBE_READER !== '0') {
    await p.getByRole('button', { name: 'Library', exact: true }).first().click();
    await p.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1).dblclick();
    await p.waitForTimeout(2500);
    await save('reader');
  }
  if (process.env.PROBE_MORE === '1') {
    await p.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const sections = await p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button').allInnerTexts();
    for (const sec of sections) {
      await p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: sec.trim(), exact: true }).click();
      await p.waitForTimeout(600);
      await fs.promises.writeFile(path.join(out, `settings-${sec.trim().replace(/\W+/g, '-').toLowerCase()}.yml`), await p.getByRole('main').ariaSnapshot());
    }
    await p.getByRole('button', { name: 'Library', exact: true }).first().click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.waitForTimeout(400);
    await save('import-menu');
    await p.keyboard.press('Escape');
    await p.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1).click();
    await p.waitForTimeout(800);
    await save('library-selected');
    await p.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1).click({ button: 'right' });
    await p.waitForTimeout(400);
    await save('row-menu');
    await p.keyboard.press('Escape');
    await p.keyboard.press('Control+k');
    await p.waitForTimeout(400);
    await save('palette');
    await p.keyboard.press('Escape');
  }
  await d.abandon();
  narrator.stop();
});
