import fs from 'node:fs';
import path from 'node:path';
import { standardSetup, tourScene, tutorial, expect } from '../tutorial';
import { writeMaterials } from '../materials';

let files: ReturnType<typeof writeMaterials>;

tutorial({
  id: '02-import',
  title: 'Bring in papers',
  summary: 'Import PDF files and a whole folder, import references from a BibTeX file, see what happens to a file that is not a PDF and to a paper you already have, and where DOI lookup and Zotero fit in.',
  covers: ['feature:import-pdfs', 'feature:import-folder', 'feature:import-references', 'feature:duplicates', 'failure:not-a-pdf', 'feature:import-destination'],
  setup: async (d) => {
    const me = await standardSetup(d);
    files = writeMaterials(`${me.dataDir}-materials`);
    fs.writeFileSync(path.join(path.dirname(files.bibtex), 'notes.pdf'), 'This is a text file with the wrong name, not a PDF.');
    await me.page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }).click();
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const importMenu = p.getByRole('button', { name: 'Import', exact: true });
  const dialog = (name: string) => p.getByRole('dialog', { name });

  d.chapter('The library');
  // The library tour's own steps (one source with the tour, ADR 0053 §4): the list, search and filters.
  await tourScene(d, 'library', { steps: [0, 3, 4] });
  await me.click(p.getByRole('button', { name: 'Filters', exact: true }), { settle: 500 });

  d.chapter('Import PDF files');
  await d.say('Papers come into the library through Import, at the top of the Library.', { during: () => me.point(importMenu) });
  await me.click(importMenu);
  await d.say('Each way in has its own item here. Let’s start with PDF files.');
  await me.click(p.getByRole('menuitem', { name: /^Import PDFs/ }));
  await d.say('Drop PDF files here, or choose them. In this video they’re picked for you. On your computer, a window opens so you can choose them.');
  await me.chooseFiles(dialog('Import PDFs').getByRole('button', { name: 'Choose files…' }), files.pdfs);
  await d.say('The dialog lists the files and where they’ll go: into the library, or straight into a project or collection.', {
    during: () => me.highlight(dialog('Import PDFs').getByRole('list', { name: 'Files to import' })),
  });
  await me.highlight(null);
  await me.click(dialog('Import PDFs').getByRole('button', { name: 'Import 2' }), { settle: 2500 });
  await expect(dialog('Import PDFs')).toHaveCount(0, { timeout: 30_000 });
  await d.say('The files are copied into the library and stay on this computer. Their text is read in the background, so you can search and read them.');
  await d.say('Each new paper is marked for checking. Whatever could be read from the PDF is filled in, and anything unclear is left empty rather than guessed. The next video shows how to check them.');

  d.chapter('Import a whole folder');
  await me.click(importMenu);
  await me.click(p.getByRole('menuitem', { name: 'Import a folder…' }));
  await d.say('A folder brings in every PDF inside it, and its subfolders too, if you want.');
  await me.chooseFiles(dialog('Import a folder').getByRole('button', { name: 'Choose folder…' }), [files.folder]);
  await me.click(dialog('Import a folder').getByRole('button', { name: /^Import \d+$/ }), { settle: 2500 });
  await expect(dialog('Import a folder')).toHaveCount(0, { timeout: 30_000 });

  d.chapter('Import references from BibTeX');
  await me.click(importMenu);
  await me.click(p.getByRole('menuitem', { name: /^Import references/ }));
  await d.say('References from another program can come in as BibTeX, RIS, CSL JSON or CSV. Each entry becomes a paper, and keeps its citation key.');
  await me.chooseFiles(dialog('Import references').getByRole('button', { name: 'Choose a file…' }), [files.bibtex]);
  await d.say('Before anything is added, you see every entry, and you can decide what to do with each one.');
  await me.click(dialog('Import references').getByRole('button', { name: /^Import \d+$/ }), { settle: 2000 });
  await d.say('If a paper has no PDF, you can add one later from its details.');
  const close = dialog('Import references').getByText('Close', { exact: true });
  if (await close.count()) await me.click(close);

  d.chapter('When a file is refused');
  await me.click(importMenu);
  await me.click(p.getByRole('menuitem', { name: /^Import PDFs/ }));
  await me.chooseFiles(dialog('Import PDFs').getByRole('button', { name: 'Choose files…' }), [path.join(path.dirname(files.bibtex), 'notes.pdf'), files.pdfs[0]!]);
  await me.click(dialog('Import PDFs').getByRole('button', { name: 'Import 2' }), { settle: 2500 });
  await d.say('Here, one file isn’t a PDF at all, it’s only named like one, and the other is a paper you already have. Nothing is added twice, and the refused file is named, so you know what to look at.', {
    during: () => me.highlight(dialog('Import PDFs').getByRole('status').last()),
  });
  await me.highlight(null);
  await me.click(dialog('Import PDFs').getByText('Close', { exact: true }));

  d.chapter('Other ways in');
  await me.click(importMenu);
  await d.say('Add by DOI or arXiv ID looks the paper up and fills in its details, sending only the identifier. Import from Zotero brings in a library from the Zotero program on this computer, and reports what came over.', {
    during: () => me.highlight(p.getByRole('menuitem', { name: 'Add by DOI or arXiv ID…' })),
  });
  await me.highlight(null);
  await me.press('Escape');
  await d.say('Every paper you bring in is now in the library, marked for checking.');
});
