import { tutorial, expect, PERSON, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { writeMaterials } from '../materials';
import { approve, createGroup, exchange, groupRow, invite, join, projectWithFiles, sha256, startLocalServer, toGroups, type LocalServer } from '../group';

/**
 * Working as a group, from a member's side: a paper and its PDF shared, saved on another computer, what each computer
 * keeps, and working while the server cannot be reached. The group is made before the recording by the same steps
 * video 13 shows; the server is the real one, on this computer.
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
const PAPER = 'Reading in Passes: How Far to Read Before Deciding';
const CODE = 'tutorial-creator-code-0001';
let server: LocalServer | null = null;

tutorial({
  id: '10-group-work',
  title: 'Working as a group',
  summary: 'Share a paper and its PDF with your group, open it on another member’s computer, choose what each computer keeps, and keep working when the group’s server cannot be reached. The group’s server runs on this computer for the video.',
  covers: ['feature:share-paper', 'feature:share-file', 'feature:file-permission', 'feature:save-shared-file', 'feature:selective-sync', 'feature:exchange', 'recovery:server-unreachable', 'feature:offline-group-files'],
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
    await exchange(robin);
    await expect(groupRow(robin, GROUP).getByText('Joined')).toBeVisible({ timeout: 30_000 });
    const files = writeMaterials(`${me.dataDir}-materials`);
    const p = me.page;
    await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import a folder/ }).click();
    await p.getByTestId('import-input').setInputFiles(files.folder);
    await p.getByRole('dialog', { name: 'Import a folder' }).getByRole('button', { name: /^Import \d+$/ }).click();
    await expect(p.getByRole('dialog', { name: 'Import a folder' })).toHaveCount(0, { timeout: 30_000 });
    await robin.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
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
  const me = d.on;
  const p = me.page;

  d.chapter('Your library and the group’s');
  await d.say('Your own library stays yours: nothing in it is shared until you share it. A group you belong to appears below it, with its projects.', {
    during: () => me.highlight(p.getByRole('group', { name: `Group ${GROUP}` })),
  });
  await me.highlight(null);

  d.chapter('Share a paper');
  await me.click(p.getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 16)}`) }));
  await me.click(p.getByRole('button', { name: 'Share with a group…' }), { settle: 800 });
  const share = p.getByRole('dialog', { name: 'Share 1 paper with a group' });
  await d.say('Share with a group copies the paper’s details into one of the group’s projects. Your own copy, with your private notes, stays as it is.', { during: () => me.highlight(share) });
  await me.highlight(null);
  await me.click(share.getByRole('button', { name: 'Copy to the group' }), { settle: 1500 });
  await me.click(p.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last());

  d.chapter('Share its PDF');
  await me.click(p.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }), { settle: 800 });
  await me.click(p.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 16)}`) }));
  await me.click(p.getByRole('button', { name: 'Files…' }), { settle: 800 });
  const files = p.getByRole('dialog', { name: /^Files of/ });
  await d.say('The PDF is shared separately, because not every PDF may be passed on. You say why this one may be. Here, it’s the group’s own work.', {
    during: async () => {
      await me.point(files.getByRole('combobox', { name: 'Why may it be passed on?' }));
      await files.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
    },
  });
  await me.click(files.getByRole('checkbox', { name: /I confirm/ }));
  await me.click(files.getByRole('button', { name: 'Share the file' }), { settle: 1500 });
  await expect(files.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await d.say('The file goes to the group’s server. Only members who see this project can fetch it, and only while they’re members.');
  await me.click(files.getByRole('button', { name: 'Close' }).last());
  await toGroups(me);
  await me.click(p.getByRole('button', { name: 'Exchange now' }), { settle: 2000 });
  await d.say('Exchanges happen on their own, shortly after a change and every five minutes. Exchange now does one straight away.', { during: () => me.highlight(groupRow(me, GROUP).getByRole('status')) });
  await me.highlight(null);

  d.chapter('On another member’s computer');
  const robin = await d.cut('robin');
  const rp = robin.page;
  await exchange(robin);
  await robin.click(rp.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }));
  await robin.click(rp.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }), { settle: 800 });
  await d.say(`On ${MEMBER}’s computer, the paper shows up in the project after the next exchange.`, {
    during: () => robin.highlight(rp.getByRole('table', { name: 'The group’s papers' })),
  });
  await robin.highlight(null);
  await robin.click(rp.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 16)}`) }));
  await robin.click(rp.getByRole('button', { name: 'Files…' }), { settle: 800 });
  const theirs = rp.getByRole('dialog', { name: /^Files of/ });
  const row = theirs.getByRole('listitem').filter({ hasText: '.pdf' }).first();
  await d.say('Its file is listed along with who shared it. Save a copy fetches it and keeps it on this computer.', { during: () => robin.click(row.getByRole('button', { name: 'Save a copy…' }), { settle: 1500 }) });
  await expect(row.getByText('Kept on this computer')).toBeVisible({ timeout: 60_000 });
  await robin.click(theirs.getByRole('button', { name: 'Close' }).last());

  d.chapter('What this computer keeps');
  await robin.click(rp.getByRole('button', { name: /^Keep here:/ }), { settle: 800 });
  const keep = rp.getByRole('dialog', { name: /^Keep on this computer:/ });
  await d.say('Each computer chooses what it keeps of a group: for the whole group, a project, a folder, or a single paper. Nobody else is affected.', { during: () => robin.highlight(keep.getByRole('group')) });
  await robin.highlight(null);
  await robin.click(keep.getByRole('radio', { name: /^Always available offline/ }));
  await d.say('Always available offline fetches every file on its own, so the project opens without the server. On demand keeps a file once you’ve opened it, and the other choices keep only the details.');
  await robin.click(keep.getByRole('button', { name: 'Save' }), { settle: 1500 });

  d.chapter('When the server cannot be reached');
  await server!.pause();
  await toGroups(robin);
  await robin.click(rp.getByRole('button', { name: 'Exchange now' }), { settle: 3000 });
  const status = groupRow(robin, GROUP).getByRole('status');
  await d.say('Here, the group’s server is switched off, as if its computer were down or you were travelling. ResearchBase says it couldn’t reach it, and keeps working with what this computer holds.', {
    during: () => robin.highlight(status),
  });
  await robin.highlight(null);
  await robin.click(rp.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }));
  await robin.click(rp.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }), { settle: 800 });
  await robin.click(rp.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 16)}`) }));
  await robin.click(rp.getByRole('button', { name: 'Files…' }), { settle: 800 });
  await d.say('The group’s paper is still here, and its PDF opens from this computer, even with the server off.', {
    during: () => robin.click(rp.getByRole('dialog', { name: /^Files of/ }).getByRole('button', { name: /^Read reading-in-passes/ }), { settle: 2500 }),
  });
  await expect(rp.locator('[data-pdf-page]').first()).toBeVisible({ timeout: 20_000 });
  await d.say('Anything you change is kept here, and sent at the first exchange once the server answers again.');
  await server!.resume();
  await exchange(robin);
  await d.say('Once the server is back, the next exchange catches up on its own. Nothing is lost on either side.', { during: () => robin.highlight(groupRow(robin, GROUP).getByRole('status')) });
  await robin.highlight(null);
}
