import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tutorial, expect, PERSON, type Actor, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { writeMaterials } from '../materials';
import { FolderSync } from '../folderSync';

/**
 * Working in a group in a shared folder (ADR 0062, goal §10): a PDF shared through the folder, what a computer keeps,
 * reading offline, one page changed on two computers while offline, people and roles, and backups. The group is made
 * before the recording by the steps video 19 shows. Each computer has its own copy of the folder, kept in step by a
 * stand-in for the provider's application (`folderSync.ts`); nothing reaches Google, Microsoft or a network.
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
const PAPER = 'Quiet Sync: Exchanging Notes Only When Asked';
let sync: FolderSync | null = null;
let ws = '';
let page = '';
const folders: Record<string, string> = {};

/** A command of the window's core that must succeed: a refusal stops the recording with its message. */
const must = async <T>(a: Actor, m: string, args: unknown[] = []): Promise<T> => {
  type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
  const r = await a.page.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, args] as const);
  if (!r.ok) throw new Error(`${a.name}: ${m}: ${r.error?.message}`);
  return r.value as T;
};

const exchangeNow = async (a: Actor) => {
  await a.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' }).click();
  await a.page.getByRole('button', { name: /Exchange now/ }).first().click();
  await a.page.waitForTimeout(1200);
};
const toLibrary = async (a: Actor) => {
  await a.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await a.page.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }).click();
};

