import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tutorial, expect, PERSON, type Actor, type Director } from '../tutorial';
import { TOURS } from '../../src/tours/tours';
import { writeMaterials } from '../materials';
import { FolderSync } from '../folderSync';

/**
 * The introduction for the website and the README (REQ-UX-16, D-256): about ninety seconds of the real application with
 * the invented example, one scene per idea, a fade between scenes, and an invitation to download at the end. It is not
 * a tutorial (no `NN-` name, so not in the walkthrough or the coverage); the tutorials show each step.
 *
 * The group is one in a shared folder, made before the recording as video 19 shows, with a second computer; a small
 * program stands in for the provider's application (`folderSync.ts`), and the narration says so. Nothing reaches a
 * network: Discover is shown without a search, and AI is shown switched off.
 */
const GROUP = 'Reading group';
const PROJECT = 'Shared reading';
const MEMBER = 'Robin Example';
let sync: FolderSync | null = null;
let ws = '';
let files: { pdfs: string[] } = { pdfs: [] };
const folders: Record<string, string> = {};

/** A command of the window's core that must succeed: a refusal stops the recording with its message. */
const must = async <T>(a: Actor, m: string, args: unknown[] = []): Promise<T> => {
  type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
  const r = await a.page.evaluate(async ([mm, aa]) => (globalThis as unknown as Rb).rb.call(mm as string, aa as unknown[]), [m, args] as const);
  if (!r.ok) throw new Error(`${a.name}: ${m}: ${r.error?.message}`);
  return r.value as T;
};
const rail = (a: Actor, name: string) => a.page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name, exact: true });

