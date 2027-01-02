import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tutorial, expect, PERSON, type Actor, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { toGroups } from '../group';
import { FolderSync } from '../folderSync';

/**
 * A group in a folder that Google Drive, OneDrive or SharePoint keeps on each computer (ADR 0062, goal §3 and §10):
 * making it, the recovery code, the invitation, joining from another computer, the check code, approval, and adding
 * another computer of one's own. Each computer has its own copy of the folder; a small program stands in for the
 * provider's application and keeps the copies in step (`folderSync.ts`). Nothing reaches Google, Microsoft or a
 * network, and the narration says so.
 */
const GROUP = 'Reading group';
const MEMBER = 'Robin Example';
let sync: FolderSync | null = null;
const folders: Record<string, string> = {};

const exchange = (a: Actor) => a.page.getByRole('button', { name: /Exchange now/ }).first();

tutorial({
  id: '19-folder-group',
  title: 'A group in Google Drive, OneDrive or SharePoint',
  summary: 'Make a group in a folder that Google Drive, OneDrive or SharePoint keeps on your computer: no server, no account with us. Keep the recovery code, invite someone, read them the check code, approve them, and add another computer of your own. In this video a small program stands in for the provider’s application: nothing goes to Google or Microsoft.',
  covers: ['feature:folder-group-create', 'feature:folder-group-providers', 'feature:folder-group-limits', 'feature:recovery-code', 'feature:folder-group-join', 'feature:check-code', 'feature:folder-group-approve', 'feature:folder-group-second-computer'],
  setup: async (d: Director) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-tutorial-folders-'));
    for (const who of ['me', 'robin', 'laptop']) folders[who] = path.join(root, who, 'My Drive', GROUP);
    sync = new FolderSync(folders);
    sync.start();
    const me = await d.actor('me');
    const robin = await d.actor('robin');
    const laptop = await d.actor('laptop');
    for (const [a, name] of [[me, PERSON], [robin, MEMBER], [laptop, PERSON]] as const) {
      await a.call('completeOnboarding', ['local']);
      await a.call('setDisplayName', [name]);
      await a.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
      await toGroups(a);
    }
  },
}, async (d) => {
  try {
    await body(d);
  } finally {
    sync?.stop();
    sync = null;
  }
});

