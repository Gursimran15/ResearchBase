import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { emptyFields } from '@researchbase/domain/ideas/idea';
import type { Idea } from '@researchbase/domain/types';
import { navProbe, renderWithCore } from '../graph/testUtils';
import { ideasCsv, ideasMarkdown, IdeasScreen } from './Ideas';
import { useNav } from '../nav';
import { IdeaView } from './IdeaView';
import { ProjectsScreen } from './Projects';
import { ProjectView } from './ProjectView';

beforeEach(() => localStorage.clear());

const blankFields = emptyFields();

describe('idea exports', () => {
  const core = new SimulatedCore({ persist: false });
  const snap = core.getSnapshot();
  const tricky: Idea = { id: 'i-x', title: 'Commas, "quotes" | pipes', status: 'proposed', projectId: null, ownerId: snap.me.id, contributors: [], fromProblemId: null, linkedWorkIds: [], noveltyVerified: false, updatedAt: '2026-12-01T00:00:00Z', fields: { ...blankFields, problem: 'line one\nline two' } };

  it('CSV quotes commas, quotes and newlines (RFC 4180)', () => {
    const csv = ideasCsv(snap, [tricky]);
    const [head, row] = csv.split('\r\n');
    expect(head!.startsWith('Title,Status,Project')).toBe(true);
    expect(row!.startsWith('"Commas, ""quotes"" | pipes",Proposed,Personal')).toBe(true);
    expect(csv).toContain('"line one\nline two"');
    expect(csv).toContain('no (provisional)');
  });

  it('Markdown escapes pipes and newlines so the table stays intact', () => {
    const md = ideasMarkdown(snap, [tricky]);
    const row = md.trim().split('\n')[2]!;
    expect(row).toContain('Commas, "quotes" \\| pipes');
    expect(row).toContain('line one<br>line two');
    expect(row.split(/(?<!\\)\|/).length).toBe(8);
  });
});

