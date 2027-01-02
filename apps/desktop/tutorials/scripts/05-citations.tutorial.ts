import { expect, standardSetup, tutorial } from '../tutorial';
import { writeMaterials } from '../materials';

tutorial({
  id: '05-citations',
  title: 'Citations and export',
  summary: 'Copy a \\cite command, export BibTeX or BibLaTeX for LaTeX, other formats for other programs, a portable archive and a report.',
  covers: ['feature:copy-cite', 'feature:export-bibtex', 'feature:export-biblatex', 'feature:export-tex', 'feature:export-other-formats', 'feature:export-archive', 'feature:export-report', 'feature:citation-check'],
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
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const grid = p.getByRole('grid', { name: 'Papers' });

  d.chapter('Copy a citation');
  await me.click(grid.getByRole('row', { name: /Quiet Sync/ }), { settle: 600 });
  await me.click(grid.getByRole('row', { name: /Shared Margins/ }).getByRole('checkbox'), { settle: 400 });
  const actions = p.getByRole('toolbar', { name: 'Selection actions' });
  await d.say('Select some papers, and Copy backslash cite puts a single cite command with their keys on the clipboard, ready for your LaTeX document.', {
    during: () => me.click(actions.getByRole('button', { name: 'Copy \\cite' }), { settle: 800 }),
  });
  await d.say('Each paper keeps its citation key, so a document that cites it keeps working even when its details change.', { during: () => me.highlight(grid.getByRole('columnheader', { name: 'Key' })) });
  await me.highlight(null);

  d.chapter('BibTeX for LaTeX');
  await me.click(actions.getByRole('button', { name: 'Export BibTeX / TeX' }), { settle: 800 });
  const dialog = p.getByRole('dialog', { name: /^Export/ });
  await d.say('Export shows you exactly what will be written before you save it.', { during: () => me.highlight(dialog.getByTestId('export-preview')) });
  await me.highlight(null);
  await me.click(dialog.getByRole('radio', { name: 'BibLaTeX' }), { settle: 600 });
  await d.say('You can choose classic BibTeX, which writes accents as TeX commands, or BibLaTeX, which keeps them as they are. Then copy it, or save it as a file.');
  const check = dialog.getByRole('region', { name: 'Citation check' });
  if (await check.isVisible()) await d.say('The citation check lists details a bibliography would be missing, such as a venue or a year, with a way to fix them first.', { during: () => me.highlight(check) });
  await me.highlight(null);

  d.chapter('Other formats');
  await me.click(dialog.getByRole('radio', { name: 'TeX citations' }), { settle: 600 });
  await d.say('TeX citations gives you the cite commands themselves, or a small document that compiles.');
  await me.click(dialog.getByRole('radio', { name: 'Other format' }), { settle: 600 });
  await d.say('Other formats are for other programs: RIS, CSL JSON, a spreadsheet, or a Markdown list.', { during: () => me.point(dialog.getByRole('combobox', { name: 'Format' })) });
  await me.click(dialog.getByRole('radio', { name: 'Portable archive (ZIP)' }), { settle: 600 });
  await d.say('A portable archive holds all of these formats at once, with the PDFs on this computer and a checksum for each file. For your notes, use Export everything in Settings.');
  await me.click(dialog.getByRole('radio', { name: /report/i }), { settle: 600 });
  await d.say('And a report lists the papers with their details, and their abstracts if you want, as a document to print or send.', { during: () => me.point(dialog.getByRole('textbox', { name: 'Report title' })) });
  await me.click(dialog.getByRole('button', { name: 'Close' }).last());
  await d.say('A project’s bibliography exports the same way, from its Bibliography tab, and in the reader you can export the paper you’re reading.');
});