async function body(d: Director): Promise<void> {
  const me = await d.cut('me');
  const p = me.page;

  d.chapter('No server needed');
  await d.say('A research group can work through a folder that Google Drive, OneDrive or SharePoint keeps on each of its computers. There’s no server to run, and no account with us. The provider’s own application copies the folder between the computers.');
  await d.say('In this video, three computers are shown on one, and a small program stands in for the provider’s application. Nothing goes to Google or Microsoft.');
  await me.click(p.getByRole('button', { name: 'Create a group in a shared folder' }), { settle: 800 });
  const create = p.getByRole('dialog', { name: 'Create a group in a shared folder' });

  d.chapter('Google Drive, OneDrive or SharePoint');
  await d.say('First, choose where the folder lives. The steps below follow your choice.', { during: () => me.click(create.getByLabel('OneDrive'), { settle: 600 }) });
  await d.say('For OneDrive, you make a new folder in OneDrive in File Explorer, and choose Always keep on this device, so its files stay on the computer.', { during: () => me.highlight(create.getByText(/Always keep on this device/).first()) });
  await me.highlight(null);
  await me.click(create.getByLabel('SharePoint'), { settle: 600 });
  await d.say('For SharePoint, you sync a folder of a document library, so that it appears in File Explorer.', { during: () => me.highlight(create.getByText(/document library of a SharePoint site/)) });
  await me.highlight(null);
  await me.click(create.getByLabel('Google Drive'), { settle: 600 });
  await d.say('For Google Drive, you install Google Drive for desktop, and make a new, empty folder for the group in My Drive.', { during: () => me.highlight(create.getByText(/Install Google Drive for desktop/)) });
  await me.highlight(null);
  const trusted = create.getByText(/Trusted shared-folder mode/).first();
  await d.zoom(trusted, 1.4);
  await d.say('ResearchBase calls this trusted shared-folder mode. Read what it promises. The group’s papers, notes and names are encrypted in the folder, but everyone you share the folder with can see that the group exists, and the provider keeps its own copies. A server gives more control, but this way needs none.');
  await d.unzoom();
  await d.say('And read its limits. Most importantly, removing someone from the group doesn’t take the folder away. You also stop sharing it with them in your provider.', { during: () => me.highlight(create.getByText(/^Limits:/)) });
  await me.highlight(null);

  d.chapter('Making the group');
  await me.type(create.getByLabel('Name of the group'), GROUP);
  await create.getByLabel('Your name, as the others will see it').fill('');
  await me.type(create.getByLabel('Your name, as the others will see it'), PERSON);
  await me.answerOpenDialog([folders.me!]);
  await d.say('Choose the folder. Your system’s folder window opens, and you pick the empty folder you made in My Drive.', {
    during: () => me.click(create.getByRole('button', { name: 'Choose the folder and create' }), { settle: 1500 }),
  });
  const ready = p.getByRole('dialog', { name: 'Your group is ready' });
  await expect(ready).toBeVisible({ timeout: 30_000 });

  d.chapter('The recovery code');
  await d.say('Your group is ready. Its recovery code brings it back if every computer of yours is lost. Write it down on paper and keep it away from this computer. ResearchBase doesn’t keep it.', {
    during: () => me.highlight(ready.getByLabel('Recovery code', { exact: true })),
  });
  await me.highlight(null);
  await me.click(ready.getByLabel(/I have kept the recovery code/), { settle: 300 });

  d.chapter('Inviting someone');
  await me.click(ready.getByLabel(/Member: reads and adds/), { settle: 300 });
  await me.click(ready.getByRole('button', { name: 'Make an invitation' }), { settle: 800 });
  const invitation = await ready.getByLabel('Invitation code', { exact: true }).inputValue();
  await d.say('First, share the folder with the person in Google Drive, as the steps say. Then send them the invitation, which is a code, by e-mail or chat. They need both.', {
    during: () => me.highlight(ready.getByText(/Share the folder/).first()),
  });
  await me.highlight(null);
  await me.click(ready.getByRole('button', { name: 'Done' }), { settle: 800 });
  const card = p.getByRole('listitem', { name: GROUP });
  await d.say('The group is now on this computer, along with the folder it uses.', { during: () => me.highlight(card) });
  await me.highlight(null);

  d.chapter('Joining from another computer');
  const robin = await d.cut('robin');
  const rp = robin.page;
  await d.say(`This is ${MEMBER}’s computer. They’ve accepted the shared folder in Google Drive, and it’s on their computer, under My Drive.`);
  await robin.click(rp.getByRole('button', { name: 'Join a group in a shared folder' }), { settle: 800 });
  const join = rp.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await robin.click(join.getByLabel('OneDrive'), { settle: 600 });
  await d.say('With OneDrive or SharePoint, you add a shortcut to the shared folder in My files instead, and keep it on this device. The steps follow your choice here too.', { during: () => robin.highlight(join.getByText(/Add shortcut to My files/).first()) });
  await robin.highlight(null);
  await robin.click(join.getByLabel('Google Drive'), { settle: 400 });
  await robin.click(join.getByLabel('Invitation code', { exact: true }), { settle: 100 });
  await join.getByLabel('Invitation code', { exact: true }).fill(invitation);
  await join.getByLabel('Your name, as the others will see it').fill('');
  await robin.type(join.getByLabel('Your name, as the others will see it'), MEMBER);
  await robin.answerOpenDialog([folders.robin!]);
  await d.say('Paste the invitation, give your name, and choose the group’s folder on this computer.', {
    during: () => robin.click(join.getByRole('button', { name: 'Choose the folder and ask to join' }), { settle: 1500 }),
  });
  const told = rp.getByRole('dialog', { name: /Read the check code/ });
  await expect(told).toBeVisible({ timeout: 30_000 });
  const check = (await told.getByLabel('Check code', { exact: true }).textContent())!.trim();
  await d.zoom(told.getByLabel('Check code', { exact: true }), 1.6);
  await d.say('Read this check code to the person who invited you, by phone or in person, never in the same message as the invitation. It shows them that the request is yours.');
  await d.unzoom();
  await robin.click(told.getByRole('button', { name: 'Done' }), { settle: 600 });

  d.chapter('Approving');
  await d.cut('me');
  await d.say('Back on the first computer, the request arrives through the folder.', { during: () => me.click(exchange(me), { settle: 2500 }) });
  await me.click(card.getByRole('button', { name: 'Requests to join…' }), { settle: 800 });
  const requests = p.getByRole('dialog', { name: /Requests to join/ });
  await expect(requests).toContainText(`${MEMBER} asks to join as a member`, { timeout: 30_000 });
  await me.type(requests.getByLabel('Check code they read to you'), check);
  await d.say('Type the code they read to you, and approve. A wrong code is refused.', { during: () => me.click(requests.getByRole('button', { name: 'Approve' }), { settle: 1200 }) });
  await expect(requests).toContainText(`${MEMBER} was approved`);
  await me.click(requests.getByRole('button', { name: 'Close' }).last(), { settle: 600 });

  await d.cut('robin');
  const rowRobin = rp.getByRole('listitem', { name: GROUP });
  await d.say(`On ${MEMBER}’s computer, the approval arrives through the folder too.`, {
    during: async () => {
      await expect(async () => {
        await rp.getByRole('button', { name: /Exchange now/ }).first().click();
        await expect(rowRobin).toContainText('Joined', { timeout: 2_000 });
      }).toPass({ timeout: 60_000 });
    },
  });
  await robin.highlight(rowRobin.getByText('Joined').first());
  await robin.highlight(null);
  await robin.click(rowRobin.getByRole('button', { name: 'People…' }), { settle: 800 });
  const people = rp.getByRole('dialog', { name: /People of/ });
  await d.say('People lists everyone in the group, with their role. Being in the group isn’t the same as having the folder. The folder is shared in Google Drive, and the group’s keys are given here.', { during: () => robin.highlight(people.getByRole('list').first()) });
  await robin.highlight(null);
  await robin.click(people.getByRole('button', { name: 'Close' }).last(), { settle: 600 });

  d.chapter('Another computer of your own');
  await d.cut('me');
  await d.say('Your laptop joins as you, not as a new member. Make a code for it from a computer that’s already in the group.', {
    during: () => me.click(card.getByRole('button', { name: 'Add another of my computers…' }), { settle: 800 }),
  });
  const device = p.getByRole('dialog', { name: /Add another of your computers/ });
  await me.click(device.getByRole('button', { name: 'Make a code for my other computer' }), { settle: 800 });
  const code = await device.getByLabel('Invitation code', { exact: true }).inputValue();
  await me.click(device.getByRole('button', { name: 'Done' }), { settle: 600 });
  const laptop = await d.cut('laptop');
  const lp = laptop.page;
  await laptop.click(lp.getByRole('button', { name: 'Join a group in a shared folder' }), { settle: 800 });
  const join2 = lp.getByRole('dialog', { name: 'Join a group in a shared folder' });
  await join2.getByLabel('Invitation code', { exact: true }).fill(code);
  await join2.getByLabel('Your name, as the others will see it').fill('');
  await laptop.type(join2.getByLabel('Your name, as the others will see it'), 'Laptop');
  await laptop.answerOpenDialog([folders.laptop!]);
  await d.say('On the laptop, it’s the same steps: the code, a name for this computer, and the folder.', { during: () => laptop.click(join2.getByRole('button', { name: 'Choose the folder and ask to join' }), { settle: 1500 }) });
  const told2 = lp.getByRole('dialog', { name: /Read the check code/ });
  const check2 = (await told2.getByLabel('Check code', { exact: true }).textContent())!.trim();
  await laptop.click(told2.getByRole('button', { name: 'Done' }), { settle: 600 });
  await d.cut('me');
  await me.click(exchange(me), { settle: 2500 });
  await me.click(card.getByRole('button', { name: 'Requests to join…' }), { settle: 800 });
  const requests2 = p.getByRole('dialog', { name: /Requests to join/ });
  await expect(requests2).toContainText('Another computer of yours', { timeout: 30_000 });
  await me.type(requests2.getByLabel('Check code your other computer shows'), check2);
  await d.say('It shows up as another computer of yours. Type the code your laptop shows, and approve.', { during: () => me.click(requests2.getByRole('button', { name: 'Approve' }), { settle: 1200 }) });
  await me.click(requests2.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  await d.cut('laptop');
  const rowLaptop = lp.getByRole('listitem', { name: GROUP });
  await expect(async () => {
    await lp.getByRole('button', { name: /Exchange now/ }).first().click();
    await expect(rowLaptop).toContainText('Joined', { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await laptop.click(rowLaptop.getByRole('button', { name: 'People…' }), { settle: 800 });
  const people2 = lp.getByRole('dialog', { name: /People of/ });
  await expect(people2).toContainText(`${PERSON} (you): owner, 2 computers`);
  await d.say('One person, two computers.', { during: () => laptop.highlight(people2.getByText(/owner, 2 computers/)) });
  await laptop.highlight(null);
  await laptop.click(people2.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  await d.say('The next video shows how you work together: papers and PDFs, offline work, changes made on two computers at once, people, and backups.');
}