describe('an export holds nothing that another program runs (review M38-09)', () => {
  const core = new SimulatedCore({ persist: false });
  const snap = core.getSnapshot();
  const bad: Idea = { id: 'i-y', title: '=HYPERLINK("http://evil.example")', status: 'proposed', projectId: null, ownerId: snap.me.id, contributors: [], fromProblemId: null, linkedWorkIds: [], noveltyVerified: false, updatedAt: '2026-12-01T00:00:00Z', fields: { ...blankFields, problem: '![x](http://evil.example/x.png)' } };
  it('CSV has no formula', () => { expect(ideasCsv(snap, [bad])).not.toMatch(/(^|,|")=HYPERLINK/m); });
  it('Markdown has no picture that is loaded', () => {
    const md = ideasMarkdown(snap, [bad]);
    expect(md).toContain('evil.example/x.png');
    expect(md).not.toContain('![x](');
  });
});

describe('IdeasScreen board', () => {
  it('moves an idea with the keyboard alternative and with the arrow buttons', async () => {
    const { core, container } = renderWithCore(<IdeasScreen params={{}} />);
    const id = 'idea-cost-model';
    expect(core.getSnapshot().ideas.find((i) => i.id === id)!.status).toBe('proposed');
    const card = container.querySelector(`[data-idea-id="${id}"]`) as HTMLElement;
    await act(async () => {
      fireEvent.keyDown(card, { key: 'ArrowRight', altKey: true });
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === id)!.status).toBe('exploring');
    expect(container.querySelector(`[data-status="exploring"] [data-idea-id="${id}"]`)).not.toBeNull();
    const moved = container.querySelector(`[data-idea-id="${id}"]`) as HTMLElement;
    await act(async () => {
      fireEvent.click(within(moved).getByRole('button', { name: 'Move to Proposed' }));
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === id)!.status).toBe('proposed');
    // Alt+Left on the first column does nothing.
    const back = container.querySelector(`[data-idea-id="${id}"]`) as HTMLElement;
    await act(async () => {
      fireEvent.keyDown(back, { key: 'ArrowLeft', altKey: true });
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === id)!.status).toBe('proposed');
  });

  it('accepts a drop on another column', async () => {
    const { core, container } = renderWithCore(<IdeasScreen params={{}} />);
    const store: Record<string, string> = {};
    const dataTransfer = { setData: (k: string, v: string) => (store[k] = v), getData: (k: string) => store[k] ?? '', effectAllowed: '' };
    fireEvent.dragStart(container.querySelector('[data-idea-id="idea-hashing-bench"]')!, { dataTransfer });
    const done = container.querySelector('[data-status="done"]')!;
    fireEvent.dragOver(done, { dataTransfer });
    expect(done.classList.contains('is-drop')).toBe(true);
    await act(async () => {
      fireEvent.drop(done, { dataTransfer });
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === 'idea-hashing-bench')!.status).toBe('done');
  });

  it('project filter narrows the board', () => {
    const { container } = renderWithCore(<IdeasScreen params={{}} />);
    const all = container.querySelectorAll('[data-idea-id]').length;
    fireEvent.change(screen.getByLabelText('Project filter'), { target: { value: 'p-routing' } });
    const some = container.querySelectorAll('[data-idea-id]').length;
    expect(some).toBeGreaterThan(0);
    expect(some).toBeLessThan(all);
  });

  it('Make idea promotes an open problem and opens the new idea', async () => {
    const { core } = renderWithCore(<IdeasScreen params={{ view: 'problems' }} />);
    const open = core.getSnapshot().problems.filter((p) => p.status === 'open');
    expect(open.length).toBeGreaterThan(0);
    const section = screen.getByRole('region', { name: open[0]!.title });
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Make idea' }));
    });
    const s = core.getSnapshot();
    expect(s.problems.find((p) => p.id === open[0]!.id)!.status).toBe('promoted');
    const t = navProbe.active!.target;
    expect(t.kind).toBe('idea');
    const idea = s.ideas.find((i) => t.kind === 'idea' && i.id === t.ideaId)!;
    expect(idea.fromProblemId).toBe(open[0]!.id);
    expect(idea.fields.problem).toBe(open[0]!.title);
  });

  it('opens the New idea dialog from params and creates a personal idea', async () => {
    const { core } = renderWithCore(<IdeasScreen params={{ new: '1' }} />);
    const dialog = screen.getByRole('dialog', { name: 'New research idea' });
    const create = within(dialog).getByRole('button', { name: 'Create and open' });
    expect(create).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Sketch-based admission for tiny caches' } });
    await act(async () => {
      fireEvent.click(create);
    });
    const idea = core.getSnapshot().ideas.find((i) => i.title === 'Sketch-based admission for tiny caches')!;
    expect(idea.projectId).toBeNull();
    expect(idea.noveltyVerified).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('table view lists ideas and changes status inline', async () => {
    const { core } = renderWithCore(<IdeasScreen params={{}} />);
    fireEvent.click(screen.getByRole('radio', { name: /Table/ }));
    const any = screen.getAllByRole('combobox', { name: /^Status of / })[0] as HTMLSelectElement;
    const title = any.getAttribute('aria-label')!.replace('Status of ', '');
    await act(async () => {
      fireEvent.change(any, { target: { value: 'paused' } });
    });
    expect(core.getSnapshot().ideas.find((i) => i.title === title)!.status).toBe('paused');
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeInTheDocument();
  });
});

describe('IdeaView', () => {
  it('autosaves a field on blur and editing novelty makes it provisional again', async () => {
    const { core } = renderWithCore(<IdeaView ideaId="idea-transit-rov" />);
    expect(core.getSnapshot().ideas.find((i) => i.id === 'idea-transit-rov')!.noveltyVerified).toBe(true);
    expect(screen.getByText('Checked against a literature search')).toBeInTheDocument();
    const hyp = screen.getByLabelText('Hypothesis');
    fireEvent.change(hyp, { target: { value: 'Transit networks filter most invalid routes.' } });
    expect(core.getSnapshot().ideas.find((i) => i.id === 'idea-transit-rov')!.fields.hypothesis).not.toBe('Transit networks filter most invalid routes.');
    await act(async () => {
      fireEvent.blur(hyp);
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === 'idea-transit-rov')!.fields.hypothesis).toBe('Transit networks filter most invalid routes.');
    const nov = screen.getByLabelText('Novelty');
    fireEvent.change(nov, { target: { value: 'Changed novelty argument.' } });
    await act(async () => {
      fireEvent.blur(nov);
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === 'idea-transit-rov')!.noveltyVerified).toBe(false);
    await waitFor(() => expect(screen.getByText('Provisional')).toBeInTheDocument());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark as checked' }));
    });
    expect(core.getSnapshot().ideas.find((i) => i.id === 'idea-transit-rov')!.noveltyVerified).toBe(true);
  });

  it('shows every template field', () => {
    renderWithCore(<IdeaView ideaId="idea-cost-model" />);
    for (const l of ['Problem', 'Motivation', 'Existing literature', 'People who take part', 'Gap in existing work', 'Hypothesis', 'Novelty', 'Intellectual merit', 'Broader impact', 'Feasibility', 'Evaluation plan', 'Risks', 'Possible venues']) expect(screen.getByLabelText(l)).toBeInTheDocument();
  });

  it('shows its nuggets with their place, and one that was deleted no more', async () => {
    const core = new SimulatedCore({ persist: false });
    const work = 'w-lattice';
    const ideaId = await core.saveIdea({ title: 'My own', linkedWorkIds: [work] });
    for (const n of core.getSnapshot().nuggets) await core.removeNugget(n.id);
    renderWithCore(<IdeaView ideaId={ideaId} />, core);
    const now = () => core.getSnapshot().ideas.find((i) => i.id === ideaId)!;
    let id = '';
    await act(async () => { id = await core.saveNugget({ workId: work, kind: 'claim', text: 'A cheap claim', quote: 'It is cheap.', pieceId: '', checked: true, at: { page: 2, start: 0, end: 4 } }); });
    await act(async () => { await core.saveNugget({ workId: 'w-rov', kind: 'claim', text: 'Of a paper that is not linked', quote: '', pieceId: '', checked: true }); });
    const box = within(screen.getByRole('region', { name: 'Nuggets' }));
    expect(box.queryByText('It is cheap.')).toBeNull();
    fireEvent.click(box.getByRole('button', { name: 'Choose' }));
    expect(box.getAllByRole('button', { name: /^Add / })).toHaveLength(1);
    await act(async () => { fireEvent.click(box.getByRole('button', { name: 'Add “A cheap claim”' })); });
    expect(now().nuggetIds).toEqual([id]);
    expect(box.getByText('It is cheap.')).toBeInTheDocument();
    expect(box.getByRole('button', { name: /, page 2$/ })).toBeInTheDocument();
    await act(async () => { await core.removeNugget(id); });
    expect(box.queryByText('A cheap claim')).toBeNull();
  });

  it('is deleted only after a question', async () => {
    const core = new SimulatedCore({ persist: false });
    const id = await core.saveIdea({ title: 'Short-lived' });
    renderWithCore(<IdeaView ideaId={id} />, core);
    fireEvent.click(screen.getByRole('button', { name: 'Delete idea' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete “Short-lived”?' });
    expect(core.getSnapshot().ideas.some((i) => i.id === id)).toBe(true);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' })); });
    expect(core.getSnapshot().ideas.some((i) => i.id === id)).toBe(false);
  });

  it('closes its tab when it is deleted, and not before (review M38-07)', async () => {
    const core = new SimulatedCore({ persist: false });
    const id = await core.saveIdea({ title: 'Short-lived' });
    function Opened() { const nav = useNav(); return <><button type="button" onClick={() => nav.open({ kind: 'idea', ideaId: id })}>open it</button><IdeaView ideaId={id} /></>; }
    renderWithCore(<Opened />, core);
    fireEvent.click(screen.getByRole('button', { name: 'open it' }));
    const there = () => navProbe.tabs.some((t) => t.target.kind === 'idea');
    fireEvent.click(screen.getByRole('button', { name: 'Delete idea' }));
    expect(there()).toBe(true);
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' })); });
    expect(there()).toBe(false);
  });

  it('links and unlinks by name: what was linked elsewhere meanwhile stays (review M38-03)', async () => {
    const core = new SimulatedCore({ persist: false });
    const id = await core.saveIdea({ title: 'My own', linkedWorkIds: ['w-lattice'] });
    renderWithCore(<IdeaView ideaId={id} />, core);
    const now = () => core.getSnapshot().ideas.find((i) => i.id === id)!.linkedWorkIds;
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await act(async () => { await core.linkIdea(id, { papers: { add: ['w-rov'] } }); });
    const dialog = within(screen.getByRole('dialog'));
    const size = core.getSnapshot().works.find((w) => w.work.id === 'w-sizeaware')!.work.title;
    fireEvent.click(dialog.getAllByRole('checkbox').find((c) => (c as HTMLInputElement).checked)!);
    fireEvent.click(dialog.getAllByRole('checkbox', { name: new RegExp(size.slice(0, 20)) })[0]!);
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Save links' })); });
    expect(now()).toContain('w-rov');
    expect(now()).not.toContain('w-lattice');
    expect(now()).toHaveLength(2);
  });

  it('shows a clear message for an unknown idea', () => {
    renderWithCore(<IdeaView ideaId="nope" />);
    expect(screen.getByText('Idea not available')).toBeInTheDocument();
  });
});

describe('Projects and ProjectView', () => {
  it('groups projects by workspace and creates a project', async () => {
    const { core } = renderWithCore(<ProjectsScreen />);
    expect(screen.getByText(/Personal · only on this computer/)).toBeInTheDocument();
    expect(screen.getByText('Adaptive Edge Caching')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /New project/ }));
    const dialog = screen.getByRole('dialog', { name: 'New project' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Workload atlas' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    });
    expect(core.getSnapshot().projects.some((p) => p.name === 'Workload atlas')).toBe(true);
    const t = navProbe.active!.target;
    expect(t.kind).toBe('project');
  });

  it('a member outside a selected-members project does not see it', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.switchPersona('m-ben');
    renderWithCore(<ProjectsScreen />, core);
    expect(screen.queryByText(/Proposal: cache-aware routing/)).toBeNull();
  });

  it('subtabs switch sections and settings show who can and cannot see the project', async () => {
    const { core } = renderWithCore(<ProjectView tabKey="area:home" projectId="p-grant" section="settings" />);
    expect(screen.getByText(/Can see this project \(2\)/)).toBeInTheDocument();
    expect(screen.getByText(/Cannot see it/)).toBeInTheDocument();
    const ai = screen.getByLabelText('AI policy for this project') as HTMLSelectElement;
    expect(ai.value).toBe(core.getSnapshot().projects.find((p) => p.id === 'p-grant')!.aiPolicy);
    expect(screen.getByRole('checkbox', { name: /Online-only/ })).toBeChecked();
    fireEvent.click(screen.getByRole('tab', { name: /Papers/ }));
    const t = navProbe.active!.target;
    expect(t.kind === 'project' && t.section).toBe('papers');
  });

  it('a non-owner cannot change project settings', () => {
    renderWithCore(<ProjectView tabKey="x" projectId="p-routing" section="settings" />);
    expect(screen.getByText(/Only the project owner/)).toBeInTheDocument();
    expect(screen.getByLabelText('AI policy for this project')).toBeDisabled();
  });

  it('papers section filters by folder, including subfolders', () => {
    renderWithCore(<ProjectView tabKey="x" projectId="p-cache" section="papers" />);
    const rows = () => screen.getAllByRole('row').length - 1;
    const all = rows();
    fireEvent.click(screen.getByRole('button', { name: /^Methods\s*\d+$/ }));
    const methods = rows();
    expect(methods).toBeLessThan(all);
    expect(methods).toBeGreaterThan(0);
  });

  it('a workspace owner can change the AI policy', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.switchPersona('m-chandra');
    renderWithCore(<ProjectView tabKey="x" projectId="p-cache" section="settings" />, core);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('AI policy for this project'), { target: { value: 'disabled' } });
    });
    expect(core.getSnapshot().projects.find((p) => p.id === 'p-cache')!.aiPolicy).toBe('disabled');
  });

  it('the project owner (a researcher in the workspace) can change the AI policy', async () => {
    const core = new SimulatedCore({ persist: false });
    renderWithCore(<ProjectView tabKey="x" projectId="p-cache" section="settings" />, core);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('AI policy for this project'), { target: { value: 'lab-only' } });
    });
    expect(core.getSnapshot().projects.find((p) => p.id === 'p-cache')!.aiPolicy).toBe('lab-only');
  });

  it('a contributor who does not own the project cannot change its settings', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.switchPersona('m-ben');
    renderWithCore(<ProjectView tabKey="x" projectId="p-cache" section="settings" />, core);
    expect(screen.getByLabelText('AI policy for this project')).toBeDisabled();
  });
});
