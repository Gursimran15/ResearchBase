import { tourScene, tutorial } from '../tutorial';

tutorial({
  id: '11-settings',
  title: 'Every setting, section by section',
  summary: 'A tour of Settings: your name, theme and density, the colours and kinds of marks, AI and where content may go, sharing papers with AI applications on this computer, Zotero and OneDrive, the scholarly services and their keys, backups, updates, diagnostics, and About.',
  covers: ['feature:theme', 'feature:density', 'feature:mark-kinds', 'feature:ai-privacy-modes', 'feature:serve-library-to-ai-app', 'feature:discovery-services', 'feature:identifier-lookup', 'feature:backup', 'feature:export-everything', 'feature:diagnostics', 'feature:licences'],
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const main = p.getByRole('main');
  const section = (name: string) => p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name, exact: true });

  d.chapter('Opening Settings');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }));
  // The Settings tour's first step (one source with the tour, ADR 0053 §4).
  await tourScene(d, 'settings', { steps: [0] });

  d.chapter('Appearance');
  await me.click(section('Appearance'), { settle: 300 });
  await d.say('Appearance starts with your name, which is shown on what you write on this computer.', { during: () => me.point(main.getByRole('textbox', { name: 'Your name' })) });
  await me.click(main.getByRole('radio', { name: 'Dark' }), { settle: 900 });
  await d.say('The theme can be light, dark, or follow the system.');
  await me.click(main.getByRole('radio', { name: 'Follow system' }), { settle: 700 });
  await me.click(main.getByRole('radio', { name: 'Compact' }), { settle: 700 });
  await d.say('Compact density shows more rows at once; comfortable is easier to scan.');
  await me.click(main.getByRole('radio', { name: 'Comfortable' }), { settle: 500 });
  await d.zoom(main.getByRole('textbox', { name: 'Colour for Claim' }), 1.5);
  await d.say('Each kind of mark has its colour. Kinds are also told apart by shape and label, never by colour alone.');
  await d.unzoom();
  await me.type(main.getByRole('textbox', { name: 'Name of the new kind' }), 'Method');
  await me.type(main.getByRole('textbox', { name: 'Sign of the new kind' }), 'M');
  await me.click(main.getByRole('button', { name: 'Add kind' }));
  await d.say('You can add kinds of your own, such as Method. A mark keeps its kind even if you remove the kind later.');

  d.chapter('AI and privacy');
  await me.click(section('AI and privacy'));
  await d.say('AI is off until you turn it on, and everything else works without it.', { during: () => me.point(main.getByRole('checkbox', { name: 'AI features enabled' })) });
  await me.click(main.getByRole('checkbox', { name: 'AI features enabled' }), { settle: 600 });
  await d.say('Then choose where content may go: only a model on this computer, only a model run by your group, or a cloud model, asking you each time or not.', {
    during: () => me.highlight(main.getByRole('radiogroup', { name: 'AI privacy mode' })),
  });
  await me.highlight(null);
  await d.say('Below that you choose the model itself, and what goes to it. The video on AI shows this in full.');
  await me.click(main.getByRole('checkbox', { name: 'AI features enabled' }), { settle: 500 });

  // Review R5-6d-05: every section is opened, AI applications too; its own video shows it in full.
  d.chapter('AI applications');
  await me.click(section('AI applications'), { settle: 500 });
  await d.say('AI applications on this computer, such as Claude Desktop or ChatGPT desktop, can read the papers you share with them, while ResearchBase is open. Nothing is shared until you turn this on and choose the papers. A video of its own shows it.', {
    during: () => me.point(main.getByRole('checkbox', { name: 'Share with AI applications on this computer' })),
  });

  d.chapter('Members, devices, Zotero and OneDrive');
  await me.click(section('Members and permissions'));
  await d.say('Members and permissions, and Devices, belong to a group. Without one they point you to Sync and storage, where a group is joined or made.', {
    during: () => me.click(section('Devices')),
  });
  await me.click(section('Zotero and Microsoft'));
  await d.say('Here you start an import from Zotero, and set up OneDrive if your institution uses it. Both are optional.');

  d.chapter('Scholarly services');
  await me.click(section('Discovery services'));
  await d.say('Identifier lookup completes a paper’s details from its DOI or arXiv identifier. Only identifiers are sent, never titles, and never for a paper marked as unpublished.', {
    during: () => me.point(main.getByRole('checkbox', { name: 'Allow looking up DOIs and arXiv identifiers' })),
  });
  await d.say('These are the services Discover may ask, each with its address. Untick any you do not want asked.', {
    during: () => me.highlight(main.getByRole('checkbox', { name: 'Use OpenAlex (api.openalex.org)' })),
  });
  await me.highlight(null);
  await d.say('A free key of your own gives you a budget that nobody else on your network uses up. It is kept by your operating system’s protection, never in backups or exports.', {
    during: () => me.point(main.getByRole('textbox', { name: 'OpenAlex key' })),
  });

  d.chapter('Backups');
  await me.click(section('Backup and restore'));
  await d.say('Backup and restore. A backup is never made by itself: press Back up now, and ResearchBase can remind you when one is due.');
  await me.click(main.getByRole('button', { name: 'Back up now' }), { settle: 2500 });
  await d.say('The backup is written into the library’s folder on this computer. For safety keep copies in another place too, such as a USB drive.', {
    during: () => me.point(main.getByRole('button', { name: 'Choose a folder…' })),
  });
  await d.say('Restore brings a backup back, and Export everything writes all your papers, notes and marks in open formats.', {
    during: () => me.point(main.getByRole('button', { name: 'Export everything…' })),
  });

  d.chapter('Updates');
  await me.click(section('Updates'), { settle: 500 });
  await d.say('Updates names the version you have and how it was installed, checks GitHub for a newer one when you ask, and offers Stable or Prerelease versions. Automatic checks are off until you turn them on. The video on updates shows each step.');

  d.chapter('Diagnostics and About');
  await me.click(section('Diagnostics'));
  await d.say('Diagnostics lists the last requests ResearchBase sent to a service, with the answer and how long it took, but never what was asked. Copy a report gives that list to send with a question.');
  await me.click(section('About'));
  await d.say('About gives the version to name in a report, the licences of the libraries used, and buttons to remove the example or see the first-start screen again.');
});
