import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tutorial, expect, PERSON, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { writeMaterials } from '../materials';
import { approve, createGroup, exchange, groupRow, invite, join, projectWithFiles, sha256, startLocalServer, toGroups, type LocalServer } from '../group';

/**
 * A group's files in the group's own storage (the hybrid, ADR 0058 §7, D-141): the group's server coordinates, and keeps
 * every file it is given in a folder that Google Drive, OneDrive, Dropbox or a SharePoint library synchronizes. For the
 * video the folder is an ordinary folder of this computer, and no provider takes part: the script checks what the server
 * wrote there, and says so. Groups kept in a shared folder without a server are not in this version (D-142).
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
const PAPER = 'Quiet Sync: Exchanging Notes Only When Asked';
const CODE = 'tutorial-creator-code-0016';
let server: LocalServer | null = null;
let folder = '';
let pdfBytes: Buffer | null = null;

/** Every file under the folder, with its path below it. */
const inFolder = (): string[] => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(folder, path.join(e.parentPath, e.name)));

tutorial({
  id: '16-shared-storage',
  title: 'A group’s files in your own shared storage',
  summary: 'A group server that keeps the group’s files in a folder your group already shares, through Google Drive, OneDrive, Dropbox or SharePoint: what the set-up asks, what is kept there and how, and a file shared by one member and saved by another. In this video the folder is an ordinary folder, and no storage provider takes part.',
  covers: ['feature:hybrid-storage', 'feature:server-wizard-shared-folder', 'feature:share-file', 'feature:save-shared-file'],
  setup: async (d: Director) => {
    const me = await d.actor('me');
    const robin = await d.actor('robin');
    for (const [a, name] of [[me, PERSON], [robin, MEMBER]] as const) {
      await a.call('completeOnboarding', ['local']);
      await a.call('setDisplayName', [name]);
      await a.call('updateSettings', [{ tours: { done: [], declined: TOURS.map((t) => t.id) } }]);
    }
    folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-tut-')), 'Group files');
    server = await startLocalServer(sha256(CODE), { filesFolder: folder });
    await createGroup(me, server.origin, GROUP, CODE, PERSON);
    await projectWithFiles(me, GROUP, PROJECT);
    const code = await join(robin, await invite(me, GROUP), GROUP, MEMBER);
    await approve(me, GROUP, MEMBER, code);
    await exchange(robin);
    await expect(groupRow(robin, GROUP).getByText('Joined')).toBeVisible({ timeout: 30_000 });
    const files = writeMaterials(`${me.dataDir}-materials`);
    const pdf = files.pdfs.find((f) => f.endsWith('quiet-sync.pdf'))!;
    pdfBytes = fs.readFileSync(pdf);
    const p = me.page;
    await p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import PDFs/ }).click();
    await p.getByTestId('import-input').setInputFiles([pdf]);
    await p.getByRole('dialog', { name: 'Import PDFs' }).getByRole('button', { name: 'Import 1' }).click();
    await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toHaveCount(0, { timeout: 30_000 });
    // Shared with the group before the recording, once its details are read: video 10 shows how.
    await expect(p.getByRole('row').filter({ hasText: 'Quiet Sync' }).first()).toBeVisible({ timeout: 60_000 });
    await p.getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 12)}`) }).click();
    await p.getByRole('button', { name: 'Share with a group…' }).click();
    await p.getByRole('dialog', { name: 'Share 1 paper with a group' }).getByRole('button', { name: 'Copy to the group' }).click();
    await p.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();
    await robin.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
    await toGroups(me);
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

  d.chapter('Where a group’s files are kept');
  await d.say('A group’s server keeps the group’s papers, notes and files. Instead, its files can be kept in a folder your group already shares, through Google Drive, OneDrive, Dropbox or a SharePoint library. The server still coordinates everything.');
  await me.click(p.getByRole('button', { name: 'Create a group on a server' }), { settle: 700 });
  const create = p.getByRole('dialog', { name: 'Create a group' });
  await me.click(create.getByLabel('No, I want to run one'), { settle: 500 });
  await me.click(create.getByLabel('Several computers, with a sign-in provider I have'), { settle: 800 });
  await d.say('This is for a server on one of the group’s computers, with your institution’s sign-in. The examples typed here are invented.');
  await me.type(create.getByLabel('Issuer'), 'https://login.example.org');
  await me.type(create.getByLabel('Client ID'), 'researchbase-desktop');
  await me.type(create.getByLabel('Address of the server'), 'https://rb.example.org');
  await me.type(create.getByLabel('Creators'), 'admin@example.org');
  const shared = create.getByLabel('Files in our shared storage (optional)');
  await me.type(shared, 'D:\\Google Drive\\Reading group files');
  await d.say('Files in our shared storage is where you name that folder, on the server’s computer. Give it a folder of its own.', { during: () => me.highlight(shared) });
  await me.highlight(null);
  await d.say('The server keeps every file there encrypted, under names that say nothing. Its database and its key never go there.', {
    during: () => me.highlight(create.locator('.field-hint').filter({ hasText: 'encrypted' })),
  });
  await me.highlight(null);
  await d.say('A file is only safe in the group’s storage once the provider’s application has uploaded it, and nothing is uploaded while it’s paused or signed out. Anyone allowed to change the folder can delete the files.');
  await d.say('The commands to start that server appear below, with the key made once in the server’s own folder.', { during: () => me.highlight(create.getByLabel('Server commands')) });
  await me.highlight(null);
  await me.click(create.getByRole('button', { name: 'Close' }).last(), { settle: 600 });

  d.chapter('A file shared by one member');
  await d.say('For this video, a server like that is already running on this computer, with its files in an ordinary folder on this computer. No storage provider takes part.');
  const before = inFolder().length;
  await me.click(p.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }), { settle: 600 });
  await me.click(p.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }), { settle: 800 });
  await me.click(p.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 12)}`) }));
  await me.click(p.getByRole('button', { name: 'Files…' }), { settle: 800 });
  const files = p.getByRole('dialog', { name: /^Files of/ });
  await me.point(files.getByRole('combobox', { name: 'Why may it be passed on?' }));
  await files.getByRole('combobox', { name: 'Why may it be passed on?' }).selectOption('own-work');
  await me.click(files.getByRole('checkbox', { name: /I confirm/ }));
  await me.click(files.getByRole('button', { name: 'Share the file' }), { settle: 1500 });
  await expect(files.getByText('The file is shared.')).toBeVisible({ timeout: 60_000 });
  // What the narration says next, checked: new files in the folder, none named after the paper, none holding its bytes.
  const now = inFolder();
  expect(now.length).toBeGreaterThan(before);
  expect(now.every((f) => /^[a-z0-9._\\/-]+$/.test(f) && !/quiet|sync|pdf/i.test(f))).toBe(true);
  const head = pdfBytes!.subarray(0, 64);
  expect(now.every((f) => !fs.readFileSync(path.join(folder, f)).includes(head))).toBe(true);
  await d.say('The server wrote the file to the folder, encrypted, under names that say nothing about the paper. With Google Drive or OneDrive, their application would now upload it.');
  await me.click(files.getByRole('button', { name: 'Close' }).last());
  await toGroups(me);
  await me.click(p.getByRole('button', { name: 'Exchange now' }), { settle: 2000 });

  d.chapter('Saved by another');
  const robin = await d.cut('robin');
  const rp = robin.page;
  await exchange(robin);
  await robin.click(rp.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }), { settle: 600 });
  await robin.click(rp.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }), { settle: 800 });
  await robin.click(rp.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 12)}`) }));
  await robin.click(rp.getByRole('button', { name: 'Files…' }), { settle: 800 });
  const theirs = rp.getByRole('dialog', { name: /^Files of/ });
  const row = theirs.getByRole('listitem').filter({ hasText: '.pdf' }).first();
  await d.say('On another member’s computer, nothing is different. Save a copy fetches the file through the server, which reads it from the folder.', {
    during: () => robin.click(row.getByRole('button', { name: 'Save a copy…' }), { settle: 1500 }),
  });
  await expect(row.getByText('Kept on this computer')).toBeVisible({ timeout: 60_000 });
  await d.say('Members never need the folder themselves. Only the server’s computer does.');
  await robin.click(theirs.getByRole('button', { name: 'Close' }).last());
}
