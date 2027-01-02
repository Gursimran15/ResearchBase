import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { expect, tourScene, tutorial, PERSON, type Actor, type Director } from '../tutorial';
import { repoRoot } from '../director';
import { TOURS } from '../../src/tours/tours';

/**
 * The group's administrator, from nothing to a member approved, with roles, a project, files and a member leaving.
 * The server is the real one ResearchBase prepares; for the video it runs on this computer instead of at Cloudflare,
 * which the narration says. Nothing here signs in anywhere else, and no Cloudflare page is shown.
 */
const SERVER = path.join(repoRoot, 'packages', 'server', 'dist', 'server.mjs');
const MEMBER = 'Robin Example';
let server: ChildProcess | null = null;

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((ok) => s.close(ok));
  return port;
}

async function startServer(folder: string): Promise<string> {
  const hash = fs.readFileSync(path.join(folder, 'creator-code.sha256'), 'utf8').trim();
  const port = await freePort();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-tutorial-server-'));
  // The key the wizard wrote and pinned, as the server at Cloudflare would hold it (D-131): another key is refused.
  fs.copyFileSync(path.join(folder, 'server-key.json'), path.join(data, 'server-key.json'));
  let log = '';
  server = spawn(process.execPath, [SERVER], { env: { ...process.env, RB_SERVER_DATA: data, RB_SERVER_PORT: String(port), RB_SIGN_IN: 'key', RB_CREATOR_CODE: hash }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [server.stdout, server.stderr]) s!.on('data', (b: Buffer) => { log += String(b); });
  await expect.poll(() => log, { timeout: 20_000 }).toContain('listening');
  return `http://127.0.0.1:${port}`;
}

async function toGroups(a: Actor): Promise<void> {
  await a.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' }).click();
  await expect(a.page.getByRole('heading', { name: 'Groups' })).toBeVisible();
}

let place = '';

tutorial({
  id: '13-group-admin',
  title: 'Run a group: the administrator’s tasks',
  summary: 'For the person who sets up the group: prepare its server with the wizard, create the group, invite a member, approve them with the check code they read out, give roles, make a project and allow files in it, and end someone’s access. The server runs on this computer for the video, not at Cloudflare.',
  covers: ['feature:server-wizard', 'feature:create-group', 'feature:invitation', 'feature:join-group', 'feature:check-code', 'failure:wrong-check-code', 'feature:roles', 'feature:group-project', 'feature:project-visibility', 'feature:file-policy', 'feature:remove-member', 'recovery:second-owner'],
  setup: async (d: Director) => {
    const me = await d.actor('me');
    await me.call('completeOnboarding', ['local']);
    await me.call('setDisplayName', [PERSON]);
    const robin = await d.actor('robin');
    await robin.call('completeOnboarding', ['local']);
    await robin.call('setDisplayName', [MEMBER]);
    for (const a of [me, robin]) {
      await a.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
      await toGroups(a);
    }
    place = fs.mkdtempSync(path.join(path.dirname(me.dataDir), 'server-place-'));
  },
}, async (d) => {
  try {
    await body(d);
  } finally {
    if (server && server.exitCode === null) server.kill();
    server = null;
  }
});

async function body(d: Director): Promise<void> {
  const me = d.on;
  const p = me.page;
  const create = p.getByRole('dialog', { name: 'Create a group' });

  d.chapter('Groups');
  // The groups tour's own steps (one source with the tour, ADR 0053 §4).
  await tourScene(d, 'groups', { steps: [0, 1, 2, 3] });

  d.chapter('A server for the group');
  await d.say('A group on a server shares its papers through that server. This video is for the one person who sets it up. Everyone else only joins.');
  await me.click(p.getByRole('button', { name: 'Create a group on a server' }), { settle: 700 });
  await d.say('If you don’t have a server yet, choose No, I want to run one. The wizard prepares it.', { during: () => me.click(create.getByLabel('No, I want to run one')) });
  await d.say('Cloudflare is recommended. It runs the server on the internet, usually at no cost for a small group. One of the group’s computers can run it instead.', {
    during: () => me.highlight(create.getByLabel('At Cloudflare, prepared by ResearchBase (recommended for a group)')),
  });
  await me.highlight(null);
  await me.type(create.getByLabel('Name of the server'), 'reading-group');
  await me.answerOpenDialog([place]);
  await me.click(create.getByRole('button', { name: 'Choose a folder and prepare…' }), { settle: 1500 });
  await expect(create.getByText(/The folder is ready/)).toBeVisible({ timeout: 30_000 });
  await d.say('ResearchBase writes a folder with the server, its keys and one script, and sends nothing anywhere.');
  await d.say('At Cloudflare, you’d now make an account, run the script once with node deploy dot m j s, and paste the address it prints. Cloudflare’s own pages aren’t shown in this video.', {
    during: () => me.highlight(create.getByLabel('Deploy commands')),
  });
  await me.highlight(null);
  const origin = await startServer(path.join(place, 'reading-group'));
  await d.say('For this video, the same server runs on this computer instead, at an address starting with 127.0.0.1, which only this computer can reach.');

  d.chapter('Create the group');
  await me.type(create.getByLabel('Address of the server'), origin);
  await me.type(create.getByLabel('Name of the group'), 'Reading group');
  await create.getByLabel('Your name, as the group will see it').fill('');
  await me.type(create.getByLabel('Your name, as the group will see it'), PERSON);
  await me.click(create.getByRole('button', { name: 'Create the group' }), { settle: 1500 });
  const done = create.getByRole('region', { name: 'The group was created' });
  await expect(done).toBeVisible({ timeout: 30_000 });
  await d.say('The group now exists, with you as its owner, and the wizard lists what comes next.');
  await d.zoom(done.getByText(/Make a second owner/), 1.4);
  await d.say('Most important, make a second owner as soon as one member is approved. Your key is only on this computer, so if this computer is lost, a second owner keeps the group running.');
  await d.unzoom();
  await d.say('And keep the server’s key and operator token from the folder somewhere safe, apart from this computer.');
  await me.click(create.getByRole('button', { name: 'Done' }));

  d.chapter('Invite a member');
  const group = p.getByRole('listitem').filter({ hasText: 'Reading group' }).first();
  await me.click(group.getByRole('button', { name: 'Members and projects…' }), { settle: 800 });
  const admin = p.getByRole('dialog', { name: /Reading group/ });
  await me.click(admin.getByRole('button', { name: 'Make an invitation' }), { settle: 800 });
  const invitation = await admin.getByLabel('Invitation link, shown only now').inputValue();
  await d.say('An invitation is a link, and it’s shown only now. Copy it and send it to the person by e-mail or chat. It can be used once, and it expires.', {
    during: () => me.highlight(admin.getByLabel('Invitation link, shown only now')),
  });
  await me.highlight(null);
  await me.click(admin.getByRole('button', { name: 'Close' }).first());

  d.chapter('On the member’s computer');
  const robin = await d.cut('robin');
  const rp = robin.page;
  await d.say(`This is ${MEMBER}’s computer. They choose Join with an invitation, and paste the link.`, {
    during: () => robin.click(rp.getByRole('button', { name: 'Join with an invitation' }), { settle: 600 }),
  });
  const join = rp.getByRole('dialog', { name: 'Join a group' });
  await robin.click(join.getByLabel('Invitation link'), { settle: 100 });
  await join.getByLabel('Invitation link').fill(invitation);
  await robin.click(join.getByRole('button', { name: 'Continue' }), { settle: 800 });
  await d.say('They don’t need an account anywhere else. They give the name the group will see, and join.');
  await join.getByLabel('Your name, as the group will see it').fill('');
  await robin.type(join.getByLabel('Your name, as the group will see it'), MEMBER);
  await robin.click(join.getByRole('button', { name: 'Join' }), { settle: 1500 });
  const rGroup = rp.getByRole('listitem').filter({ hasText: 'Reading group' }).first();
  await expect(rGroup.getByText('Waiting for approval')).toBeVisible({ timeout: 30_000 });
  const code = (await rGroup.locator('strong.mono').innerText()).trim();
  await d.zoom(rGroup.locator('strong.mono'), 1.6);
  await d.say('Now they wait for approval, and their screen shows a check code. They read it out to you, by phone or in person, never in the same message as the link.');
  await d.unzoom();

  d.chapter('Approve with the check code');
  await d.cut('me');
  await me.click(group.getByRole('button', { name: 'Members and projects…' }), { settle: 800 });
  const row = admin.getByRole('listitem', { name: MEMBER });
  await d.say('In Members, the new person is waiting. Choose Approve, and type the code they read to you.', { during: () => me.click(row.getByRole('button', { name: 'Approve…' })) });
  const typed = row.getByLabel(/read you the check code/);
  await me.type(typed, '1234-5678-0000-0000');
  await me.click(row.getByRole('button', { name: 'Approve', exact: true }), { settle: 800 });
  await d.say('A code that doesn’t match is refused. That protects the group from someone who got hold of the link.', { during: () => me.highlight(admin.getByRole('alert')) });
  await me.highlight(null);
  await me.type(typed, code, { clear: true });
  await me.click(row.getByRole('button', { name: 'Approve', exact: true }), { settle: 1000 });
  await expect(admin.getByRole('status').filter({ hasText: `${MEMBER} is a member now.` })).toBeVisible();
  await d.say(`With the right code, ${MEMBER} becomes a member. Their computer finds out at its next exchange.`);
  await d.cut('robin');
  await robin.click(rp.getByRole('button', { name: 'Exchange now' }), { settle: 2000 });
  await expect(rGroup.getByText('Joined')).toBeVisible({ timeout: 30_000 });
  await d.say('Joined.', { during: () => robin.highlight(rGroup.getByText('Joined')) });
  await robin.highlight(null);

  d.chapter('Roles, projects and files');
  await d.cut('me');
  await d.say('Each member has a role. A researcher shares and reads. An admin also invites and approves. And an owner can do everything, including making another member an owner.', {
    during: () => me.point(row.getByRole('combobox', { name: `Role of ${MEMBER}` })),
  });
  await me.type(admin.getByLabel('New project'), 'Shared reading');
  await me.click(admin.getByRole('button', { name: 'Create the project' }), { settle: 1000 });
  const project = admin.getByRole('list', { name: 'Projects' }).getByRole('listitem', { name: 'Shared reading' });
  await d.say('Papers are shared through projects. Everyone in the group sees a new project, and Who sees it can narrow that to some members, or to its owner.', {
    during: () => me.highlight(project),
  });
  await me.highlight(null);
  await d.say('Files aren’t shared until you allow them. Here, any member who sees the project may share PDFs in it, though each person still confirms they may pass a file on.', {
    during: async () => {
      await me.point(admin.getByRole('combobox', { name: 'Files in Shared reading' }));
      await admin.getByRole('combobox', { name: 'Files in Shared reading' }).selectOption('any-audience');
      await me.click(admin.getByRole('button', { name: 'Change whether files may be shared in Shared reading' }));
    },
  });

  d.chapter('When someone leaves');
  await d.say('When someone leaves the group or loses their computer, remove them. Their computer stops receiving anything new, and removes the group’s papers and files at its next exchange. Their own library stays theirs.', {
    during: () => me.click(row.getByRole('button', { name: 'Remove…' })),
  });
  await me.click(p.getByRole('dialog', { name: `Remove ${MEMBER} from the group?` }).getByRole('button', { name: 'Remove from the group' }), { settle: 1200 });
  await d.cut('robin');
  await robin.click(rp.getByRole('button', { name: 'Exchange now' }), { settle: 2000 });
  await expect(rGroup.getByText('Access ended')).toBeVisible({ timeout: 30_000 });
  await d.say('On their computer, the group now says Access ended. With a new computer, they’re invited again.', { during: () => robin.highlight(rGroup.getByText('Access ended')) });
  await robin.highlight(null);
}
