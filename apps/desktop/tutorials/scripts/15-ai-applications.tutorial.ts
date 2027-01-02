import { expect, standardSetup, tutorial } from '../tutorial';
import { writeMaterials } from '../materials';

const PAPER = 'Quiet Sync: Exchanging Notes Only When Asked';

tutorial({
  id: '15-ai-applications',
  title: 'Claude Desktop, ChatGPT desktop and your papers',
  summary: 'Let an AI application on this computer, such as Claude Desktop or ChatGPT desktop, read the papers you choose: setting each one up, sharing papers from the library, testing the connection, and seeing what was read. No AI application runs in this video, and nothing is shown answering.',
  covers: ['feature:serve-to-ai-application', 'feature:share-with-ai', 'feature:ai-applications-setup', 'feature:ai-connection-test', 'feature:what-was-read', 'failure:ai-application-sees-nothing'],
  setup: async (d) => {
    const me = await standardSetup(d);
    const files = writeMaterials(`${me.dataDir}-materials`);
    const p = me.page;
    await p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }).click();
    await p.getByRole('button', { name: 'Import', exact: true }).click();
    await p.getByRole('menuitem', { name: /^Import PDFs/ }).click();
    await p.getByTestId('import-input').setInputFiles(files.pdfs);
    await p.getByRole('dialog', { name: 'Import PDFs' }).getByRole('button', { name: `Import ${files.pdfs.length}` }).click();
    await expect(p.getByRole('dialog', { name: 'Import PDFs' })).toHaveCount(0, { timeout: 30_000 });
    await p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }).click();
    await p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI applications', exact: true }).click();
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const page = p.getByTestId('ai-applications');

  d.chapter('What it does');
  await d.say('An AI application on this computer, such as Claude Desktop or ChatGPT desktop, can read the papers you share with it while ResearchBase is open. At first, nothing is shared.', {
    during: () => me.highlight(page.getByRole('paragraph').first()),
  });
  await me.highlight(null);
  await d.say('What the application reads goes to its company, under the terms of your plan there. ResearchBase itself doesn’t sign in anywhere.', {
    during: () => me.point(page.getByRole('checkbox', { name: 'Share with AI applications on this computer' })),
  });

  d.chapter('Set up Claude Desktop');
  await me.click(page.getByText('Claude Desktop', { exact: true }), { settle: 800 });
  await d.say('For Claude Desktop, save ResearchBase’s extension and open it. Claude Desktop installs it and runs it with its own Node.js, and nothing else is needed.', {
    during: () => me.point(page.getByRole('button', { name: /^Save the extension/ })),
  });

  d.chapter('Set up ChatGPT desktop or Codex');
  await me.click(page.getByText(/^ChatGPT desktop \(not confirmed\)/), { settle: 800 });
  await d.say('ChatGPT desktop, Codex and other applications that start a local server run ResearchBase’s script instead. Prepare the script shows you exactly what to enter in their settings.', {
    during: () => me.point(page.getByRole('button', { name: 'Prepare the script' })),
  });
  await d.say('This wasn’t tried with a real ChatGPT desktop when this version was made, and its settings may only offer servers on the internet. The page says so.', {
    during: () => me.highlight(page.getByText(/^Not tried with a real ChatGPT desktop or Codex/)),
  });
  await me.highlight(null);

  d.chapter('Choose the papers');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Library', exact: true }), { settle: 1000 });
  const row = p.getByRole('row').filter({ hasText: PAPER }).first();
  await me.point(row);
  await row.click({ button: 'right' });
  await p.waitForTimeout(600);
  await me.click(p.getByRole('menuitem', { name: 'Share with AI applications…' }), { settle: 800 });
  const share = p.getByRole('dialog', { name: 'Share with AI applications' });
  await d.say('You choose what an application may read, paper by paper or a whole project: the details always, the text, and your marked passages and notes only if you tick them.', {
    during: () => me.highlight(share.getByRole('group').first()),
  });
  await me.highlight(null);
  await d.say('A paper whose status isn’t known is only shared if you confirm it here, with its own tick, and the same goes for an unpublished paper.', {
    during: () => me.click(share.getByRole('checkbox', { name: /, whose status is not known$/ }), { settle: 600 }),
  });
  await d.say('AI features are off in this library, so the dialog offers to turn them on with Local only, and to turn sharing on as well.', {
    during: () => me.point(share.getByRole('checkbox', { name: /^Turn on AI features/ })),
  });
  await me.click(share.getByRole('button', { name: 'Share', exact: true }), { settle: 1200 });
  const done = p.getByRole('dialog', { name: 'Shared with AI applications' });
  await expect(done).toBeVisible();
  await me.click(done.getByRole('button', { name: 'Done' }), { settle: 800 });

  d.chapter('Test it, and see what was read');
  await me.click(p.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }), { settle: 800 });
  await me.click(p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI applications', exact: true }), { settle: 800 });
  await expect(page.getByRole('checkbox', { name: 'Share with AI applications on this computer' })).toBeChecked();
  await me.click(page.getByRole('button', { name: 'Test connection' }), { settle: 1500 });
  const test = page.getByRole('status', { name: 'Test connection' });
  await expect(test).toContainText('The connection works.', { timeout: 30_000 });
  await d.say('Test connection checks ResearchBase’s side of the connection, step by step. Whether an application is set up shows under Last request, once you’ve asked it something.', {
    during: () => me.highlight(test),
  });
  await me.highlight(null);
  await me.click(page.getByRole('button', { name: 'Papers readable now' }), { settle: 800 });
  await d.say('Papers readable now lists exactly what an application may read, and What was read lists every request it made.', {
    during: () => me.highlight(page.getByRole('list', { name: 'Papers readable now' })),
  });
  await me.highlight(null);

  d.chapter('When it sees nothing');
  await me.click(page.getByRole('button', { name: /Why can’t Claude or ChatGPT see my papers/ }), { settle: 800 });
  const why = page.getByLabel('Why can’t Claude or ChatGPT see my papers?');
  await d.say('If an application finds nothing, this checks in order whether sharing is on, ResearchBase is listening, AI is on, the test passes, an application has connected, and any paper may be read. It marks the first step that’s in the way, and says what to do.', {
    during: () => me.highlight(why.getByRole('list').first()),
  });
  await me.highlight(null);
  await me.type(why.getByRole('textbox', { name: 'Find a paper by its title' }), 'Shared Margins');
  await me.click(why.getByRole('list', { name: 'Papers found' }).getByRole('button').first(), { settle: 1000 });
  const said = why.getByRole('status', { name: 'Why this paper' });
  await expect(said).toContainText('Not readable.');
  await d.say('For a single paper, it says whether it may be read and which rule decides. Here, it’s a paper that was never shared.', { during: () => me.highlight(said) });
  await me.highlight(null);
});
