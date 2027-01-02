import fs from 'node:fs';
import path from 'node:path';
import { expect, tutorial, PERSON, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';

let usb = '';
let keyFile = '';

tutorial({
  id: '12-backups',
  title: 'Backups, restoring, and moving to a new computer',
  summary: 'Make a backup, keep encrypted copies in another place with their key apart, restore a backup, and bring the whole library to a new computer. In the video the “other place” is a folder on the same disk, which ResearchBase warns about.',
  covers: ['feature:backup', 'feature:backup-copies', 'feature:backup-key', 'feature:restore', 'recovery:restore-backup', 'recovery:new-computer', 'failure:copies-on-same-disk'],
  setup: async (d: Director) => {
    const me = await d.actor('me');
    const fresh = await d.actor('new');
    for (const [a, name] of [[me, PERSON], [fresh, PERSON]] as const) {
      await a.call('completeOnboarding', ['local']);
      await a.call('setDisplayName', [name]);
      await a.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
    }
    await me.call('addExample');
    const base = path.dirname(me.dataDir);
    usb = fs.mkdtempSync(path.join(base, 'usb-stick-'));
    keyFile = path.join(fs.mkdtempSync(path.join(base, 'key-')), 'researchbase-backup-key.txt');
    for (const a of [me, fresh]) {
      await a.page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }).click();
      await a.page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Backup and restore', exact: true }).click();
    }
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const main = p.getByRole('main');

  d.chapter('A backup');
  await d.say('Your library lives on this computer, so backing it up is up to you. Backup and restore is in Settings.');
  await d.say('A backup is a consistent copy of everything: the database, your PDF files, and a list with a check of each file. ResearchBase never makes one by itself, but it reminds you when one is due.', {
    during: () => me.point(main.getByRole('combobox', { name: 'Remind me of a backup' })),
  });
  await me.click(main.getByRole('button', { name: 'Back up now' }), { settle: 2500 });
  await expect(main.getByText('just now').first()).toBeVisible({ timeout: 30_000 });
  await d.say('That only took a moment. But this backup sits beside the library, on the same disk, and goes with it if the disk fails.');

  d.chapter('Copies in another place');
  await me.answerOpenDialog([usb]);
  await me.click(main.getByRole('button', { name: 'Choose a folder…' }), { settle: 1200 });
  await d.say('So choose a folder somewhere else: a USB stick, another disk, or a network folder. Every backup is then copied there too, encrypted.');
  await d.say('In this video, the folder is on the same disk, so ResearchBase warns that it wouldn’t protect you against a failed disk.', {
    during: () => me.highlight(main.getByText(/on the same disk as your library/)),
  });
  await me.highlight(null);
  await me.answerSaveDialog(keyFile);
  await me.click(main.getByRole('button', { name: 'Save the backup key…' }), { settle: 1000 });
  await expect(main.getByText(/^The key file is saved/)).toBeVisible({ timeout: 15_000 });
  await d.say('Copies are encrypted on this computer, and only their key opens them. Save the key file once, and keep it somewhere the copies aren’t, for example on a USB stick or in a password manager.', {
    during: () => me.highlight(main.getByText(/^The key file is saved/)),
  });
  await me.highlight(null);
  await me.click(main.getByRole('button', { name: 'Back up now' }), { settle: 2500 });
  await expect(main.getByText(/^Last copy /)).toBeVisible({ timeout: 30_000 });
  await d.say('From now on each backup is also copied, encrypted, into that folder.', { during: () => me.highlight(main.getByText(/^Last copy /)) });
  await me.highlight(null);

  d.chapter('Restore a backup');
  await d.say('To go back to a backup, choose it under Restore. Restoring replaces the library with the backup, and keeps the replaced library aside, so nothing is deleted.', {
    during: () => me.highlight(main.getByRole('group', { name: 'Choose a backup to restore' })),
  });
  await me.highlight(null);
  await me.click(main.getByRole('button', { name: 'Restore…' }), { settle: 800 });
  const ask = p.getByRole('dialog', { name: 'Restore this backup?' });
  await d.say('ResearchBase asks first, and tells you what will happen.', { during: () => me.highlight(ask) });
  await me.highlight(null);
  await me.click(ask.getByRole('button', { name: 'Restore and restart' }), { settle: 3000 });
  await expect(p.getByText(/Restored the backup of/).first()).toBeVisible({ timeout: 30_000 });
  await d.say('The library restarts as it was when the backup was made.');

  d.chapter('Moving to a new computer');
  const fresh = await d.cut('new');
  const np = fresh.page;
  const nmain = np.getByRole('main');
  await d.say('Now this is a new computer, with ResearchBase just installed and an empty library. Plug in the USB stick, and open Backup and restore.');
  await fresh.answerOpenDialog([usb]);
  await fresh.click(nmain.getByRole('button', { name: 'Choose a folder…' }), { settle: 1200 });
  await d.say('Choose the folder with the copies, then give the key file you kept.');
  await nmain.getByLabel('Use a key file from another computer').setInputFiles(keyFile);
  await expect(nmain.getByText('This key is used on this computer now.')).toBeVisible({ timeout: 15_000 });
  await fresh.click(nmain.getByRole('button', { name: 'Show the copies in the folder' }), { settle: 800 });
  await d.say('The copies in that folder are listed. Bring the latest one here.', { during: () => fresh.click(nmain.getByRole('button', { name: /^Bring here/ }).first(), { settle: 1500 }) });
  await expect(nmain.getByText(/Choose it under Restore below/)).toBeVisible({ timeout: 30_000 });
  await fresh.click(nmain.getByRole('button', { name: 'Restore…' }), { settle: 800 });
  await fresh.click(np.getByRole('dialog', { name: 'Restore this backup?' }).getByRole('button', { name: 'Restore and restart' }), { settle: 3000 });
  await expect(np.getByText(/Restored the backup of/).first()).toBeVisible({ timeout: 30_000 });
  await fresh.click(np.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }), { settle: 1000 });
  await d.say('The whole library is here: papers, files, notes and marks, just as on the old computer.');

  d.chapter('Leaving with everything');
  await fresh.click(np.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }));
  await fresh.click(np.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Backup and restore', exact: true }));
  await d.say('Export everything writes your whole library in formats other programs can read: papers, notes, marks, pages, ideas and projects. Your work is never locked in.', {
    during: () => fresh.highlight(nmain.getByRole('button', { name: 'Export everything…' })),
  });
  await fresh.highlight(null);
});
