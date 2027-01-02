import { expect, tourScene, tutorial } from '../tutorial';

tutorial({
  id: '08-wiki-ideas',
  title: 'Wiki and ideas',
  summary: 'Small linked wiki pages for concepts, methods and meetings; links to other pages and to papers; and research ideas on a board, open problems, and a comparison of papers.',
  covers: ['feature:wiki-page', 'feature:wiki-links', 'feature:wiki-backlinks', 'feature:wiki-views', 'feature:ideas-board', 'feature:open-problems', 'feature:compare-papers'],
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const rail = p.getByRole('complementary', { name: 'Main areas' });
  const main = p.getByRole('main');

  d.chapter('A wiki page');
  await me.click(rail.getByRole('button', { name: 'Wiki', exact: true }), { settle: 1000 });
  await d.say('The wiki holds small linked pages: a concept, a method, the notes from a meeting. Your personal pages stay on this computer.', {
    during: () => me.highlight(main.getByRole('complementary', { name: 'Wiki pages' })),
  });
  await me.highlight(null);
  // The wiki tour's own steps (one source with the tour, ADR 0053 §4).
  await tourScene(d, 'wiki', { steps: [0, 1] });
  await me.click(main.getByRole('button', { name: 'New page' }).first(), { settle: 600 });
  const dialog = p.getByRole('dialog', { name: 'New wiki page' });
  await me.type(dialog.getByRole('textbox', { name: 'Title' }), 'Waiting before an exchange');
  await me.click(dialog.getByRole('button', { name: 'Create page' }), { settle: 1200 });
  await me.click(main.getByRole('radio', { name: 'Side by side' }), { settle: 600 });
  const source = main.getByRole('textbox', { name: 'Markdown source' });
  await me.click(source);
  await me.press('Control+End', { show: false });
  await p.keyboard.type('How long to wait before sending changes. See [[Example: wait', { delay: 35 });
  await expect(p.getByRole('listbox', { name: 'Link to a page or paper' })).toBeVisible();
  await d.say('You write pages in Markdown, with the preview beside them. Typing two square brackets starts a link, and ResearchBase offers the pages and papers whose titles match.', {
    during: () => me.highlight(p.getByRole('listbox', { name: 'Link to a page or paper' })),
  });
  await me.highlight(null);
  await me.press('Enter');
  await p.keyboard.type('. A fixed wait suits small groups.', { delay: 35 });
  await d.say('Control S saves, and the page is also saved as you go. A link that doesn’t lead anywhere yet is shown as missing, and clicking it creates that page.', { during: () => me.press('Control+s') });
  await d.say('Each page lists the pages that link to it, and keeps its history.', { during: () => me.highlight(p.getByRole('complementary', { name: 'Links and history' })) });
  await me.highlight(null);

  d.chapter('Ideas');
  await me.click(rail.getByRole('button', { name: 'Ideas', exact: true }), { settle: 1000 });
  // The ideas tour's own steps (one source with the tour, ADR 0053 §4).
  await tourScene(d, 'ideas', { steps: [0, 1, 2] });
  await d.say('An idea moves from proposed to exploring, active, paused and done, and it names the papers it rests on.');
  await me.click(main.getByRole('radio', { name: /^Open problems/ }), { settle: 1000 });
  await d.say('Open problems come from gaps you note in the third pass, or ones you add by hand. Each one can become a research idea, with its source paper attached.');
  await me.click(main.getByRole('radio', { name: 'Compare papers' }), { settle: 1000 });
  await d.say('Compare papers puts papers side by side, by their mechanism, assumptions, evidence and results, or by columns of your own.');
  await me.click(main.getByRole('radio', { name: 'Board' }), { settle: 600 });
});
