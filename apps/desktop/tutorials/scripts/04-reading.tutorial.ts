import { expect, standardSetup, tourScene, tutorial } from '../tutorial';
import { writeMaterials } from '../materials';

const PAPER = 'Shared Margins: Annotating Papers Together in Small Groups';

tutorial({
  id: '04-reading',
  title: 'Reading and marking',
  summary: 'Open a paper, mark passages by kind, write notes beside them, erase marks and undo or redo each step, bring back a mark erased earlier, find words, zoom, read in focus, and read in three passes with the reading guide.',
  covers: ['feature:reader', 'feature:highlight', 'feature:mark-kinds', 'feature:note-on-selection', 'feature:nugget', 'feature:find-in-paper', 'feature:zoom', 'feature:focus-mode', 'feature:three-pass', 'feature:mark-navigation', 'feature:eraser', 'feature:undo-redo'],
  setup: async (d) => {
    const me = await standardSetup(d);
    const files = writeMaterials(`${me.dataDir}-materials`);
    const p = me.page;
    await p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import PDFs/ }).click();
    // Only the paper read here, so that it is the library's newest and first row, which the reader tour opens.
    await p.getByTestId('import-input').setInputFiles(files.pdfs.filter((f) => f.endsWith('shared-margins.pdf')));
    await p.getByRole('dialog', { name: 'Import PDFs' }).getByRole('button', { name: 'Import 1' }).click();
    await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toHaveCount(0, { timeout: 30_000 });
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const line = (text: string) => p.locator('[data-pdf-page="1"] .textLayer span').filter({ hasText: text }).first();

  d.chapter('Open a paper');
  // The reader tour's own first steps (one source with the tour, ADR 0053 §4). Its first paper is the newest: this one.
  await tourScene(d, 'reader', { steps: [0, 1, 2] });
  await expect(p.locator('[data-pdf-page="1"]')).toHaveAttribute('data-state', 'drawn', { timeout: 20_000 });
  await expect(p.getByRole('heading', { name: PAPER }).first()).toBeVisible();

  d.chapter('Mark a passage');
  await me.select(line('Groups that agree'));
  const actions = p.getByRole('toolbar', { name: 'Selection actions' });
  await d.say('When you select a passage, a few actions appear beside it. You can highlight it by kind, underline it, add a note, keep it as a nugget, or copy it with its citation.', {
    during: () => me.highlight(actions),
  });
  await me.highlight(null);
  await me.click(actions.getByRole('button', { name: /^Highlight as/ }).first(), { settle: 800 });
  await expect(p.locator('[data-pdf-page="1"] .pdf-mark').first()).toBeVisible();
  await d.say('Kinds help you read with a purpose: a research question, a claim, evidence, an assumption. You choose the kind for new marks here, or make your own kinds and colours.', {
    during: () => me.point(p.getByRole('combobox', { name: 'Kind of new marks' })),
  });

  d.chapter('A note beside the text');
  await me.select(line('We study how five'));
  await me.click(p.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Add a note' }));
  await me.type(p.getByRole('textbox', { name: 'Note on the selection' }), 'Five groups only: check how they were chosen.');
  await d.say('The note stays with its passage, and it’s private unless you share it.', {
    during: () => me.click(p.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Save' }), { settle: 800 }),
  });
  await d.say('Previous and Next step through your marks, all of them or just one kind.', { during: () => me.point(p.getByRole('button', { name: 'Next mark' })) });

  d.chapter('Erase, undo and redo');
  const tools = p.getByRole('toolbar', { name: 'Marking tools' }).filter({ visible: true });
  const marks = p.locator('[data-pdf-page="1"] .pdf-mark');
  const before = await marks.count();
  await me.click(tools.getByRole('button', { name: 'Eraser', exact: true }), { settle: 600 });
  await d.say('The eraser removes marks. Click one, or drag across several at once. It stays on until you press Escape.', {
    // The eraser takes the click on the page, above its text, as a person's click: at the mark's place, not on the element.
    during: async () => {
      const at = (await marks.first().boundingBox())!;
      await me.point(marks.first());
      await p.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await p.waitForTimeout(900);
    },
  });
  await expect(marks).toHaveCount(before - 1);
  await me.press('Escape');
  const undo = tools.getByRole('button', { name: /^Undo: / });
  await d.say('Undo brings it back, and first tells you which step it takes back. Control Z does the same, and Redo does the step again. Each paper keeps its own steps.', {
    during: () => me.click(undo, { settle: 900 }),
  });
  await expect(marks).toHaveCount(before);
  // A mark erased and left is kept (rc.4, ADR 0059; plan M9's recovery, review R5-6d-05).
  await me.click(tools.getByRole('button', { name: /^Redo: / }), { settle: 900 });
  await expect(marks).toHaveCount(before - 1);
  await me.click(p.getByRole('tab', { name: /^Notes/ }), { settle: 700 });
  await me.click(p.locator('summary', { hasText: 'Deleted marks' }), { settle: 900 });
  await d.say('If you erase a mark and leave it, it isn’t lost. In Notes, Deleted marks lists the marks removed from this paper, and Bring back returns one.', {
    during: () => me.click(p.getByRole('button', { name: /^Bring back / }).first(), { settle: 900 }),
  });
  await expect(marks).toHaveCount(before);
  await me.click(p.getByRole('tab', { name: 'Guide' }), { settle: 500 });

  d.chapter('Find, zoom and focus');
  await me.click(p.getByRole('button', { name: /^Find in paper/ }));
  await me.type(p.getByRole('textbox', { name: 'Find in paper' }), 'groups');
  await d.say('Find in paper, or Control F, finds every place a word appears.');
  await me.press('Escape');
  await me.click(p.getByRole('button', { name: 'Larger text' }), { settle: 1200 });
  await d.say('Larger and Smaller text zoom the pages, and Fit to width brings them back.', { during: () => me.click(p.getByRole('button', { name: 'Fit to width' }), { settle: 1200 }) });
  await me.click(p.getByRole('button', { name: 'Focus mode: the paper alone' }), { settle: 1200 });
  await d.say('Focus mode leaves just the paper on the screen. The same button, or Escape, brings everything back.');
  await me.press('Escape');
  await p.waitForTimeout(800);

  d.chapter('Read in three passes');
  const mode = p.getByRole('combobox', { name: 'Reading mode' });
  await me.point(mode);
  await mode.selectOption({ label: 'Pass 1 · converge' });
  await p.waitForTimeout(1200);
  await d.say('Reading mode offers the three-pass method. The first pass places the paper: what it assumes you know, which you mark item by item, the papers around it, and your decision on whether to read on.', {
    during: () => me.highlight(p.getByRole('complementary', { name: 'reading guide' })),
  });
  await me.highlight(null);
  await d.say('The second pass goes through it section by section, one question at a time: the problem, why it’s hard, the key idea, the evidence, the assumptions. In the third, you rebuild the paper in your own words, and only then compare.');
});
