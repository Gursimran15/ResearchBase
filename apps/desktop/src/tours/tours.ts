import type { Target } from './find';
import type { Tour } from './model';

/**
 * The tours of the application (ADR 0053), as data: the window walks them (`TourPanel`), the tests run every one to its
 * end (`tours.test.tsx`, `tours.spec.ts`), and the tutorial videos take their scenes from them. Every target is a role
 * and a name a person with a screen reader would find; a changed label fails the tests, naming the tour and the step.
 */

const papers: Target = { role: 'grid', name: 'Papers' };
const firstPaper: Target = { role: 'row', within: papers, index: 1 };
const inDialog = (dialog: string, t: Target): Target => ({ ...t, within: { role: 'dialog', name: dialog } });

export const TOURS: readonly Tour[] = [
  {
    id: 'library',
    area: 'library',
    title: 'The library',
    minutes: 2,
    example: true,
    steps: [
      { say: 'This is your library: every paper on this computer, one row each, with its details.', target: papers },
      {
        say: 'Import brings papers in: PDF files, a folder, BibTeX or RIS, a DOI or arXiv identifier, or your Zotero library.',
        target: { role: 'button', name: 'Import' },
        show: 'click',
        until: { visible: { role: 'menuitem', name: 'Add by DOI or arXiv ID…' } },
      },
      {
        say: 'Each way in is one item of this menu. Escape closes it.',
        target: { role: 'menuitem', name: 'Add by DOI or arXiv ID…' },
        show: { press: 'Escape' },
        until: { gone: { role: 'menuitem', name: 'Add by DOI or arXiv ID…' } },
      },
      { say: 'Search finds papers by words of their title, authors or venue.', target: { role: 'searchbox', name: 'Search library' } },
      {
        say: 'Filters narrow the list by year, author, venue, tag, reading status and more.',
        target: { role: 'button', name: 'Filters' },
        show: 'click',
        until: { visible: { role: 'textbox', name: 'Year from' } },
      },
      {
        say: 'Double-click a paper to open it in the reader.',
        target: firstPaper,
        show: 'open',
        until: { visible: { role: 'toolbar', name: 'Reader tools' } },
      },
      { say: 'That was the library. The tour of the reader shows how to read and mark a paper.' },
    ],
  },
  {
    id: 'reader',
    area: 'library',
    title: 'Reading and marking',
    minutes: 2,
    example: true,
    steps: [
      { say: 'Open a paper: double-click it in the library.', target: firstPaper, show: 'open', until: { visible: { role: 'toolbar', name: 'Reader tools' } } },
      { say: 'The reader’s tools: find in the paper, the size of the text, two papers side by side, the citation, and focus on the paper alone.', target: { role: 'toolbar', name: 'Reader tools' } },
      { say: 'The marking tools: select text, then highlight it, underline it or add a note to it.', target: { role: 'toolbar', name: 'Marking tools' } },
      { say: 'Choose here what a new mark means, such as a claim or a method, not only its colour.', target: { role: 'combobox', name: 'Kind of new marks' } },
      { say: 'Beside the paper: its guide, questions to an AI if you set one up, your notes, the discussion and its files.', target: { role: 'tab', name: 'Notes' }, show: 'click' },
      { say: 'Back to Library returns to the list.', target: { role: 'button', name: 'Back to Library' }, show: 'click', until: { visible: papers } },
      { say: 'That was the reader.' },
    ],
  },
  {
    id: 'discover',
    area: 'discover',
    title: 'Finding new papers',
    minutes: 1,
    appOnly: true,
    steps: [
      { say: 'Discover finds papers you do not have yet. Choose where to look: Local is your own library, Outside asks scholarly services, and Triage orders papers of your library by how they fit what you read.', target: { role: 'radiogroup', name: 'Where to look' } },
      { say: 'To search around papers, add the papers to start from here.', target: { role: 'button', name: 'Add papers' } },
      { say: 'How searching works says which services are asked and what is sent to them. Nothing is looked up before you search.', target: { role: 'button', name: 'How searching works' } },
      { say: 'Results come with the state of each service; you choose which papers to bring into your library.' },
    ],
  },
  {
    id: 'graph',
    area: 'graph',
    title: 'The graph',
    minutes: 1,
    steps: [
      { say: 'The graph shows your papers and the links between them.', target: { role: 'toolbar', name: 'Graph view' } },
      { say: 'Narrow it to some years, an author or a venue.', target: { role: 'spinbutton', name: 'From year' } },
      { say: 'Fit puts the whole graph on screen; zoom in and out beside it.', target: { role: 'button', name: 'Fit' }, show: 'click' },
      { say: 'How to read it says what each link means.', target: { role: 'button', name: 'How to read it' } },
      { say: 'That was the graph.' },
    ],
  },
  {
    id: 'wiki',
    area: 'wiki',
    title: 'The wiki',
    minutes: 1,
    steps: [
      { say: 'The wiki holds pages of your own, and a page made from your library for each paper and project.', target: { role: 'heading', name: 'Pages made from your library' } },
      { say: 'Search your pages by their words.', target: { role: 'textbox', name: 'Search pages' } },
      { say: 'New page starts one; you choose who can see it.', target: { role: 'button', name: 'New page' }, show: 'click', until: { visible: { role: 'dialog', name: 'New wiki page' } } },
      {
        say: 'Cancel closes it without making a page.',
        target: inDialog('New wiki page', { role: 'button', name: 'Cancel' }),
        show: 'click',
        until: { gone: { role: 'dialog', name: 'New wiki page' } },
      },
      { say: 'That was the wiki.' },
    ],
  },
  {
    id: 'ideas',
    area: 'ideas',
    title: 'Research ideas',
    minutes: 1,
    steps: [
      { say: 'Your research ideas, on a board from proposed to done.', target: { role: 'region', name: 'Idea board' } },
      { say: 'New idea asks for a title, the problem it answers and its project.', target: { role: 'button', name: 'New idea' }, show: 'click', until: { visible: { role: 'dialog', name: 'New research idea' } } },
      {
        say: 'Cancel closes it without making an idea.',
        target: inDialog('New research idea', { role: 'button', name: 'Cancel' }),
        show: 'click',
        until: { gone: { role: 'dialog', name: 'New research idea' } },
      },
      { say: 'That was the board of ideas.' },
    ],
  },
  {
    id: 'settings',
    area: 'settings',
    title: 'Settings',
    minutes: 1,
    steps: [
      { say: 'Settings are in sections, listed on the left.', target: { role: 'button', name: 'Appearance' } },
      {
        say: 'AI and privacy: whether AI is used, which model, and what may be sent where.',
        target: { role: 'button', name: 'AI and privacy' },
        show: 'click',
        until: { visible: { role: 'heading', name: 'AI and privacy' } },
      },
      {
        say: 'Backup and restore: where backups go, and making one now.',
        target: { role: 'button', name: 'Backup and restore' },
        show: 'click',
        until: { visible: { role: 'heading', name: 'Backup and restore' } },
      },
      { say: 'That was Settings. Every tour is in Help, under Tours.' },
    ],
  },
  {
    id: 'groups',
    area: 'sync',
    title: 'Working in a group',
    minutes: 1,
    appOnly: true,
    steps: [
      { say: 'Groups are here, beside the storage of your personal library. Your own library is never sent to a group.', target: { role: 'region', name: 'Groups' } },
      { say: 'Join with an invitation: paste the link or the text a group’s owner sent you.', target: { role: 'button', name: 'Join with an invitation' } },
      { say: 'Add a group you belong to: one you joined on another computer.', target: { role: 'button', name: 'Add a group you belong to' } },
      { say: 'Create a group on a server: ResearchBase leads you through it. Nothing is created or paid for without your action.', target: { role: 'button', name: 'Create a group on a server' } },
      { say: 'That was groups. The guide Running a research group, in Help, says more.' },
    ],
  },
];