tutorial({
  id: 'intro',
  title: 'ResearchBase in ninety seconds',
  summary: 'What ResearchBase is, in the real application with an invented example: bringing papers in, reading and marking them, the three-pass reading guide, the citation graph and the wiki, discovery and citations, optional AI, reading with a group, and where your work is kept.',
  covers: [],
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
    await me.call('addExample');
    // The group and its project, as video 19 makes them in the window.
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
    files = writeMaterials(`${me.dataDir}-materials`);
    await rail(me, 'Library').click();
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
  const robin = d.actors.get('robin')!;
  const p = me.page;
  const grid = p.getByRole('grid', { name: 'Papers' });
  const dialog = (name: string) => p.getByRole('dialog', { name });
  /** Ticks a paper's row unless it is ticked already. */
  const pick = async (title: RegExp) => {
    const box = grid.getByRole('row', { name: title }).getByRole('checkbox');
    if (!(await box.isChecked())) await me.click(box, { settle: 300 });
  };
  const line = (text: string) => p.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: text }).first();
  const actions = p.getByRole('toolbar', { name: 'Selection actions' });

  d.chapter('A library of your own');
  await d.say('ResearchBase is a library for your research papers, on your own computer. It’s free and open source.');

  d.chapter('Bring papers in');
  await d.say('Bring in PDFs, folders, BibTeX or RIS files, or your Zotero library.', {
    during: async () => {
      await me.click(p.getByRole('button', { name: 'Import', exact: true }), { settle: 250 });
      await me.click(p.getByRole('menuitem', { name: /^Import PDFs/ }), { settle: 250 });
      await me.chooseFiles(dialog('Import PDFs').getByRole('button', { name: 'Choose files…' }), files.pdfs);
      await me.click(dialog('Import PDFs').getByRole('button', { name: `Import ${files.pdfs.length}` }), { settle: 600 });
    },
  });
  await expect(dialog('Import PDFs')).toHaveCount(0, { timeout: 30_000 });
  await expect(grid.getByRole('row', { name: /Shared Margins/ })).toBeVisible({ timeout: 60_000 });

  d.chapter('Read and mark');
  await d.scene(async () => {
    await grid.getByRole('row', { name: /Shared Margins/ }).dblclick();
    await expect(p.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  });
  await d.say('Read, and highlight passages by kind, like a claim or its evidence.', {
    during: async () => {
      await me.select(line('Groups that agree'));
      await me.click(actions.getByRole('button', { name: /^Highlight as/ }).first(), { settle: 300 });
    },
  });
  await d.say('Write notes right beside them.', {
    during: async () => {
      await me.select(line('We study how five'));
      await me.click(actions.getByRole('button', { name: 'Add a note' }), { settle: 200 });
      await me.type(p.getByRole('textbox', { name: 'Note on the selection' }), 'How were the five chosen?');
      await me.click(actions.getByRole('button', { name: 'Save' }), { settle: 300 });
    },
  });
  await expect(p.locator('[data-pdf-page="1"] .pdf-mark').first()).toBeVisible();

  d.chapter('Read in three passes');
  const mode = p.getByRole('combobox', { name: 'Reading mode' });
  await d.say('The reading guide takes you through a paper in three passes, and keeps what you find as structured notes.', {
    during: async () => {
      await me.point(mode);
      await mode.selectOption({ label: 'Pass 1 · converge' });
      await p.waitForTimeout(500);
      await me.highlight(p.getByRole('complementary', { name: 'reading guide' }));
    },
  });
  await me.highlight(null);

  d.chapter('See how it connects');
  await d.scene(async () => {
    await p.getByRole('button', { name: 'Back to Library' }).click();
    await rail(me, 'Graph').click();
    await p.waitForTimeout(900);
  });
  await d.say('The citation graph shows how your papers connect,');
  await d.say('and the wiki turns them into pages you can build on.', {
    during: () => me.click(rail(me, 'Wiki'), { settle: 500 }),
  });

  d.chapter('Find and cite');
  await d.say('Discover finds related papers, only when you search.', {
    during: async () => {
      await me.click(rail(me, 'Discover'), { settle: 400 });
      await me.highlight(p.getByRole('main').getByRole('group', { name: 'Look for' }));
    },
  });
  await me.highlight(null);
  await d.say('Copy citation keys, or export BibTeX and other formats.', {
    during: async () => {
      await me.click(rail(me, 'Library'), { settle: 400 });
      await pick(/Quiet Sync/);
      await pick(/Shared Margins/);
      await me.point(actions.getByRole('button', { name: 'Export BibTeX / TeX' }));
    },
  });

  d.chapter('AI, only if you want it');
  await d.scene(async () => {
    await rail(me, 'Settings').click();
    await p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI and privacy', exact: true }).click();
    await p.waitForTimeout(300);
  });
  const ai = p.getByRole('region', { name: 'AI and privacy' });
  await expect(ai.getByRole('checkbox', { name: 'AI features enabled' })).not.toBeChecked();
  await d.say('AI is optional, and off until you turn it on. You choose the model, and can see each request before it’s sent.', {
    during: () => me.highlight(ai.getByRole('checkbox', { name: 'AI features enabled' })),
  });
  await me.highlight(null);

  d.chapter('Read with your group');
  const share = p.getByRole('dialog', { name: /^Share \d+ papers? with a group/ });
  await d.say('Share a project with your group, through Google Drive, OneDrive or SharePoint, or a server your group sets up.', {
    during: async () => {
      await me.click(rail(me, 'Library'), { settle: 400 });
      await pick(/Quiet Sync/);
      await pick(/Shared Margins/);
      await me.click(p.getByRole('button', { name: 'Share with a group…' }), { settle: 500 });
      await share.getByLabel(/Project or folder/).selectOption({ label: PROJECT });
      await me.click(share.getByRole('button', { name: 'Copy to the group' }), { settle: 900 });
    },
  });
  await p.getByRole('dialog', { name: 'Shared with the group' }).getByRole('button', { name: 'Close' }).last().click();
  // The exchange through the folder, and the other window brought to the project, before the cut (both unseen).
  await d.scene(async () => {
    await expect(async () => {
      for (let i = 0; i < 2; i++) for (const a of [me, robin]) await must(a, 'groupExchange', []);
      await robin.page.getByRole('navigation').getByRole('button', { name: 'Library', exact: true }).click();
      await robin.page.getByRole('group', { name: `Group ${GROUP}` }).getByRole('button', { name: new RegExp(`^${PROJECT}`) }).click();
      await expect(robin.page.getByRole('table', { name: 'The group’s papers' }).getByText(/Quiet Sync/).first()).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await d.cut('robin');
  });
  await d.say(`On ${MEMBER}’s computer, the project arrives. Here, a small program stands in for OneDrive.`);

  d.chapter('Yours, on your computer');
  await d.scene(async () => {
    await d.cut('me');
    await rail(me, 'Home').click();
    await p.waitForTimeout(300);
  });
  await d.say('Your library stays in a folder on your computer. It works offline, needs no account, and shares nothing unless you ask.', {
    during: () => me.point(p.getByRole('button', { name: 'Make a backup' })),
  });

  d.chapter('Download');
  await me.veil(true);
  await me.card({ title: 'ResearchBase', text: 'Free for Windows, macOS and Linux', where: 'gursimran15.github.io/ResearchBase' });
  await d.say('Download ResearchBase for Windows, macOS or Linux.', { after: 1.5 });
}
