import { standardSetup, tutorial, expect } from '../tutorial';
import { writeMaterials } from '../materials';

tutorial({
  id: '03-details',
  title: 'Check what was read',
  summary: 'After an import, compare what ResearchBase read from each PDF with the paper, correct it in one table, and save it as checked. Then a paper’s details, citation key and reading status.',
  covers: ['feature:check-details', 'feature:edit-details', 'feature:citation-key', 'feature:reading-status', 'feature:tags'],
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
    await expect(p.getByRole('button', { name: 'Check them in a table…' })).toBeVisible({ timeout: 30_000 });
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const table = p.getByRole('dialog', { name: /^Check the details of/ });
  const quiet = 'Quiet Sync: Exchanging Notes Only When Asked';

  d.chapter('Papers to check');
  await d.say('Two papers have just been imported. The Library tells you how many papers nobody has checked yet, and each of them carries a small sign: check details.', {
    during: () => me.highlight(p.getByText(/^Nobody has checked the details of/)),
  });
  await me.highlight(null);
  await d.say('Details read from a PDF can be wrong or missing, so ResearchBase never treats them as certain until you’ve looked.');

  d.chapter('One table for all of them');
  await me.click(p.getByRole('button', { name: 'Check them in a table…' }), { settle: 800 });
  await d.say('Each row is one paper, with its title, authors, year, where it appeared and its type, as read from the PDF. The last column shows where each detail came from.');
  await d.zoom(table.getByRole('textbox', { name: `Year of ${quiet}` }), 1.6);
  await d.say('Here, the year wasn’t printed clearly enough to read, so it’s left empty rather than guessed.');
  await me.type(table.getByRole('textbox', { name: `Year of ${quiet}` }), '2023');
  await me.type(table.getByRole('textbox', { name: `Journal or conference of ${quiet}` }), 'Invented Workshop on Examples');
  await d.unzoom();
  await d.say('Correct anything that’s wrong, using the paper itself. A row you change is ticked for you. Tick the others once you’ve compared them and found them right.', {
    during: () => me.highlight(table.getByRole('checkbox', { name: `Save ${quiet}` })),
  });
  await me.highlight(null);
  await d.say('Only ticked rows are saved, and then they count as checked. Rows you leave alone stay as they were, still marked for checking.');
  await me.click(table.getByRole('button', { name: /^Save 1 paper/ }), { settle: 1200 });
  await d.say('Read the PDFs again starts over from the text, for any details nobody has checked. Look up online asks scholarly services, and first shows you what would be sent.', {
    during: () => me.highlight(table.getByRole('button', { name: 'Read the PDFs again' })),
  });
  await me.highlight(null);
  await me.click(table.getByRole('button', { name: 'Close', exact: true }).last());

  d.chapter('A paper’s details');
  await me.click(p.getByRole('grid', { name: 'Papers' }).getByRole('row', { name: new RegExp(quiet.slice(0, 20)) }), { settle: 800 });
  const panel = p.getByRole('complementary', { name: 'Paper details' });
  await d.say('When you select a paper, its details appear at the side. Edit details opens every field, not just the few in the table.', {
    during: () => me.point(panel.getByRole('button', { name: 'Edit details' })),
  });
  await d.say('The citation key is what you write in LaTeX to cite the paper. ResearchBase suggests one, and keeps it once it’s in use, so your documents don’t break.', {
    during: () => me.point(panel.getByRole('button', { name: 'Edit citation key' })),
  });
  await me.point(panel.getByRole('combobox', { name: 'Reading status' }));
  await panel.getByRole('combobox', { name: 'Reading status' }).selectOption({ label: 'Read later' });
  await d.say('Reading status says where you are with a paper: unread, read later, first pass done, reading, read, or kept for reference.');
  await me.type(panel.getByRole('textbox', { name: 'Add tag' }), 'sync');
  await me.press('Enter');
  await d.say('Tags are your own words for finding papers again. The Library’s filters and the side bar both use them.');
});
