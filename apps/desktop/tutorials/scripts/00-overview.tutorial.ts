import { tutorial } from '../tutorial';

tutorial({
  id: '00-overview',
  title: 'ResearchBase in three minutes',
  summary: 'What ResearchBase is, where your papers live, and a first look at each area: the library, the reader, projects, the graph, the wiki, ideas, Discover, groups, Settings and Help.',
  covers: ['feature:example', 'feature:local-first'],
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const rail = (name: string) => p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name, exact: true });

  d.chapter('What ResearchBase is');
  await d.say('ResearchBase is a research library that lives on your own computer.');
  await d.say('It keeps your papers, your highlights and notes, and the links between them. You don’t need an account or a network, and nothing leaves this computer unless you ask it to.');
  await d.say('The library you see here holds an invented example: four short papers, a project and a few notes, made up so you can try everything without your own files.', {
    during: () => me.highlight(p.getByText('The example is invented', { exact: false })),
  });
  await me.highlight(null);
  await d.say('Every area is one click away in the bar on the left.', { during: () => me.point(rail('Home')) });

  d.chapter('Your library');
  await me.click(rail('Library'));
  await d.say('The library lists every paper on its own row, with its title, authors, year, and where it was published.');
  await d.say('Up at the top, Import brings papers in: PDF files, a whole folder, BibTeX or RIS files, a DOI, or your Zotero library.', {
    during: () => me.point(p.getByRole('button', { name: 'Import', exact: true })),
  });

  d.chapter('Reading a paper');
  await me.click(p.getByRole('grid', { name: 'Papers' }).getByRole('row').nth(1), { double: true, settle: 1500 });
  await d.say('Double-click a paper to read it. You can highlight a passage, say what kind it is, like a claim or a method, and write a note beside it.');
  await me.click(p.getByRole('button', { name: 'Back to Library' }), { settle: 600 });

  d.chapter('Projects, graph, wiki and ideas');
  await me.click(rail('Projects'));
  await d.say('Projects gather the papers, notes and questions for one piece of work.');
  await me.click(rail('Graph'), { settle: 1500 });
  await d.say('The graph shows how your papers connect: who cites whom, and which papers share authors or words.');
  await me.click(rail('Wiki'));
  await d.say('The wiki has a page for each paper and project, made from your library, with room for your own writing.');
  await me.click(rail('Ideas'));
  await d.say('Ideas keeps the open problems and research ideas you note while you read.');

  d.chapter('Finding new papers');
  await me.click(rail('Discover'));
  await d.say('Discover looks for papers you don’t have yet, either by words you type or around papers of your own. It only asks public services when you search, and it tells you what it sends.');

  d.chapter('Working with a group');
  await me.click(rail('Reading group'));
  await d.say('A reading group is optional. You decide which projects to share, and everything else stays private on this computer.');
  await me.click(rail('Shared with me'));
  await d.say('Shared with me holds what members of your groups have shared with you: each project, with its papers and pages.');

  d.chapter('Settings, help and shortcuts');
  await me.click(rail('Settings'));
  await d.say('In Settings you’ll find the choices for appearance, AI and privacy, members and devices, Zotero, discovery services, and backups.');
  await me.click(rail('Help'));
  await d.say('Help has guides and guided tours of each area.');
  await me.press('Control+K');
  await d.say('And Control K opens the command palette, where you can find any command by its name.');
  await me.press('Escape');

  d.chapter('Where your work is kept');
  await me.click(rail('Home'));
  await d.say('Your library is a folder on this computer. A backup is never made by itself, so make them from Settings.', {
    during: () => me.point(p.getByRole('button', { name: 'Make a backup' })),
  });
  await d.say('The other videos show each area step by step.');
});
