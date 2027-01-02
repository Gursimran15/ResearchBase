import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tutorial, expect, PERSON, type Actor, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { writeMaterials } from '../materials';
import { FolderSync } from '../folderSync';

/**
 * Internal Research Group Reading (D-235, ADR 0063, REQ-SHR-12 to 16): the project's owner turns it on, several PDFs a
 * person reads through an institutional licence are shared with the project in one go, with a report, and a member
 * reads one, offline too, with no way to save it outside ResearchBase. A group in a shared folder, made before the
 * recording as video 19 shows; each computer's copy of the folder is kept in step by the stand-in for the provider's
 * application (`folderSync.ts`), so nothing reaches Google, Microsoft or a network. The papers are invented.
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
const PAPER = 'Quiet Sync: Exchanging Notes Only When Asked';
let sync: FolderSync | null = null;
let ws = '';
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
const toProject = async (a: Actor) => {
  await a.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
  await a.page.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }).click();
};

tutorial({
  id: '21-internal-reading',
  title: 'Sharing PDFs for internal reading',
  summary: 'Share the PDFs of several papers with a group project at once, including ones you read through your institution’s licence, with one confirmation and a report of what was shared, skipped or failed. Members read them in ResearchBase, offline too, and cannot save them outside it. In this video a small program stands in for the provider; the papers are invented.',
  covers: ['feature:internal-reading-option', 'feature:share-pdfs-batch', 'feature:share-report', 'feature:share-preference', 'feature:internal-reading-read'],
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
    await must(me, 'folderGroupCreateProject', [ws, PROJECT]);
    await expect(async () => {
      await must(me, 'groupExchange', []);
      await must(robin, 'groupExchange', []);
      const g = ((await must(robin, 'getSnapshot', [])) as { groups?: { groups: { workspaceId: string; state: string }[] } }).groups?.groups.find((x) => x.workspaceId === ws);
      expect(g?.state).toBe('open');
    }).toPass({ timeout: 60_000 });
    // The invented papers in the person's own library, copied to the project without their PDFs, as video 10 shows.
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
    for (let i = 0; i < 3; i++) for (const a of [me, robin]) await must(a, 'groupExchange', []);
    await toProject(me);
    await toProject(robin);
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

  d.chapter('Turning it on');
  await d.say('These papers are in the group’s project, without their PDFs. I read some of them through my university’s licence. A licence like that usually lets me share a copy with other authorized users for research, but not pass it on beyond them.');
  await me.click(p.getByRole('button', { name: 'PDF sharing…' }), { settle: 900 });
  const sharing = p.getByRole('dialog', { name: `PDF sharing in ${PROJECT}` });
  await d.say('In the project’s PDF sharing, its owner or an administrator can turn on Internal Research Group Reading. It stays off until they do.', {
    during: () => me.highlight(sharing.getByRole('heading', { name: 'Internal Research Group Reading' })),
  });
  await me.highlight(null);
  await me.click(sharing.getByRole('button', { name: 'Turn it on…' }), { settle: 800 });
  await d.say('Only turn it on if everyone you let into this project is an authorized user under those licences. ResearchBase can’t read a licence, so this rests on you, and the group’s record keeps who turned it on.', {
    during: () => me.highlight(sharing.getByText(/ResearchBase cannot read a licence/)),
  });
  await me.highlight(null);
  await me.click(sharing.getByRole('button', { name: `Turn it on for ${PROJECT}` }), { settle: 1200 });
  await expect(sharing.getByText('Internal Research Group Reading is on.')).toBeVisible({ timeout: 30_000 });

  d.chapter('Sharing several PDFs at once');
  await d.say('Below are the papers here without a PDF in the group. I’ll share theirs in one go.', {
    during: () => me.highlight(sharing.getByRole('heading', { name: 'Papers here without a PDF in the group' })),
  });
  await me.highlight(null);
  const start = sharing.getByRole('button', { name: /^Share their PDFs/ });
  await me.click(start, { settle: 1200 });
  const batch = p.getByRole('dialog', { name: `Share PDFs with ${PROJECT}` });
  await expect(batch).toBeVisible({ timeout: 30_000 });
  await d.say('I give one reason for all of them. A paper with a different reason gets its own, in its row.', {
    during: () => batch.getByRole('combobox', { name: 'Why may these files be passed on?' }).selectOption('institutional-licence'),
  });
  const boxes = batch.getByRole('checkbox', { name: /published, accepted or a preprint/ });
  await d.say('Nobody has confirmed these papers’ status yet, so I’m asked, paper by paper, because work under review, or unpublished, would need my institution’s approval.', {
    during: async () => { for (let i = 0; i < (await boxes.count()); i++) await me.click(boxes.nth(i), { settle: 250 }); },
  });
  await me.click(batch.getByRole('checkbox', { name: new RegExp(`passing these files on to the members of ${PROJECT} is permitted`) }), { settle: 300 });
  await d.say('And I confirm once, for all of them, that the project’s members are authorized users under my institution’s licence.', {
    during: () => me.click(batch.getByRole('checkbox', { name: /authorized user under my institution’s licence/ }), { settle: 300 }),
  });
  await d.say('Remember my preference means that PDFs of papers I add to this project later are shared the same way. If the project’s members change, I’m asked again.', {
    during: () => me.click(batch.getByRole('checkbox', { name: /Remember my preference for this project/ }), { settle: 300 }),
  });
  await me.click(batch.getByRole('button', { name: /^Share \d+ PDFs?$/ }), { settle: 2500 });
  const report = p.getByRole('dialog', { name: `PDFs shared with ${PROJECT}` });
  await expect(report.getByRole('status')).toContainText('shared', { timeout: 60_000 });
  await d.say('The report shows what was shared, what was skipped and why, and what failed, with its error. A publisher’s restriction is never overridden, so a paper like that stays a link.', {
    during: () => me.highlight(report.getByRole('status')),
  });
  await me.highlight(null);
  await me.click(report.getByRole('button', { name: 'Close' }).last(), { settle: 600 });
  await exchangeNow(me);

  d.chapter('Reading it as a member');
  const robin = await d.cut('robin');
  const rp = robin.page;
  await exchangeNow(robin);
  await toProject(robin);
  await robin.click(rp.getByRole('table', { name: 'The group’s papers' }).getByRole('checkbox', { name: new RegExp(`^Select ${PAPER.slice(0, 12)}`) }), { settle: 400 });
  await robin.click(rp.getByRole('button', { name: 'Files…' }), { settle: 900 });
  const his = rp.getByRole('dialog', { name: /^Files of/ });
  const note = his.getByText('For internal reading in the project only: it is read in ResearchBase, not saved or printed outside it.').first();
  await expect(note).toBeVisible({ timeout: 30_000 });
  await d.say(`On ${MEMBER}’s computer, the file says it’s for internal reading in this project, and there’s no Save a copy for it.`, { during: () => robin.highlight(note) });
  await robin.highlight(null);
  sync!.setOffline('robin', true);
  await d.say('It opens here, and offline too, once it’s kept on this computer, like any of the group’s files.', {
    during: () => robin.click(his.getByRole('button', { name: /^(Download and read|Read) / }).first(), { settle: 2500 }),
  });
  sync!.setOffline('robin', false);
  await d.say('If the owner turns the option off, files like this are no longer opened in the project. Everything else about sharing stays as it was.');
}
