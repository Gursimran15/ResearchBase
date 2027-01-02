import { expect, tourScene, tutorial } from '../tutorial';

/**
 * Discover asks real scholarly services. This video sends one search by words to them, with invented words, and says so;
 * what they answer differs from day to day, so the narration names no result.
 */
tutorial({
  id: '06-discover',
  title: 'Finding new papers',
  summary: 'Discover looks for papers you do not have yet: around papers of yours, or by words. You see what would be sent before the first request. In this video one search by words goes to the real scholarly services.',
  covers: ['feature:discover-local', 'feature:discover-by-words', 'feature:discover-around-papers', 'feature:discover-preview-sent', 'feature:discover-results', 'feature:discover-import', 'feature:triage'],
  network: ['One search by words, “annotating papers in reading groups”, to the scholarly services enabled in Settings › Discovery services'],
  routes: ['discovery'],
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const main = p.getByRole('main');

  d.chapter('Where to look');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Discover', exact: true }), { settle: 1000 });
  const where = main.getByRole('radiogroup', { name: 'Where to look' });
  // The Discover tour's own steps (one source with the tour, ADR 0053 §4).
  await tourScene(d, 'discover', { steps: [0, 1, 2] });
  await d.say('Local looks in your own library, without the network. Outside asks scholarly services. And Triage keeps what you’ve found, to decide on later.', {
    during: () => me.highlight(where),
  });
  await me.highlight(null);
  const how = main.getByRole('combobox', { name: 'How to search' });
  await d.say('Around papers starts from papers you already have: what they cite, what cites them, and recent work around them. Only their identifiers are sent, never a title or anything you wrote.', {
    during: () => me.highlight(main.getByRole('group', { name: 'Look for' })),
  });
  await me.highlight(null);

  d.chapter('Search by words');
  await me.point(how);
  await how.selectOption({ label: 'By words' });
  await p.waitForTimeout(600);
  await me.type(main.getByLabel('Words to search for'), 'annotating papers in reading groups', { clear: true });
  await me.click(main.getByRole('button', { name: 'Search by words' }), { settle: 1000 });
  const before = p.getByRole('dialog', { name: 'Before it is sent' });
  await expect(before).toBeVisible();
  await d.say('The first search of each kind shows you exactly what would be sent, and to which services, before anything goes out.', { during: () => me.highlight(before.getByRole('list', { name: 'What is sent' })) });
  await me.highlight(null);
  await d.say('In this video, the search really does go to them.', { during: () => me.click(before.getByRole('button', { name: 'Send and search' }), { settle: 4000 }) });
  const results = main.getByRole('toolbar', { name: 'Results' });
  await expect(results).toBeVisible({ timeout: 60_000 });
  await d.say('Each result shows its authors, year, venue, and how often it’s been cited. You can sort them by how well they fit the papers you have, or by year.', {
    during: () => me.point(main.getByRole('combobox', { name: 'Sort results' })),
  });

  d.chapter('Bring papers in');
  const first = main.getByRole('checkbox', { name: /^Select / }).first();
  await me.click(first, { settle: 500 });
  await d.say('Select the papers you want, and Preview and import shows them before anything is added.', {
    during: () => me.point(main.getByRole('button', { name: /Preview and import/ })),
  });
  await d.say('Discover never adds papers on its own. If a service doesn’t answer, it’s named, along with what you can do.');
});
