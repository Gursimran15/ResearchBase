import { expect, tourScene, tutorial } from '../tutorial';

tutorial({
  id: '07-graphs',
  title: 'Graphs',
  summary: 'The graph of your library: which papers cite each other, what the links mean, layouts, filters, the list view for the keyboard and screen readers, and a graph of the papers you selected. Drawn from your library on this computer; nothing is sent.',
  covers: ['feature:library-graph', 'feature:graph-links', 'feature:graph-layouts', 'feature:graph-filters', 'feature:graph-list-view', 'feature:graph-of-selection', 'feature:graph-legend'],
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const rail = p.getByRole('complementary', { name: 'Main areas' });
  const main = p.getByRole('main');

  d.chapter('Your library as a graph');
  await me.click(rail.getByRole('button', { name: 'Graph', exact: true }), { settle: 1500 });
  const graph = main.getByRole('application', { name: /^Citation graph of/ });
  await expect(graph).toBeVisible();
  await d.say('Graph draws the papers in your library and the links between them. It’s drawn on this computer from what your library holds, and nothing is sent.', { during: () => me.highlight(graph) });
  await me.highlight(null);
  await d.say('An arrow points from a citing paper to the paper it cites. The legend explains what each shape and line means.', { during: () => me.highlight(main.getByRole('group').filter({ hasText: 'Legend' })) });
  await me.highlight(null);

  d.chapter('Which links to show');
  const links = main.getByRole('group', { name: 'Links' });
  await d.say('You choose which links to show: citations, the same author, the same venue, a computed similarity, or links you’ve made yourself.', { during: () => me.highlight(links) });
  await me.click(links.getByRole('checkbox', { name: 'Same venue' }), { settle: 800 });
  await me.highlight(null);
  // The graph tour's own steps (one source with the tour, ADR 0053 §4): the filters, Fit, and how to read it.
  await tourScene(d, 'graph', { steps: [1, 2, 3] });

  d.chapter('Layouts');
  const layout = main.getByRole('combobox', { name: 'Layout' });
  await me.point(layout);
  await layout.selectOption({ label: 'Timeline' });
  await p.waitForTimeout(1500);
  await d.say('Layouts arrange the same papers in different ways. Timeline orders them by year, from left to right, in lanes by topic.');
  await layout.selectOption({ label: 'By topic' });
  await p.waitForTimeout(1500);
  await d.say('By topic groups them around the topics they share. Knowledge adds your nuggets, open problems, ideas and wiki pages about them.');
  await layout.selectOption({ label: 'Network' });
  await p.waitForTimeout(1200);

  d.chapter('Select and open');
  const node = graph.locator('.graph-node').first();
  await me.click(node, { settle: 800 });
  await d.say('Click a paper to select it and see its links, and double-click to open it. With several selected, you can export them, or look for papers around them in Discover.', {
    during: () => me.highlight(main.getByRole('toolbar', { name: 'Graph actions' })),
  });
  await me.highlight(null);
  await me.click(main.getByRole('radio', { name: 'List' }), { settle: 1000 });
  await d.say('The same graph as a list suits the keyboard and screen readers. It shows each paper with what it cites and what cites it.');
  await me.click(main.getByRole('radio', { name: 'Graph' }), { settle: 1000 });

  d.chapter('A graph of selected papers');
  await me.click(rail.getByRole('button', { name: 'Library', exact: true }), { settle: 800 });
  const grid = p.getByRole('grid', { name: 'Papers' });
  await me.click(grid.getByRole('row').nth(1), { settle: 400 });
  await me.click(grid.getByRole('row').nth(2).getByRole('checkbox'), { settle: 400 });
  await d.say('From the Library, Graph of these papers draws exactly the papers you selected, and the links between them.', {
    during: () => me.click(p.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Graph of these papers' }), { settle: 1800 }),
  });
  await d.say('Each project has its own graph too, in its Graph tab.');
});
