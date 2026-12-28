import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { WikiScreen } from '../screens/Wiki';
import { PaperDetails } from '../dialogs/PaperDetails';
import { navProbe, renderWithCore } from '../graph/testUtils';

// Run 4 W9: the page of a paper or project, made from the library, with one's own notes under it. Demonstration data.
/** A paper of one's own whose title no other paper has, so that a list names it once. */
const first = (core: SimulatedCore) => { const all = core.getSnapshot().works; return all.find((w) => !w.group && !w.locked && all.filter((x) => x.work.title === w.work.title).length === 1)!; };

describe('the page of a paper (Run 4 W9)', () => {
  it('shows what is made from the library, marked as such, and a new mark appears without anything else to do', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    renderWithCore(<WikiScreen tabKey="t" pageId={`paper:${w.work.id}`} />, core);
    expect(await screen.findByRole('heading', { level: 1, name: w.work.title })).toBeInTheDocument();
    expect(screen.getByText('Made from your library')).toBeInTheDocument();
    for (const h of ['Details and citation', 'Reading', 'Marks', 'Notes', 'Related papers in your library', 'Pages that mention it', 'Your own notes']) expect(screen.getByRole('heading', { level: 2, name: h })).toBeInTheDocument();
    const marks = () => within(screen.getByRole('region', { name: 'Marks' })).queryAllByText(/A passage marked for this test/).length;
    const before = marks();
    const versionId = w.versions[0]!.version.id;
    await act(async () => { await core.addAnnotation({ workId: w.work.id, anchor: { versionId, pieceId: 'page-1', page: 1, start: 0, end: 4, quote: 'A passage marked for this test', prefix: '', suffix: '' }, category: 'claim', body: 'It holds.', audience: { kind: 'private' } }); });
    await waitFor(() => expect(marks()).toBe(before + 1));
  });

  it('shows a quote, a title and a note as written: no backslash, and no emphasis, code, formula or link made of them (review R4-2-01)', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    const odd = 'as in [12], cache_size and block_size, *two* `ways` $x$ [[Evil]] \\ok';
    const versionId = w.versions[0]!.version.id;
    await core.addAnnotation({ workId: w.work.id, anchor: { versionId, pieceId: 'page-1', page: 1, start: 0, end: 4, quote: odd, prefix: '', suffix: '' }, category: 'claim', body: '# not a heading, _really_', audience: { kind: 'private' } });
    renderWithCore(<WikiScreen tabKey="t" pageId={`paper:${w.work.id}`} />, core);
    const region = await screen.findByRole('region', { name: 'Marks' });
    const item = await within(region).findByText((_, el) => el?.tagName === 'LI' && el.textContent!.includes('as in [12]'));
    expect(item.textContent).toContain(odd);
    expect(item.textContent).toContain('# not a heading, _really_');
    expect(item.textContent).not.toMatch(/\\[[\]_*`$#]/);
    expect(item.querySelector('em, strong, code, [class*="md-tex"], [class*="md-math"], h1, h2, h3')).toBeNull();
    expect(within(item).queryByRole('button', { name: 'Evil' })).toBeNull();
  });

  it('text that begins with a number and a dot or bracket is shown as written, with no backslash and no list (review R4-2b-01)', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    const versionId = w.versions[0]!.version.id;
    await core.addAnnotation({ workId: w.work.id, anchor: { versionId, pieceId: 'page-1', page: 1, start: 0, end: 4, quote: '3.2 Results [1]', prefix: '', suffix: '' }, category: 'claim', body: '1. first 2) second', audience: { kind: 'private' } });
    renderWithCore(<WikiScreen tabKey="t" pageId={`paper:${w.work.id}`} />, core);
    const region = await screen.findByRole('region', { name: 'Marks' });
    const item = await within(region).findByText((_, el) => el?.tagName === 'LI' && el.textContent!.includes('Results [1]'));
    expect(item.textContent).toContain('“3.2 Results [1]”');
    expect(item.textContent).toContain(': 1. first 2) second');
    expect(item.textContent).not.toContain('\\');
    expect(item.querySelector('ol')).toBeNull();
  });

  it('Ctrl+P prints the made page as shown, its links as words (review R4-2-10)', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    const printHtml = vi.fn(async (_html: string) => true);
    (globalThis as { rb?: unknown }).rb = { call: vi.fn(), onEvent: vi.fn(() => () => {}), printHtml };
    try {
      renderWithCore(<WikiScreen tabKey="t" pageId={`paper:${w.work.id}`} />, core);
      await screen.findByRole('heading', { level: 1, name: w.work.title });
      await screen.findByRole('region', { name: 'Marks' });
      act(() => { window.dispatchEvent(new Event('rb:print', { cancelable: true })); });
      await waitFor(() => expect(printHtml).toHaveBeenCalledTimes(1));
      const html = printHtml.mock.calls[0]![0];
      expect(html).toContain(`<h1>${w.work.title.replace(/&/g, '&#38;')}</h1>`);
      expect(html).toContain('Details and citation');
      expect(html).not.toContain('<button');
      expect(await screen.findByText('Sent to the printer.')).toBeInTheDocument();
    } finally {
      delete (globalThis as { rb?: unknown }).rb;
    }
  });

  it('Write on this page makes one page of one’s own, opens it, and its text stands under the made part, as written', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    const save = vi.spyOn(core, 'saveWikiPage');
    renderWithCore(<WikiScreen tabKey="t" pageId={`paper:${w.work.id}`} />, core);
    fireEvent.click(await screen.findByRole('button', { name: 'Write on this page' }));
    await waitFor(() => expect(navProbe.active!.target.kind).toBe('wiki'));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ about: { kind: 'paper', id: w.work.id }, title: `On: ${w.work.title}`.slice(0, 280) }));
    const own = core.getSnapshot().wikiPages.find((p) => p.about?.id === w.work.id)!;
    expect(navProbe.active!.target).toEqual({ kind: 'wiki', pageId: own.id });
    await act(async () => { await core.saveWikiPage({ id: own.id, title: own.title, body: 'My **own** view.', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: own.workspaceId }); });
    const region = await screen.findByRole('region', { name: 'Your own notes' });
    await waitFor(() => expect(region).toHaveTextContent('My own view.'));
    expect(within(region).getByRole('button', { name: 'Edit your notes' })).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Write on this page' })).toBeNull();
  });

  it('the page of a paper merged into another acts on the kept paper: writing and opening go to it (review R4-2b-02)', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    // As the core answers for an id that was merged away: the page of the paper it went into.
    const made = core.generatedPage.bind(core);
    core.generatedPage = (of) => made(of.id === 'merged-away' ? { kind: 'paper', id: w.work.id } : of);
    const save = vi.spyOn(core, 'saveWikiPage');
    renderWithCore(<WikiScreen tabKey="t" pageId="paper:merged-away" />, core);
    fireEvent.click(await screen.findByRole('button', { name: 'Open the paper' }));
    expect(navProbe.active!.target).toMatchObject({ workId: w.work.id });
    fireEvent.click(await screen.findByRole('button', { name: 'Write on this page' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![0].about).toEqual({ kind: 'paper', id: w.work.id });
  });

  it('one’s own page leads back to the made one; a paper’s details and the wiki’s start page lead to it', async () => {
    const core = new SimulatedCore({ persist: false });
    const w = first(core);
    const id = await core.saveWikiPage({ title: 'On it', body: 'x', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: core.getSnapshot().workspaces.find((x) => x.kind === 'personal')!.id, about: { kind: 'paper', id: w.work.id } });
    const r = renderWithCore(<WikiScreen tabKey="t" pageId={id} />, core);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to its page' }));
    expect(navProbe.active!.target).toEqual({ kind: 'wiki', pageId: `paper:${w.work.id}` });
    r.unmount();
    const d = renderWithCore(<PaperDetails workId={w.work.id} />, core);
    fireEvent.click(screen.getByRole('button', { name: /Its page/ }));
    expect(navProbe.active!.target).toEqual({ kind: 'wiki', pageId: `paper:${w.work.id}` });
    d.unmount();
    renderWithCore(<WikiScreen tabKey="t" />, core);
    const list = screen.getByRole('list', { name: 'Paper pages' });
    fireEvent.click(within(list).getByRole('button', { name: w.work.title }));
    expect(navProbe.active!.target).toEqual({ kind: 'wiki', pageId: `paper:${w.work.id}` });
    expect(screen.getByRole('list', { name: 'Project pages' })).toBeInTheDocument();
  });

  it('a paper that is gone has no page, and says so', async () => {
    renderWithCore(<WikiScreen tabKey="t" pageId="paper:not-there" />, new SimulatedCore({ persist: false }));
    expect(await screen.findByText(/This paper is not in your library any more/)).toBeInTheDocument();
  });

  it('the page of a project lists its papers', async () => {
    const core = new SimulatedCore({ persist: false });
    const project = core.getSnapshot().projects[0]!;
    const one = core.getSnapshot().works.find((w) => w.projectIds.includes(project.id))!;
    renderWithCore(<WikiScreen tabKey="t" pageId={`project:${project.id}`} />, core);
    const papers = await screen.findByRole('region', { name: 'Papers' });
    await waitFor(() => expect(papers).toHaveTextContent(one.work.title));
    fireEvent.click(screen.getByRole('button', { name: /Open the project/ }));
    expect(navProbe.active!.target).toEqual({ kind: 'project', projectId: project.id });
  });
});
