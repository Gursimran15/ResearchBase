import { expect, PERSON, tutorial } from '../tutorial';

/**
 * The first start, from the welcome dialog on. Installing is not in this video: Playwright drives the application, not an
 * installer, and installing is recorded by a person (docs/TUTORIAL_PRODUCTION_PLAN.md, video 1; INSTALL.md).
 */
tutorial({
  id: '01-first-start',
  title: 'The first start',
  summary: 'What ResearchBase asks when it starts the first time, starting on your own without an account, the example project, the first steps, where your library is kept, and the first backup. Installing it is described in INSTALL.md.',
  covers: ['feature:onboarding', 'feature:continue-locally', 'feature:example-project', 'feature:first-steps', 'feature:tour-offer', 'feature:data-folder', 'feature:first-backup'],
  setup: async (d) => {
    const me = await d.actor('me');
    await me.call('setDisplayName', [PERSON]);
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const welcome = p.getByRole('dialog', { name: 'Welcome to ResearchBase' });

  d.chapter('Welcome');
  await expect(welcome).toBeVisible();
  await d.say('The first time it starts, ResearchBase asks how you’d like to begin. You can add any of the other ways later.', { during: () => me.highlight(welcome) });
  await me.highlight(null);
  await d.say('Continue locally is the default. Everything stays on this computer, with no account, network or server, and you can join a group whenever you like.', {
    during: () => me.point(welcome.getByRole('button', { name: /^Continue locally/ })),
  });
  await me.click(welcome.getByRole('button', { name: /^Continue locally/ }), { settle: 1200 });

  d.chapter('Your first papers');
  const main = p.getByRole('main');
  await d.say('Home is where you start. Your library is empty, so you can import PDFs, bring in a Zotero library, or add a paper by its DOI.', {
    during: () => me.highlight(main.getByRole('button', { name: 'Import PDFs' }).locator('..')),
  });
  await me.highlight(null);
  await d.say('To look around first, open an example. Its papers, authors and numbers are invented, and you can remove it with one click.', {
    during: () => me.click(main.getByRole('button', { name: 'Look at an example' }), { settle: 2500 }),
  });
  await expect(main.getByRole('region', { name: 'First steps' })).toBeVisible({ timeout: 20_000 });
  await d.say('First steps lists what to try first, and Show me how walks you through each one.', { during: () => me.highlight(main.getByRole('region', { name: 'First steps' })) });
  await me.highlight(null);
  const offer = p.getByRole('region', { name: 'Tour offer' });
  if (await offer.isVisible()) await d.say('The first time you open an area, it offers a short tour, and Help keeps all of them.', { during: () => me.highlight(offer) });
  await me.highlight(null);

  d.chapter('Where your library is kept');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Sync and storage', exact: true }), { settle: 1000 });
  await d.say('Sync and storage shows where your library is kept on this computer, how much space it takes, and when it was last backed up.', {
    during: () => me.highlight(main.getByRole('region', { name: 'Your personal library' })),
  });
  await me.highlight(null);
  await d.say('At first, no backup is made by itself, so make one now. Back up now, here or in Settings, only takes a moment.', {
    during: () => me.click(main.getByRole('button', { name: 'Back up now' }), { settle: 2500 }),
  });
  await d.say('The backups video shows how to keep copies in another place, and how to move to a new computer.');
});
