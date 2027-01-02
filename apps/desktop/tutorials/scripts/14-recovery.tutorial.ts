import fs from 'node:fs';
import path from 'node:path';
import { expect, standardSetup, tutorial } from '../tutorial';
import { writeMaterials } from '../materials';

const PAPER = 'Quiet Sync: Exchanging Notes Only When Asked';

tutorial({
  id: '14-recovery',
  title: 'When something goes wrong',
  summary: 'Getting back what was deleted, taking the wrong PDF off a paper, what a damaged backup looks like and what to do, and where to look for help. One backup in this video was damaged on purpose.',
  covers: ['recovery:undo-trash', 'recovery:restore-from-trash', 'recovery:wrong-pdf', 'failure:damaged-backup', 'feature:help-guides', 'feature:diagnostics'],
  setup: async (d) => {
    const me = await standardSetup(d);
    const files = writeMaterials(`${me.dataDir}-materials`);
    const p = me.page;
    await p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import PDFs/ }).click();
    await p.getByTestId('import-input').setInputFiles(files.pdfs);
    await p.getByRole('dialog', { name: 'Import PDFs' }).getByRole('button', { name: 'Import 2' }).click();
    await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toHaveCount(0, { timeout: 30_000 });
    // A backup, then damaged as a failing disk might: its list of files no longer says what it is.
    await me.call('runBackup');
    const backups = path.join(me.dataDir, 'data', 'backups');
    const name = fs.readdirSync(backups).find((n) => n.startsWith('backup-'))!;
    fs.writeFileSync(path.join(backups, name, 'manifest.json'), '{"format":"other"}');
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const row = () => p.getByRole('grid', { name: 'Papers' }).getByRole('row', { name: new RegExp(PAPER.slice(0, 20)) });

  d.chapter('Deleted by mistake');
  await me.click(row(), { settle: 600 });
  await d.say('Pressing Delete moves the selected paper to Trash. Nothing is gone yet.', { during: () => me.press('Delete') });
  await expect(row()).toHaveCount(0);
  await d.say('The notice offers Undo, and Control Z does the same while the notice shows.', { during: () => me.press('Control+z') });
  await expect(row()).toHaveCount(1, { timeout: 10_000 });
  await me.click(row(), { settle: 400 });
  await me.press('Delete');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('navigation').getByRole('button', { name: /^Trash/ }), { settle: 800 });
  await d.say('Later on, the paper is still in Trash, with its file and notes, until you empty it. Restore puts it back where it was.', {
    during: () => me.click(p.getByRole('table', { name: 'Trash' }).getByRole('row', { name: new RegExp(PAPER.slice(0, 20)) }).getByRole('button', { name: 'Restore' }), { settle: 800 }),
  });
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }), { settle: 600 });
  await expect(row()).toHaveCount(1);

  d.chapter('The wrong PDF on a paper');
  await me.click(row(), { settle: 800 });
  const panel = p.getByRole('complementary', { name: 'Paper details' });
  await d.say('Sometimes a paper ends up with the wrong PDF, for example after a download that held another paper. Its details offer: Not this paper’s PDF?', {
    during: () => me.click(panel.getByRole('button', { name: 'Not this paper’s PDF?' }), { settle: 800 }),
  });
  const off = p.getByRole('dialog', { name: 'Take this PDF off' });
  await d.say('Taking it off keeps the paper, without the file. The PDF becomes a paper of its own, so nothing is lost. If it belongs to a paper you already have, merge the two afterwards.', {
    during: () => me.highlight(off),
  });
  await me.highlight(null);
  await me.click(off.getByRole('button', { name: 'Cancel' }));

  d.chapter('A damaged backup');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }));
  await me.click(p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Backup and restore', exact: true }), { settle: 800 });
  const choose = p.getByRole('group', { name: 'Choose a backup to restore' });
  await expect(choose).toContainText('cannot be restored');
  await d.say('For this video, one backup was damaged on purpose, as a failing disk might do. ResearchBase checks every backup before it offers it, and says this one can’t be restored, and why.', {
    during: () => me.highlight(choose),
  });
  await me.highlight(null);
  await d.say('A damaged backup doesn’t change anything. Make a new one now, and keep copies somewhere else, as the backups video shows.', {
    during: () => me.point(p.getByRole('main').getByRole('button', { name: 'Back up now' })),
  });

  d.chapter('Where to find help');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Help', exact: true }), { settle: 800 });
  const guides = p.getByRole('navigation', { name: 'Guides' });
  await me.click(guides.getByRole('button', { name: 'When something does not work' }), { settle: 800 });
  await d.say('Help has a guide for when something doesn’t work, with the usual problems and what to do about each one.');
  await d.say('If you ask someone for help, mention the version from Settings, About, and include the report from Diagnostics. It lists what ResearchBase sent to services, never what was asked.');
});
