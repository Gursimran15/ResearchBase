import { tutorial, expect, PERSON, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { approve, createGroup, exchange, groupRow, invite, projectWithFiles, sha256, startLocalServer, toGroups, type LocalServer } from '../group';

/**
 * Joining a group from a member's own computer: the invitation, the check code, approval, and what the group then looks
 * like there. Video 13 shows the same from the side of the person who runs the group. The server is the real one, on
 * this computer, at an address only this computer reaches.
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
const CODE = 'tutorial-creator-code-0018';
let server: LocalServer | null = null;
let link = '';

tutorial({
  id: '18-joining',
  title: 'Joining a group from your computer',
  summary: 'For a member: join a group with the invitation you were sent, read the check code to the person who invited you, and find the group’s projects in your library once you are approved. Also: adding your groups on another computer of yours.',
  covers: ['feature:join-group', 'feature:check-code', 'feature:group-in-library', 'feature:attach-group'],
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
    link = await invite(me, GROUP);
    await toGroups(robin);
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

  d.chapter('The invitation');
  await d.say(`This is ${MEMBER}’s computer. The person who runs the group sent them an invitation, a link by e-mail or chat. It can be used once, and it expires.`);
  await robin.click(rp.getByRole('button', { name: 'Join with an invitation' }), { settle: 600 });
  const join = rp.getByRole('dialog', { name: 'Join a group' });
  await robin.click(join.getByLabel('Invitation link'), { settle: 100 });
  await join.getByLabel('Invitation link').fill(link);
  await d.say('Paste the link and continue. You don’t need an account anywhere else.', { during: () => robin.click(join.getByRole('button', { name: 'Continue' }), { settle: 800 }) });
  await join.getByLabel('Your name, as the group will see it').fill('');
  await robin.type(join.getByLabel('Your name, as the group will see it'), MEMBER);
  await robin.click(join.getByRole('button', { name: 'Join' }), { settle: 1500 });

  d.chapter('The check code');
  const row = groupRow(robin, GROUP);
  await expect(row.getByText('Waiting for approval')).toBeVisible({ timeout: 30_000 });
  const code = (await row.locator('strong.mono').innerText()).trim();
  await d.zoom(row.locator('strong.mono'), 1.6);
  await d.say('Now you wait for approval, and your screen shows a check code. Read it to the person who invited you, by phone or in person, never in the same message as the link. It shows them that the request is yours.');
  await d.unzoom();
  // The person who runs the group approves with that code, as video 13 shows; not recorded here.
  await approve(d.actors.get('me')!, GROUP, MEMBER, code);
  await d.say('Once they’ve typed the code, you’re a member. Your computer finds out at its next exchange, or straight away with Exchange now.', {
    during: () => robin.click(rp.getByRole('button', { name: 'Exchange now' }), { settle: 2000 }),
  });
  await expect(row.getByText('Joined')).toBeVisible({ timeout: 30_000 });
  await robin.highlight(row.getByText('Joined'));
  await robin.highlight(null);

  d.chapter('The group in your library');
  await robin.click(rp.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }), { settle: 800 });
  const group = rp.getByRole('group', { name: `Group ${GROUP}` });
  await d.say('The group appears in your library, below your own papers, with the projects you may see. Your own library stays yours, and nothing in it is shared until you share it.', {
    during: () => robin.highlight(group),
  });
  await robin.highlight(null);
  await robin.click(group.getByRole('button', { name: new RegExp(`^${PROJECT}`) }), { settle: 800 });
  await d.say('You choose what this computer keeps of the group with Keep here. Another video shows how.', { during: () => robin.point(rp.getByRole('button', { name: /^Keep here:/ })) });

  d.chapter('On another computer of yours');
  await toGroups(robin);
  await d.say('For groups you joined on another computer, Add a group you belong to adds them here from their server. A group you’ve never joined needs its invitation.', {
    during: () => robin.point(rp.getByRole('button', { name: 'Add a group you belong to' })),
  });
  await exchange(robin);
}
