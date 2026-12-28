/// <reference types="node" />
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { appDir, launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

// Captures every main area of the real application with a small real library, and fails on page errors. The
// screenshots are evidence of what a user sees with the real core (test-results/electron-screens/).
test('every area renders with the real core without page errors', async () => {
  const dataDir = tempData();
  const out = path.join(appDir, 'test-results', 'electron-screens');
  fs.mkdirSync(out, { recursive: true });
  // Shown, not hidden: Chromium stops painting hidden windows after a while, and screenshots need frames.
  const { app, page } = await launch(dataDir, { RB_HIDDEN: '0' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false)).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole('dialog', { name: /Welcome to ResearchBase/ })).toBeVisible();
    await page.screenshot({ path: path.join(out, '00-onboarding.png') });
    await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
    const files = ['Spectral_graph_partitioning.pdf', 'Consensus under partial synchrony.pdf'].map((n, i) => {
      const f = path.join(dataDir, n);
      fs.writeFileSync(f, syntheticPdf([[n.replace('.pdf', ''), `Synthetic test document ${i}.`]]));
      return f;
    });
    await page.getByRole('button', { name: /^import/i }).first().click();
    await page.getByTestId('import-input').setInputFiles(files);
    await page.getByRole('button', { name: 'Import 2' }).click();
    await expect(page.getByText('Spectral graph partitioning').first()).toBeVisible();
    const areas = ['Home', 'Library', 'Projects', 'Discover', 'Wiki', 'Ideas', 'Reading group', 'Shared with me'];
    for (const [i, name] of areas.entries()) {
      await page.getByRole('navigation').getByRole('button', { name, exact: true }).first().click().catch(async () => {
        await page.getByRole('link', { name, exact: true }).first().click();
      });
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(out, `${String(i + 1).padStart(2, '0')}-${name.toLowerCase().replace(/\s+/g, '-')}.png`) });
    }
    await page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).first().click();
    await page.getByText('Spectral graph partitioning').first().dblclick();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, '20-reader.png') });
    fs.writeFileSync(path.join(out, 'errors.json'), JSON.stringify(errors, null, 2));
    expect(errors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    removeDir(dataDir);
  }
});