tutorial({
  id: '20-folder-group-work',
  title: 'Working in a group in a shared folder',
  summary: 'In a group in Google Drive, OneDrive or SharePoint: share a PDF, choose what your computer keeps, read offline, settle a page two people changed at once, give people roles, and keep backups. In this video a small program stands in for the provider’s application: nothing goes to Google or Microsoft.',
  covers: ['feature:folder-group-files', 'feature:selective-sync', 'feature:folder-group-offline', 'feature:folder-group-conflict', 'feature:folder-group-people', 'feature:folder-group-admin', 'feature:folder-group-backup'],
  setup: async (d: Director) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-tutorial-folders-'));
    for (const who of ['me', 'robin']) folders[who] = path.join(root, who, 'OneDrive', GROUP);
    sync = new FolderSync(folders);
    sync.start();
    const me = await d.actor('me');
    const robin = await d.actor('robin');
    for (const [a, name] of [[me, PERSON], [robin, MEMBER]] as const) {
      await a.call('completeOnboarding', ['local']);
      await a.call('setDisplayName', [name]);
      await a.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
    }
    // The group, as video 19 makes it in the window.
    await me.answerOpenDialog([folders.me!]);
    ws = ((await must(me, 'folderGroupCreate', [GROUP, PERSON])) as { workspaceId: string }).workspaceId;
    const invitation = (await must(me, 'folderGroupInvite', [ws, 'member'])) as string;
    sync.step();
    await robin.answerOpenDialog([folders.robin!]);
    const asked = (await must(robin, 'folderGroupJoin', [invitation, MEMBER])) as { checkCode: string };
    await expect(async () => {
      await must(me, 'groupExchange', []);
      expect(((await must(me, 'folderGroupRequests', [ws])) as unknown[]).length).toBe(1);
    }).toPass({ timeout: 60_000 });
    const [request] = (await must(me, 'folderGroupRequests', [ws])) as { id: string }[];
    await must(me, 'folderGroupApprove', [ws, request!.id, asked.checkCode]);
    const project = (await must(me, 'folderGroupCreateProject', [ws, PROJECT])) as string;
    await expect(async () => {
      await must(me, 'groupExchange', []);
      await must(robin, 'groupExchange', []);
      const g = ((await must(robin, 'getSnapshot', [])) as { groups?: { groups: { workspaceId: string; state: string }[] } }).groups?.groups.find((x) => x.workspaceId === ws);
      expect(g?.state).toBe('open');
    }).toPass({ timeout: 60_000 });
    // Papers of the invented example, copied to the group's project as video 10 shows.
    const files = writeMaterials(`${me.dataDir}-materials`);
    const p = me.page;
    await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import PDFs/ }).click();
    await p.getByTestId('import-input').setInputFiles(files.pdfs);
    await p.getByRole('dialog', { name: 'Import PDFs' }).getByRole('button', { name: `Import ${files.pdfs.length}` }).click();
    await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toHaveCount(0, { timeout: 30_000 });
    await expect(p.getByRole('row').filter({ hasText: 'Quiet Sync' }).first()).toBeVisible({ timeout: 60_000 });
    await p.getByRole('checkbox', { name: /^Select all/ }).click();
    await p.getByRole('button', { name: 'Share with a group…' }).click();
    const copy = p.getByRole('dialog', { name: /^Share \d+ papers? with a group/ });
    await copy.getByLabel(/Project or folder/).selectOption({ label: PROJECT });
    await copy.getByRole('button', { name: 'Copy to the group' }).click();
    await p.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();
    // A page of the project, which both will change.
    page = (await must(me, 'groupSharedChange', [ws, { do: 'write-page', projectId: project, workId: null, title: 'Reading notes', text: 'What we read this week.', handout: false }])) as string;
    for (let i = 0; i < 3; i++) for (const a of [me, robin]) await must(a, 'groupExchange', []);
    await toLibrary(me);
    await toLibrary(robin);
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
  const pick = (a: Actor, title: string) => a.page.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${title.slice(0, 12)}`) });

  d.chapter('Sharing a PDF');
  await d.say('This group works through a folder in OneDrive. In this video, a small program stands in for OneDrive’s application, and nothing goes to Microsoft. The group’s papers are in the library, under the group. Each PDF is shared on its own, once you’ve checked it may be passed on.');
  await me.click(pick(me, PAPER), { settle: 400 });
  await me.click(p.getByRole('button', { name: 'Files…' }), { settle: 900 });
  const files = p.getByRole('dialog', { name: /^Files of/ });
  await expect(files.getByRole('combobox', { name: 'File', exact: true })).toBeVisible({ timeout: 30_000 });
  await files.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await me.click(files.getByRole('checkbox', { name: /I confirm/ }), { settle: 300 });
  await d.say('Say why it may be passed on, confirm, and share. The file goes into the folder encrypted, so only the group’s computers can open it.', {
    during: () => me.click(files.getByRole('button', { name: 'Share the file' }), { settle: 1500 }),
  });
  await expect(files.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  await me.click(files.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  await exchangeNow(me);
  await toLibrary(me);

  d.chapter('What this computer keeps');
  const robin = await d.cut('robin');
  const rp = robin.page;
  await exchangeNow(robin);
  await toLibrary(robin);
  await d.say(`Now on ${MEMBER}’s computer. Each computer chooses what it keeps of the group, and nobody else is affected.`, {
    during: () => robin.click(rp.getByRole('button', { name: /^Keep here:/ }), { settle: 800 }),
  });
  const keep = rp.getByRole('dialog', { name: /^Keep on this computer:/ });
  await d.say('Always available offline keeps every file of this project on this computer, ready for when there’s no connection.', {
    during: () => robin.click(keep.getByRole('radio', { name: /^Always available offline/ })),
  });
  await robin.click(keep.getByRole('button', { name: 'Save' }), { settle: 1500 });
  await exchangeNow(robin);
  await toLibrary(robin);

  d.chapter('Reading offline');
  sync!.setOffline('robin', true);
  await d.say('Now this computer is offline, say on a train, so the provider copies nothing. But the PDF is kept here, so it opens all the same.');
  await robin.click(pick(robin, PAPER), { settle: 400 });
  await robin.click(rp.getByRole('button', { name: 'Files…' }), { settle: 900 });
  const his = rp.getByRole('dialog', { name: /^Files of/ });
  const read = his.getByRole('button', { name: /^Read / }).first();
  await expect(read).toBeVisible({ timeout: 30_000 });
  await robin.click(read, { settle: 2500 });
  await d.say('Your own notes on it stay on this computer unless you share them with the group.');

  d.chapter('One page, changed on two computers');
  sync!.setOffline('me', true);
  await must(me, 'groupSharedChange', [ws, { do: 'edit', id: page, patch: { text: 'What we read this week. Sam: start with Quiet Sync.' }, seen: { text: 'What we read this week.' } }]);
  await must(robin, 'groupSharedChange', [ws, { do: 'edit', id: page, patch: { text: 'What we read this week. Robin: Shared Margins first.' }, seen: { text: 'What we read this week.' } }]);
  await d.say('While both computers were offline, both people changed the group’s reading notes. When they’re back online, nothing is lost.');
  sync!.setOffline('me', false);
  sync!.setOffline('robin', false);
  let asked: Actor | null = null;
  await expect(async () => {
    for (const a of [me, robin]) await must(a, 'groupExchange', []);
    for (const a of [me, robin]) if (((await must(a, 'groupIssues', [ws])) as { conflicts: unknown[] }).conflicts.length) asked = a;
    expect(asked).not.toBeNull();
  }).toPass({ timeout: 90_000 });
  const who = await d.cut(asked === me ? 'me' : 'robin');
  await who.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' }).click();
  const cardOf = who.page.getByRole('listitem', { name: GROUP });
  await expect(cardOf.getByText(/changed here and by someone else/)).toBeVisible({ timeout: 30_000 });
  await d.say('Every computer shows the same version. The person whose change isn’t the one shown is asked about it, on the group’s card.', {
    during: () => who.click(cardOf.getByRole('button', { name: 'Show', exact: true }), { settle: 1200 }),
  });
  const conflict = cardOf.getByRole('group').filter({ has: who.page.getByRole('button', { name: 'Keep both' }) }).first();
  await expect(conflict).toBeVisible({ timeout: 30_000 });
  await d.say('Both texts are side by side: the one shown now, and yours.', { during: () => who.highlight(conflict) });
  await who.highlight(null);
  await d.say('Keep both puts the two together, for everyone.', { during: () => who.click(conflict.getByRole('button', { name: 'Keep both' }), { settle: 1500 }) });

  d.chapter('People and roles');
  await d.cut('me');
  await me.page.getByRole('navigation').getByRole('button', { name: 'Sync and storage' }).click();
  const card = p.getByRole('listitem', { name: GROUP });
  await me.click(card.getByRole('button', { name: 'People…' }), { settle: 900 });
  const people = p.getByRole('dialog', { name: /People of/ });
  const row = people.getByRole('listitem').filter({ hasText: MEMBER });
  await d.say('People is where the owner gives out roles. A reader can read, but writes nothing. An administrator invites and approves people, and manages members, but never the owner.', { during: () => me.highlight(row) });
  await me.highlight(null);
  await me.point(row.getByRole('button', { name: /Make an administrator/ }));
  await me.click(row.getByRole('button', { name: /^Remove/ }), { settle: 800 });
  await d.say('Removing someone stops their computers at their next look at the folder. Once the removal reaches the group’s computers, what the group writes is sealed with new keys they don’t have. What they already have stays with them, so stop sharing the folder with them in OneDrive too. If someone with two computers loses one, People cuts off just that computer, by its name, and the person stays. Here, Close changes nothing.', {
    during: () => me.highlight(people.getByText(/from the group\?/).first()),
  });
  await me.highlight(null);
  await me.click(people.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  await d.say('A project can also be kept to some people only. New project lets you choose them, and Restricted projects changes who’s in each one. People outside such a project can’t read it, even with the folder.', {
    during: () => me.highlight(card.getByRole('button', { name: 'Restricted projects…' })),
  });
  await me.highlight(null);

  d.chapter('Backups');
  await d.say('Back up as you do for your own library. A backup holds your own library, not the group, which is kept by the folder and by every member’s computer. Restoring a backup here keeps the groups this computer is in, and each catches up from the folder.', {
    during: () => me.click(p.getByRole('button', { name: 'Back up now' }), { settle: 2500 }),
  });
  await d.say('And keep the recovery code. If every computer of yours is lost, Recover my group with its recovery code brings the group back to a new one.');
}
