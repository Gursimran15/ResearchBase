import net from 'node:net';
import { expect, standardSetup, tutorial } from '../tutorial';

/** A port of this computer where nothing listens: the check in the video reaches no real model, not even one the viewer's computer runs. */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}
let address = '';

tutorial({
  id: '09-ai',
  title: 'AI, if you want it',
  summary: 'AI is off until you turn it on. Where content may go, choosing a model (one on your computer, your institution’s, or a cloud service with your own key), what the check says when no model answers, seeing each request before it is sent. AI applications such as Claude Desktop have a video of their own. No model runs in this video: nothing is shown answering.',
  covers: ['feature:ai-off-by-default', 'feature:ai-privacy-mode', 'feature:ai-provider', 'failure:ai-model-not-reached', 'feature:ai-request-preview', 'feature:ai-instructions'],
  // The check asks the closed port above, on this computer, and nothing else (review R4-4-02).
  routes: ['ai'],
  setup: async (d) => {
    const me = await standardSetup(d);
    address = `http://127.0.0.1:${await closedPort()}/v1`;
    await me.page.getByRole('complementary', { name: 'Main areas' }).getByRole('button', { name: 'Settings', exact: true }).click();
    await me.page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI and privacy', exact: true }).click();
  },
}, async (d) => {
  const me = d.on;
  const p = me.page;
  const region = p.getByRole('region', { name: 'AI and privacy' });

  d.chapter('Off until you turn it on');
  await d.say('AI is optional, and it’s off at first. With AI off, reading, marking, search, graphs, groups and export all work in full.', {
    during: () => me.highlight(region.getByRole('paragraph').first()),
  });
  await me.highlight(null);
  await me.click(region.getByRole('checkbox', { name: 'AI features enabled' }), { settle: 800 });
  await expect(region.getByRole('checkbox', { name: 'AI features enabled' })).toBeChecked();

  d.chapter('Where content may go');
  const modes = region.getByRole('radiogroup', { name: 'AI privacy mode' });
  await d.say('Then you choose where your content may go: nowhere, only to a model on this computer, only to your group’s, or to a cloud model, either after you confirm each request or without asking.', {
    during: () => me.highlight(modes),
  });
  await me.highlight(null);
  await me.click(modes.getByRole('radio', { name: /^Local only/ }), { settle: 800 });
  await d.say('A project can narrow this further for its own papers, and the stricter rule always applies.', { during: () => me.point(p.getByRole('table', { name: 'Project AI policies' })) });

  d.chapter('Choose a model');
  const form = region.getByRole('form', { name: 'Model provider' });
  const where = form.getByRole('combobox', { name: 'Where the model runs' });
  await me.point(where);
  await where.selectOption({ label: 'A model on this computer' });
  await p.waitForTimeout(600);
  await d.say('ResearchBase doesn’t come with a model or an account. It works with a model on this computer, such as Ollama or LM Studio, your institution’s model server, or a cloud service with a key of your own.', {
    during: () => me.highlight(form.getByRole('combobox', { name: 'Which service' })),
  });
  await me.highlight(null);
  await me.type(form.getByLabel('Address'), address, { clear: true });
  await me.type(form.getByLabel('Model', { exact: true }), 'any-model', { clear: true });
  await me.click(form.getByRole('button', { name: 'Save and check' }), { settle: 2500 });
  const said = form.getByRole('status');
  await expect(said).toBeVisible({ timeout: 30_000 });
  await d.say('In this video, no model runs at that address, so the check says exactly where it stopped. With a model running, it tells you that the model answers.', { during: () => me.highlight(said) });
  await me.highlight(null);

  d.chapter('See each request first');
  const ask = form.getByRole('group', { name: 'Show each request before it is sent' });
  await d.say('Each request can be shown to you before it’s sent, with exactly the text that would go. This is on at first for every kind of model, and wherever a rule asks for your confirmation, the request is shown anyway.', { during: () => me.highlight(ask) });
  await me.highlight(null);
  await d.say('You can change the instructions given to the model. Write a copy, and the next request uses it.', { during: () => me.point(region.getByRole('button', { name: 'Write a copy to change' })) });

  d.chapter('AI applications on this computer');
  await d.say('Claude Desktop, ChatGPT desktop and other AI applications on this computer are set up on their own page, AI applications, along with the papers you choose for them. There’s a separate video on it.', {
    during: () => me.point(p.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI applications', exact: true })),
  });
});
