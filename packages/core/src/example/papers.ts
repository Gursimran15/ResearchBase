/**
 * The papers of the example workspace (REQ-REL-03). All of it is invented for ResearchBase: the authors, the venue, the
 * measurements and what they show. Each page says so. They are written to be read critically: two of them disagree, and
 * one claims more than it measured.
 */
export interface ExamplePaper {
  key: 'waiting' | 'groups' | 'paragraphs' | 'readers';
  title: string;
  authors: { given: string; family: string }[];
  year: number;
  /** A heading starts with `# `, a table's rows are lists, a figure is a list of bars; everything else is a paragraph. */
  body: ExampleBlock[];
}
export type ExampleBlock = string | { table: string[][]; caption: string } | { bars: [label: string, value: number][]; caption: string };

export const EXAMPLE_VENUE = 'Invented Workshop on Examples';
export const EXAMPLE_NOTE = 'Invented example, made for ResearchBase. Not research: no such authors, venue or measurements exist.';

const REF = {
  waiting: 'A. Example and B. Sample. Waiting Pays: Batching Changes in Offline Notebooks. Invented Workshop on Examples, 2021.',
  paragraphs: 'E. Template and A. Example. Merging Shared Notes by Paragraph. Invented Workshop on Examples, 2022.',
  groups: 'C. Placeholder and D. Specimen. When Waiting Hurts: Batching in Larger Groups. Invented Workshop on Examples, 2023.',
};

