import { tutorial, expect, PERSON, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { writeMaterials } from '../materials';
import { approve, createGroup, exchange, groupRow, invite, join, projectWithFiles, sha256, startLocalServer, toGroups, type LocalServer } from '../group';

/**
 * Selective synchronization from a member's side (REQ-SHR-04, REQ-SHR-05, REQ-SYNC-15): what this computer keeps of a
 * group, of one paper on its own, and the answer to "why is it here?". The group is made before the recording by the
 * steps video 13 shows; the server is the real one, on this computer.
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
const PAPER = 'Quiet Sync: Exchanging Notes Only When Asked';
const CODE = 'tutorial-creator-code-0017';
let server: LocalServer | null = null;

tutorial({
  id: '17-keep-and-why',
  title: 'What this computer keeps, and why a paper is here',
  summary: 'Each computer chooses what it keeps of a group: for the whole group, a project, a folder or one paper, from every file offline to nothing at all. Why is it here? says which setting decides for a paper, and lets you change it. Nobody else is affected.',
  covers: ['feature:selective-sync', 'feature:keep-per-paper', 'feature:why-is-it-here', 'feature:keep-precedence'],
  setup: async (d: Director) => {
    const me = await d.actor('me');
    const robin = await d.actor('robin');
    for (const [a, name] of [[me, PERSON], [robin, MEMBER]] as const) {
      await a.call('completeOnboarding', ['local']);
      await a.call('setDisplayName', [name]);
      await a.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
    }
    server = await startLocalServer(sha256(CODE));
    await createGroup(me, server.origin, GROUP, CODE, PERSON);
    await projectWithFiles(me, GROUP, PROJECT);
    const code = await join(robin, await invite(me, GROUP), GROUP, MEMBER);
    await approve(me, GROUP, MEMBER, code);
    const files = writeMaterials(`${me.dataDir}-materials`);
    const p = me.page;
    await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import PDFs/ }).click();
    await p.getByTestId('import-input').setInputFiles(files.pdfs);
    await p.getByRole('dialog', { name: 'Import PDFs' }).getByRole('button', { name: `Import ${files.pdfs.length}` }).click();
    await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toHaveCount(0, { timeout: 30_000 });
    // Shared once their details are read, so that the group gets their titles, not their file names.
    for (const title of ['Quiet Sync', 'Shared Margins']) {
      await expect(p.getByRole('row').filter({ hasText: title }).first()).toBeVisible({ timeout: 60_000 });
    }
    // Every paper shared with the group's project, as video 10 shows.
    await p.getByRole('checkbox', { name: /^Select all/ }).click();
    await p.getByRole('button', { name: 'Share with a group…' }).click();
    await p.getByRole('dialog', { name: /^Share \d+ papers with a group/ }).getByRole('button', { name: 'Copy to the group' }).click();
    await p.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();
    await exchange(me);
    await exchange(robin);
    await expect(groupRow(robin, GROUP).getByText('Joined')).toBeVisible({ timeout: 30_000 });
    const rp = robin.page;
    await rp.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await rp.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }).click();
    await expect(rp.getByRole('table', { name: 'The group’s papers' }).getByRole('row')).toHaveCount(files.pdfs.length + 1, { timeout: 30_000 });
  },
}, async (d) => {
  try {
    await body(d);
  } finally {
    server?.stop();
    server = null;
  }
});

async function body(d: Director): Promise<void> {
  const robin = await d.cut('robin');
  const rp = robin.page;
  const table = rp.getByRole('table', { name: 'The group’s papers' });
  const pick = (title: string) => table.getByRole('checkbox', { name: new RegExp(`^Select ${title.slice(0, 12)}`) });
  // Leaves exactly this paper selected, clicking only what must change, as a person would.
  const only = async (title: string) => {
    for (const other of [PAPER, 'Shared Margins: Annotating Papers Together in Small Groups']) {
      const box = pick(other);
      if ((await box.isChecked()) !== (other === title)) await robin.click(box);
    }
  };

  d.chapter('What this computer keeps');
  await d.say('This is a member’s computer, with a group’s project open. Each computer chooses for itself what it keeps of a group, and nobody else is affected.');
  await robin.click(rp.getByRole('button', { name: /^Keep here:/ }), { settle: 800 });
  const keep = rp.getByRole('dialog', { name: /^Keep on this computer:/ });
  await d.say('Always available offline keeps every file. On demand keeps a file once you’ve opened it. Online only opens files while the server answers. Metadata only keeps the details, and Excluded keeps nothing at all, not even the title.', {
    during: () => robin.highlight(keep.getByRole('group')),
  });
  await robin.highlight(null);
  await robin.click(keep.getByRole('radio', { name: /^On demand/ }));
  await robin.click(keep.getByRole('button', { name: 'Save' }), { settle: 1200 });

  d.chapter('One paper on its own');
  await only(PAPER);
  await robin.click(rp.getByRole('button', { name: 'Keep on this computer…' }), { settle: 800 });
  const one = rp.getByRole('dialog', { name: /^Keep on this computer: “Quiet Sync/ });
  await d.say('A paper can have a setting of its own. This one is always to be available offline, whatever its project keeps.', {
    during: () => robin.click(one.getByRole('radio', { name: /^Always available offline/ })),
  });
  await robin.click(one.getByRole('button', { name: 'Save' }), { settle: 1200 });
  await d.say('When a paper is in several places, the one that keeps the most counts, and a paper’s own setting comes before any of its places.');

  d.chapter('Why is it here?');
  await only(PAPER);
  await robin.click(rp.getByRole('button', { name: 'Why is it here?' }), { settle: 900 });
  const why = rp.getByRole('dialog', { name: /^Why is “Quiet Sync/ });
  await expect(why).toContainText('Always available offline');
  await d.say('Why is it here? tells you what this computer keeps of the paper, and which setting decides. Here, it’s the one set for this paper.', {
    during: () => robin.highlight(why.getByTestId('why-kept')),
  });
  await robin.highlight(null);
  await d.say('Change what is kept opens the same choice, just for this paper.', { during: () => robin.point(why.getByRole('button', { name: 'Change what is kept…' })) });
  await robin.click(why.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  const other = 'Shared Margins: Annotating Papers Together in Small Groups';
  await only(other);
  await robin.click(rp.getByRole('button', { name: 'Why is it here?' }), { settle: 900 });
  const whyOther = rp.getByRole('dialog', { name: /^Why is “Shared Margins/ });
  await expect(whyOther).toContainText('On demand');
  await d.say('Another paper follows its project. It’s On demand, because of the setting for this project.', { during: () => robin.highlight(whyOther.getByTestId('why-kept')) });
  await robin.highlight(null);
  await robin.click(whyOther.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  await toGroups(robin);
  await d.say('Sync and storage sets what computers keep where nothing else is set, and which kinds of content: PDFs, supplements, and what’s said in a group.', {
    during: () => robin.point(rp.getByText(/^What this computer keeps of groups:/)),
  });
}