export const EXAMPLE_PAPERS: readonly ExamplePaper[] = [
  {
    key: 'waiting', title: 'Waiting Pays: Batching Changes in Offline Notebooks', year: 2021,
    authors: [{ given: 'Ada', family: 'Example' }, { given: 'Ben', family: 'Sample' }],
    body: [
      '# Abstract',
      'Shared notebooks send every change to a server at once. We ask what happens when a notebook waits a little and sends its changes together. In a study with four small groups, a waiting time of 30 seconds reduced the number of requests by 62 percent. The number of conflicts did not change. We conclude that notebooks should wait.',
      '# 1 Introduction',
      'People who write together expect to see each other\'s changes soon. Most notebooks therefore send each change as it is made. This is simple, but it costs requests, and a computer on a weak connection spends much of its time waiting for answers.',
      'A notebook can also collect changes for a moment and send them together. We call this batching. The question is how long a notebook can wait before the people who use it are disturbed.',
      '# 2 Method',
      'Four groups of three people wrote shared notes for two weeks. In the first week their notebooks sent each change at once. In the second week they waited for 30 seconds after the first change and then sent everything together.',
      'We counted requests and conflicts. A conflict is a change that the server could not accept because another person had changed the same note in the meantime.',
      '# 3 Results',
      'Table 1 shows the counts. Batching reduced the number of requests by 62 percent. The number of conflicts stayed the same.',
      { table: [['Week', 'Waiting time', 'Requests', 'Conflicts'], ['1', 'none', '18,400', '41'], ['2', '30 seconds', '6,990', '42']], caption: 'Table 1: Requests and conflicts of all four groups in one week.' },
      { bars: [['none', 18400], ['30 s', 6990]], caption: 'Figure 1: Requests in one week, without waiting and with 30 seconds.' },
      '# 4 Discussion',
      'Waiting saves requests and does no harm. We expect the same for groups of any size, because people rarely edit the same note at the same moment.',
      '# 5 Conclusion',
      'A shared notebook should wait for about 30 seconds before it sends changes. The saving is large and we saw no cost.',
    ],
  },
  {
    key: 'paragraphs', title: 'Merging Shared Notes by Paragraph', year: 2022,
    authors: [{ given: 'Eli', family: 'Template' }, { given: 'Ada', family: 'Example' }],
    body: [
      '# Abstract',
      'When two people change the same note, most notebooks ask one of them to choose. We compare the two versions paragraph by paragraph instead. In 300 recorded conflicts, 91 percent needed no decision, because the two people had changed different paragraphs.',
      '# 1 Introduction',
      'A conflict interrupts people. It asks them to compare two texts that they did not expect to differ. Waiting before sending changes [1] saves requests, but each conflict that remains still has to be solved by a person.',
      '# 2 Approach',
      'We keep the last version that both people had seen. From it we find out which paragraphs each of them changed. If these are different paragraphs, both changes are kept. If they are the same, both people see the two texts side by side.',
      '# 3 Evaluation',
      'We replayed 300 conflicts that were recorded in an earlier study. In 273 of them the two people had changed different paragraphs. We then read all 273 merged notes. In four of them the result contradicted itself, because a paragraph relied on a sentence that the other person had removed.',
      { table: [['Outcome', 'Conflicts', 'Share'], ['Merged, reads well', '269', '90 %'], ['Merged, contradicts itself', '4', '1 %'], ['Shown to a person', '27', '9 %']], caption: 'Table 1: What became of 300 recorded conflicts.' },
      '# 4 Limitations',
      'All conflicts came from groups of three people. The notes were short. In longer notes a contradiction between two paragraphs may be harder to notice.',
      '# 5 Conclusion',
      'Merging by paragraph removes most conflicts. A merged note should still be marked, so that somebody reads it.',
      '# References',
      `[1] ${REF.waiting}`,
    ],
  },
  {
    key: 'groups', title: 'When Waiting Hurts: Batching in Larger Groups', year: 2023,
    authors: [{ given: 'Cleo', family: 'Placeholder' }, { given: 'Dan', family: 'Specimen' }],
    body: [
      '# Abstract',
      'Earlier work found that notebooks can wait for 30 seconds before they send changes, without more conflicts. That study looked at groups of three. We repeated it with groups of three, eight and fifteen people. With eight people the number of conflicts doubled, and with fifteen it was five times as high.',
      '# 1 Introduction',
      'Batching is now common in shared notebooks. The evidence for it comes from a study with groups of three people [1], whose authors expected the same for groups of any size. We are not aware of a test of this expectation.',
      '# 2 Method',
      'We used the same notebook and the same waiting time as the earlier study. Two groups of each size wrote for two weeks, one week without waiting and one week with 30 seconds. We counted conflicts for each person and day, so that groups of different size can be compared.',
      '# 3 Results',
      'For groups of three we found no difference, as the earlier study did. With eight people waiting doubled the number of conflicts. With fifteen people it was five times as high.',
      { bars: [['3 people', 1], ['8 people', 2], ['15 people', 5]], caption: 'Figure 1: Conflicts with waiting, as a multiple of those without.' },
      { table: [['People', 'Without waiting', '30 seconds'], ['3', '0.5', '0.5'], ['8', '0.6', '1.2'], ['15', '0.8', '4.0']], caption: 'Table 1: Conflicts for each person and day.' },
      '# 4 Discussion',
      'A longer wait gives other people more time to change the same note. In a small group this rarely happens. In a large group somebody is nearly always writing. Merging by paragraph [2] might remove many of these conflicts, but we did not test it.',
      '# 5 Limitations',
      'There were only two groups of each size. All of them knew that they were being studied.',
      '# 6 Conclusion',
      'The right waiting time depends on the size of the group. A fixed value of 30 seconds is too long for eight people or more.',
      '# References',
      `[1] ${REF.waiting}`,
      `[2] ${REF.paragraphs}`,
    ],
  },
  {
    key: 'readers', title: 'What People Expect When Two of Them Edit a Note', year: 2024,
    authors: [{ given: 'Fay', family: 'Standin' }],
    body: [
      '# Abstract',
      'Designers of shared notebooks decide what happens when two people change the same note. We asked 24 people what they expect. Most of them accept a delay. Almost nobody accepts that their own words disappear without a message.',
      '# 1 Introduction',
      'Studies of shared notebooks count requests and conflicts [1, 3]. They say little about what people notice. A conflict that is solved well may go unnoticed, and one that is solved silently may cost trust.',
      '# 2 Method',
      'We interviewed 24 people who share notes at work. Each of them saw five short scenes in which two people change one note, and told us what should happen next.',
      '# 3 Findings',
      'In total 19 of 24 people said that a delay of a minute is fine, as long as the notebook shows it. 23 of 24 said that their own words must never be removed without a message. Only six wanted to be asked each time.',
      'Opinions about automatic merging [2] were divided. People liked it when they could see afterwards what had been merged.',
      '# 4 Limitations',
      'People told us what they expect. We did not watch what they do.',
      '# 5 Conclusion',
      'A notebook may wait and it may merge, but it must say so. What people do not forgive is silence.',
      '# References',
      `[1] ${REF.waiting}`,
      `[2] ${REF.paragraphs}`,
      `[3] ${REF.groups}`,
    ],
  },
];
