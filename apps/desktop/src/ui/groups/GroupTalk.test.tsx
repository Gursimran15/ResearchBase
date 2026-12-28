import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GroupLibraryView, GroupPaper, GroupProject } from '@researchbase/domain/groupLibrary';
import type { SharedItem } from '@researchbase/domain/groupShared';
import type { GroupView } from '@researchbase/domain/groups';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { GroupTalkDialog, type GroupTalkCore, type TalkAbout } from './GroupTalk';

const at = new Date().toISOString();
const group: GroupView = { workspaceId: 'ws_1', name: 'Synthetic lab', origin: 'https://lab.example.org', state: 'open', waiting: 0, held: 0, conflicts: 0, leftOut: 0, last: null, lastDone: null };
const project = (over: Partial<GroupProject> = {}): GroupProject => ({ id: 'p1', name: 'Shared', visibility: 'group', ownerId: 'm1', role: 'researcher', filePolicy: 'none', ...over });
const paper: GroupPaper = { id: 'w1', title: 'Synthetic paper', authors: [], year: 2024, venue: '', citationKey: 'k', entryType: 'article', status: 'published', places: ['p1', 'p2', 'p3'].map((projectId) => ({ projectId, folderId: null })), unsent: false };
const library = (...projects: GroupProject[]): GroupLibraryView => ({
  workspaceId: 'ws_1', memberId: 'm2', directory: { projects, people: [{ id: 'm1', name: 'Ada Test', role: 'owner' }, { id: 'm2', name: 'Ben Test', role: 'researcher' }] }, folders: [], papers: [paper], trash: [],
});
const all = { edit: true, remove: true, restore: false, comment: true };
const none = { edit: false, remove: false, restore: false, comment: false };
const common = { projectId: 'p1', createdAt: at, unsent: false, comments: [] };
const note: SharedItem = { ...common, id: 'n1', kind: 'shared-annotation', authorId: 'm1', workId: 'w1', category: 'question', text: 'Is this so?', quote: 'we show that', page: 3, may: { ...none, comment: true }, comments: [{ id: 'c1', projectId: 'p1', authorId: 'm2', createdAt: at, unsent: true, text: 'Yes,\nby lemma 2.', may: { ...all, comment: false } }] };
const talk: SharedItem = { ...common, id: 'd1', kind: 'discussion', authorId: 'm2', workId: 'w1', title: 'The second lemma', settled: false, may: all };
const page: SharedItem = { ...common, id: 'g1', kind: 'page', authorId: 'm1', workId: 'w1', title: 'Handout on it', text: '**Claims** and [[Other page]], [[paper:w9]] <script>x</script>\n\n![[paper:w1#p2@0,0,0.5,0.5;v1|The plot]]', handout: true, may: all };
const session: SharedItem = { ...common, id: 's1', kind: 'session', authorId: 'm1', workId: 'w1', date: '2027-01-12', presenterId: 'm2', handoutPageId: 'g1', archived: false, questions: ['Why n > 1?', 'And then?'], may: { ...all, comment: false } };

const fake = (items: SharedItem[] = [], over: Partial<Record<keyof GroupTalkCore, unknown>> = {}) =>
  ({ groupShared: vi.fn(async () => items), groupSharedChange: vi.fn(async () => 'new_1'), ownAnnotations: vi.fn(async () => []), ...over }) as unknown as GroupTalkCore;
const show = async (core: GroupTalkCore, o: { projects?: GroupProject[]; about?: TalkAbout; onClose?: () => void; snap?: SimulatedCore } = {}) => {
  const view = library(...(o.projects ?? [project()]));
  const dialog = () => <GroupTalkDialog core={core} group={group} view={view} about={o.about ?? { paper }} onClose={o.onClose ?? (() => undefined)} />;
  renderLib(dialog(), o.snap ?? new SimulatedCore({ persist: false }));
  await waitFor(() => expect(screen.queryByText('Reading…')).toBeNull());
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const form = (name: string) => screen.getByRole('form', { name });

describe('what a group says about a paper', () => {
  it('shows notes, discussions, pages and sessions with who wrote them, and only what this member may do', async () => {
    await show(fake([note, talk, page, session]));
    const n = screen.getByRole('article', { name: 'Research question: Is this so?' });
    expect(n).toHaveTextContent('Ada Test');
    expect(n).toHaveTextContent('“we show that” (page 3)');
    expect(within(n).getByRole('list', { name: 'Comments' })).toHaveTextContent(/You.*Not sent yet.*Yes, by lemma 2\./);
    expect(within(n).getAllByRole('button').map((b) => b.textContent)).toEqual(['Comment', 'Edit', 'Remove…']);
    const s = screen.getByRole('article', { name: 'Reading session on 2027-01-12' });
    expect(s).toHaveTextContent('You present.');
    // The day it was planned for, in every time zone.
    expect(s).toHaveTextContent(new Date(2027, 0, 12).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
    expect(s).toHaveTextContent('Handout: Handout on it');
    expect(within(s).getByRole('list', { name: 'Questions to discuss' })).toHaveTextContent('Why n > 1?And then?');
    const p = screen.getByRole('article', { name: 'Page: Handout on it' });
    fireEvent.click(within(p).getByText('Read the page'));
    // No part of a paper is drawn on a group's page (review M37-05).
    expect(within(p).queryByRole('figure')).toBeNull();
    expect(p.querySelector('strong + *, .md-preview strong')).not.toBeNull();
    expect(p).toHaveTextContent('<script>x</script>');
    // Links between pages lead nowhere here: they are words, not buttons that do nothing.
    expect(p.querySelectorAll('.wikilink')).toHaveLength(0);
  });

  it('what the restored server does not have can be read and let go, after asking', async () => {
    const core = fake([{ ...note, lost: true, unsent: true, may: none }, { ...talk, lost: true, may: none }, page]);
    await show(core);
    const n = screen.getByRole('article', { name: 'Research question: Is this so?' });
    expect(n).toHaveTextContent('Not on the server');
    const offered = within(n).getAllByRole('button', { name: 'Remove from this computer…' });
    expect([offered.length, within(n).getAllByRole('button')[0]]).toEqual([1, offered[0]]);
    expect(within(screen.getByRole('article', { name: 'Page: Handout on it' })).queryByRole('button', { name: /from this computer/ })).toBeNull();
    fireEvent.click(within(screen.getByRole('article', { name: 'Discussion: The second lemma' })).getByRole('button'));
    const sure = screen.getByRole('dialog', { name: 'Remove this discussion from this computer?' });
    expect(sure).not.toHaveTextContent('comments');
    fireEvent.click(within(sure).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(offered[0]!);
    expect(screen.getByRole('dialog', { name: 'Remove this note from this computer?' })).toHaveTextContent('It comes back only if its author sends it again. The comments on it go too, yours included.');
    expect(core.groupSharedChange).not.toHaveBeenCalled();
    fireEvent.click(button('Remove from this computer'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'let-go', id: 'n1' }));
    await waitFor(() => expect(screen.getByText('Removed from this computer.')).toBeInTheDocument());
  });

  it('a viewer reads and is offered nothing to write', async () => {
    await show(fake([{ ...talk, may: none }]), { projects: [project({ role: 'viewer' })] });
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['', 'Close']);
  });

  it('offers the projects this member may write in, and says who will see it', async () => {
    const read = project({ id: 'p3', name: 'Read only', role: 'viewer' });
    await show(fake(), { projects: [project({ role: 'contributor' }), project({ id: 'p2', name: 'Second', visibility: 'selected' }), read] });
    expect(screen.getByText(/Nothing has been written here yet/)).toBeInTheDocument();
    fireEvent.click(button('Start a discussion…'));
    expect(within(screen.getByLabelText('Project')).getAllByRole('option').map((x) => x.textContent)).toEqual(['Shared', 'Second']);
    expect(form('Start a discussion')).toHaveTextContent('Seen by everyone in the group.');
    type('Project', 'p2');
    expect(form('Start a discussion')).toHaveTextContent('Seen by the members who see Second.');
    fireEvent.click(button('Cancel'));
    fireEvent.click(button('Discard'));
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('copies one of the person’s own notes only as the form shows it', async () => {
    const snap = new SimulatedCore({ persist: false });
    const shown = snap.getSnapshot();
    vi.spyOn(snap, 'getSnapshot').mockReturnValue({ ...shown, works: [{ ...shown.works[0]!, work: { ...shown.works[0]!.work, id: 'mine', title: 'SYNTHETIC paper' } }, { ...shown.works[1]!, work: { ...shown.works[1]!.work, id: 'other', title: 'Another' } }] });
    const anchor = { versionId: 'v', pieceId: 'p', quote: 'x'.repeat(400), prefix: 'before', suffix: 'after', start: 0, end: 400, page: 7 };
    const core = fake([], { ownAnnotations: vi.fn(async () => [{ id: 'a1', workId: 'mine', authorId: 'me', anchor, category: 'claim', body: 'My private note', audience: { kind: 'private' }, createdAt: at, replies: [] }]) });
    await show(core, { snap });
    fireEvent.click(button('Share a note…'));
    const pick = await screen.findByLabelText(/Start from one of your own notes/);
    expect(core.ownAnnotations).toHaveBeenCalledWith(['mine']);
    expect(button('Share the note')).toBeDisabled();
    fireEvent.change(pick, { target: { value: 'a1' } });
    expect(screen.getByLabelText('Note')).toHaveValue('My private note');
    expect(core.groupSharedChange).not.toHaveBeenCalled();
    type('Note', 'Said so that others understand it');
    fireEvent.click(button('Share the note'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'share-annotation', projectId: 'p1', workId: 'w1', category: 'claim', text: 'Said so that others understand it', quote: `${'x'.repeat(300)}…`, page: 7 }));
    expect(await screen.findByText('Note shared.')).toBeInTheDocument();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('offers the notes made while reading the group’s file here, of this group’s paper only', async () => {
    const snap = new SimulatedCore({ persist: false });
    const shown = snap.getSnapshot();
    const read = (id: string, workspaceId: string, workId: string) => ({ ...shown.works[0]!, work: { ...shown.works[0]!.work, id, title: 'An older title' }, group: { workspaceId, workId, name: 'Synthetic lab', usable: true } });
    vi.spyOn(snap, 'getSnapshot').mockReturnValue({ ...shown, works: [], groupPapers: [read('gp_here', 'ws_1', 'w1'), read('gp_other', 'ws_2', 'w1'), read('gp_third', 'ws_1', 'w9')] });
    const core = fake([], { ownAnnotations: vi.fn(async () => []) });
    await show(core, { snap });
    fireEvent.click(button('Share a note…'));
    await waitFor(() => expect(core.ownAnnotations).toHaveBeenCalledWith(['gp_here']));
  });

  it('an edit names only what the person changed, with what they saw', async () => {
    const core = fake([session, talk, page]);
    await show(core);
    fireEvent.click(within(screen.getByRole('article', { name: /Reading session/ })).getByRole('button', { name: 'Edit' }));
    expect(button('Plan a reading session…')).toBeDisabled();
    type(/Questions to discuss, one/, 'Why n > 1?\n\n  What for? ');
    type('Who presents', '');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'edit', id: 's1', patch: { presenterId: null, questions: ['Why n > 1?', 'What for?'] }, seen: { presenterId: 'm2', questions: ['Why n > 1?', 'And then?'] } }));
    await waitFor(() => expect(button('Plan a reading session…')).toBeEnabled());
    // Nothing changed: nothing is sent.
    fireEvent.click(within(screen.getByRole('article', { name: /Discussion/ })).getByRole('button', { name: 'Edit' }));
    fireEvent.click(button('Save'));
    expect(core.groupSharedChange).toHaveBeenCalledTimes(1);
    fireEvent.click(within(screen.getByRole('article', { name: /Discussion/ })).getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByLabelText('Settled'));
    fireEvent.click(button('Save'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenLastCalledWith('ws_1', { do: 'edit', id: 'd1', patch: { settled: true }, seen: { settled: false } }));
  });

  it('keeps what was written when it is refused, or when what it is about goes away', async () => {
    let items = [note];
    const core = fake([], { groupShared: vi.fn(async () => items), groupSharedChange: vi.fn(async () => { items = []; throw new Error('That is no longer here.'); }) });
    const closed = vi.fn();
    await show(core, { onClose: closed });
    fireEvent.click(within(screen.getByRole('article')).getAllByRole('button', { name: 'Comment' })[0]!);
    expect(button('Add the comment')).toBeDisabled();
    type('Comment', 'A long answer');
    fireEvent.click(button('Add the comment'));
    expect(await screen.findByRole('alert')).toHaveTextContent('That is no longer here.');
    await waitFor(() => expect(screen.queryByRole('article')).toBeNull());
    expect(screen.getByLabelText('Comment')).toHaveValue('A long answer');
    // Closing asks first.
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(closed).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Discard what you wrote?' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Comment')).toHaveValue('A long answer');
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    fireEvent.click(button('Discard'));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('M27-07: the form takes the focus and gives it back to what opened it', async () => {
    await show(fake([talk]));
    const start = button('Start a discussion…');
    start.focus();
    fireEvent.click(start);
    expect(screen.getByLabelText('Title')).toHaveFocus();
    fireEvent.click(button('Cancel'));
    expect(start).toHaveFocus();
    const edit = within(screen.getByRole('article')).getByRole('button', { name: 'Edit' });
    edit.focus();
    fireEvent.click(edit);
    type('Title', 'The third lemma');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(within(screen.getByRole('article')).getByRole('button', { name: 'Edit' })).toHaveFocus());
  });

  it('M27-07: says when the project is gone and keeps what was being written, to copy', async () => {
    await show(fake(), { about: { project: project({ id: 'p9', name: 'Gone' }) } });
    expect(screen.getByRole('dialog', { name: 'Pages, ideas and reading group of Gone' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/^You no longer see this here\.$/);
    expect(screen.queryByRole('button', { name: /Start a discussion/ })).toBeNull();
    expect(screen.queryByText('Nothing has been written here yet.')).toBeNull();
  });

  it('removes after asking, says who can bring it back, and brings back', async () => {
    const gone: SharedItem = { ...talk, id: 'd2', title: 'Withdrawn', removedBy: 'm2', may: { ...none, restore: true } };
    const core = fake([talk, { ...talk, id: 'd3', title: 'By Ada', authorId: 'm1' }, page, gone]);
    await show(core);
    const remove = (name: string) => { fireEvent.click(within(screen.getByRole('article', { name })).getByRole('button', { name: 'Remove…' })); return screen.getByRole('dialog', { name: /Remove this/ }); };
    expect(remove('Discussion: By Ada')).toHaveTextContent(/Its author can still read it; only the project’s owner and admins can bring it back\. What someone copied or backed up before cannot be taken back\./);
    fireEvent.click(within(screen.getByRole('dialog', { name: /Remove this/ })).getByRole('button', { name: 'Cancel' }));
    expect(remove('Page: Handout on it')).toHaveTextContent(/can still be read under “Removed”, and whoever may edit the project can bring it back/);
    fireEvent.click(within(screen.getByRole('dialog', { name: /Remove this/ })).getByRole('button', { name: 'Cancel' }));
    expect(remove('Discussion: The second lemma')).toHaveTextContent(/with the comments on it,.*only you can bring it back\. What someone copied or backed up before cannot be taken back\./);
    expect(core.groupSharedChange).not.toHaveBeenCalled();
    fireEvent.click(button('Remove'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'remove', id: 'd1' }));
    fireEvent.click(screen.getByText('Removed (1)'));
    const old = within(screen.getByRole('list', { name: 'Removed' }));
    expect(old.getByRole('article')).toHaveTextContent('removed by you');
    await waitFor(() => expect(old.getByRole('button', { name: 'Bring back' })).toBeEnabled());
    fireEvent.click(old.getByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenLastCalledWith('ws_1', { do: 'restore', id: 'd2' }));
  });
});

describe('the pages and reading group of a project', () => {
  it('plans a session on one of its papers, with one of its pages as the handout', async () => {
    const core = fake([page, { ...page, id: 'g2', title: 'Elsewhere', projectId: 'p2' }]);
    await show(core, { about: { project: project() }, projects: [project(), project({ id: 'p2', name: 'Second' })] });
    expect(core.groupShared).toHaveBeenCalledWith('ws_1', { projectId: 'p1' });
    expect(screen.getByRole('dialog', { name: 'Pages, ideas and reading group of Shared' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share a note…' })).toBeNull();
    expect(screen.getAllByText('About “Synthetic paper”').length).toBeGreaterThan(0);
    fireEvent.click(button('Plan a reading session…'));
    expect(screen.queryByLabelText('Project')).toBeNull();
    type('Date', '2027-02-01');
    expect(button('Plan the session')).toBeDisabled();
    type('Paper', 'w1');
    expect(within(screen.getByLabelText('Handout')).getAllByRole('option').map((x) => x.textContent)).toEqual(['No page yet', 'Handout on it']);
    type('Handout', 'g1');
    type('Who presents', 'm1');
    fireEvent.click(button('Plan the session'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'plan-session', projectId: 'p1', workId: 'w1', date: '2027-02-01', presenterId: 'm1', handoutPageId: 'g1', questions: [] }));
  });

  it('writes a page without a paper, and a handout for one', async () => {
    const core = fake();
    await show(core, { about: { project: project({ visibility: 'private' }) }, projects: [project({ visibility: 'private' })] });
    fireEvent.click(button('Write a page…'));
    expect(form('Write a page')).toHaveTextContent('Only you see Shared now; whoever is given it later sees this too.');
    type('Title', 'Notation');
    type('Text (Markdown)', '# One');
    fireEvent.click(button('Save the page'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'write-page', projectId: 'p1', workId: null, title: 'Notation', text: '# One', handout: false }));
  });
});

describe('words this computer does not keep', () => {
  const keep = (residency: 'online-only' | 'metadata') => ({ residency, because: 'Set for this paper', words: false, own: residency });
  const open = (core: GroupTalkCore, residency: 'online-only' | 'metadata', close?: () => void) =>
    renderLib(<GroupTalkDialog core={core} group={group} view={{ ...library(project()), papers: [{ ...paper, keep: keep(residency) }] }} about={{ paper }} onClose={close ?? (() => undefined)} />, new SimulatedCore({ persist: false }));
  const lender = (over: object = {}) => fake([talk], { groupBorrow: vi.fn(async () => undefined), groupGiveBack: vi.fn(async () => undefined), ...over });

  it('online only: fetched while the dialog is open, and given back once when it closes', async () => {
    const core = lender();
    const { unmount } = open(core, 'online-only') as unknown as { unmount: () => void };
    expect(await screen.findByText(/it goes when you close this/)).toBeInTheDocument();
    expect(core.groupBorrow).toHaveBeenCalledTimes(1);
    expect(core.groupBorrow).toHaveBeenCalledWith('ws_1', { workId: 'w1' });
    expect(core.groupGiveBack).not.toHaveBeenCalled();
    unmount();
    expect(core.groupGiveBack).toHaveBeenCalledTimes(1);
    expect(core.groupGiveBack).toHaveBeenCalledWith('ws_1', { workId: 'w1' });
  });

  it('metadata only: asked for only when the person wants it', async () => {
    const core = lender({ groupShared: vi.fn(async () => []) });
    open(core, 'metadata');
    expect(await screen.findByText(/is not kept on this computer/)).toBeInTheDocument();
    expect(core.groupBorrow).not.toHaveBeenCalled();
    // An empty list is not taken for an empty discussion.
    expect(screen.queryByText('Nothing has been written here yet.')).toBeNull();
    fireEvent.click(button('Show what was written'));
    expect(await screen.findByText('Nothing has been written here yet.')).toBeInTheDocument();
    expect(core.groupBorrow).toHaveBeenCalledTimes(1);
  });

  it('without the server it says so, keeps nothing as shown, and can be tried again', async () => {
    const core = lender({ groupShared: vi.fn(async () => []), groupBorrow: vi.fn().mockRejectedValueOnce(new Error('The group server could not be reached.')).mockResolvedValue(undefined) });
    open(core, 'online-only');
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reached');
    expect(screen.queryByText('Nothing has been written here yet.')).toBeNull();
    fireEvent.click(button('Try again'));
    expect(await screen.findByText(/it goes when you close this/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('kept words are not asked for', async () => {
    const core = lender();
    renderLib(<GroupTalkDialog core={core} group={group} view={{ ...library(project()), papers: [{ ...paper, keep: { residency: 'on-demand', because: '', words: true, own: null } }] }} about={{ paper }} onClose={() => undefined} />, new SimulatedCore({ persist: false }));
    expect(await screen.findByRole('article', { name: /The second lemma/ })).toBeInTheDocument();
    expect(core.groupBorrow).not.toHaveBeenCalled();
  });

  it('opened for one reading session, it shows and focuses that one', async () => {
    await show(fake([talk, page, session]), { about: { project: project(), item: 's1' } });
    // An effect after the list is shown sets it.
    await waitFor(() => expect(screen.getByRole('article', { name: 'Reading session on 2027-01-12' })).toHaveFocus());
  });

  it('shares an idea with its template, status and papers of the project; reads, changes and removes one (D-148)', async () => {
    const idea: SharedItem = { ...common, id: 'i1', kind: 'page', authorId: 'm1', workId: null, title: 'Fewer examples', text: '', handout: false, may: all,
      idea: { status: 'exploring', fields: { problem: 'Examples are scarce.', novelty: 'Nobody tried two.' }, workIds: ['w1', 'w_gone'] } };
    const core = fake([idea, { ...page, workId: null }]);
    await show(core, { about: { project: project() } });
    // Ideas and pages apart; an idea is no handout.
    expect(within(screen.getByRole('region', { name: 'Ideas' })).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Idea: Fewer examples']);
    expect(within(screen.getByRole('region', { name: 'Pages' })).getAllByRole('article').map((a) => a.getAttribute('aria-label'))).toEqual(['Page: Handout on it']);
    const card = screen.getByRole('article', { name: 'Idea: Fewer examples' });
    expect(card).toHaveTextContent('Idea · Exploring');
    fireEvent.click(within(card).getByText('Read the idea'));
    expect(card).toHaveTextContent('ProblemExamples are scarce.');
    expect(card).toHaveTextContent('provisional until checked against a literature search');
    expect(within(card).getByRole('list', { name: 'Papers it builds on' })).toHaveTextContent('Synthetic paperA paper you do not see here');
    // A new idea: its own form, without "About a paper"; only the project's papers are offered.
    fireEvent.click(button('Share an idea…'));
    const f = form('Share an idea');
    expect(within(f).queryByLabelText('About a paper, if you like')).toBeNull();
    expect(within(f).queryByLabelText('Text (Markdown)')).toBeNull();
    expect(button('Share the idea')).toBeDisabled();
    type('Title', 'Two suffice');
    type('Status', 'active');
    type(/^Hypothesis/, 'Two examples are enough.');
    type(/^Problem/, '   ');
    fireEvent.click(within(f).getByRole('checkbox', { name: 'Synthetic paper' }));
    fireEvent.click(button('Share the idea'));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'write-idea', projectId: 'p1', title: 'Two suffice', idea: { status: 'active', fields: { hypothesis: 'Two examples are enough.', problem: '   ' }, workIds: ['w1'] } }));
    expect(await screen.findByText('Idea shared.')).toBeInTheDocument();
    // Changing it sends only the idea, with what it was as seen; a paper gone from the project is left out.
    fireEvent.click(within(screen.getByRole('article', { name: 'Idea: Fewer examples' })).getByRole('button', { name: 'Edit' }));
    const e = form('Change the idea');
    expect(within(e).getByText('One paper it builds on is no longer in the project; it is left out when you save.')).toBeInTheDocument();
    type(/^Gap in existing work/, 'Nothing on pairs.');
    fireEvent.click(within(e).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenLastCalledWith('ws_1', { do: 'edit', id: 'i1', patch: { idea: { status: 'exploring', fields: { problem: 'Examples are scarce.', novelty: 'Nobody tried two.', gap: 'Nothing on pairs.' }, workIds: ['w1'] } }, seen: { idea: idea.kind === 'page' ? idea.idea : undefined } }));
    // Removing it says what it means for the others.
    fireEvent.click(within(screen.getByRole('article', { name: 'Idea: Fewer examples' })).getByRole('button', { name: 'Remove…' }));
    expect(screen.getByRole('dialog', { name: 'Remove this idea?' })).toHaveTextContent('whoever may edit the project can bring it back');
  });

  it('an idea saved as it was sends nothing; a new title alone sends no idea (review R5-6j-08)', async () => {
    const idea: SharedItem = { ...common, id: 'i1', kind: 'page', authorId: 'm1', workId: null, title: 'Fewer examples', text: '', handout: false, may: all,
      idea: { status: 'exploring', fields: { problem: 'Examples are scarce.' }, workIds: ['w1'] } };
    const core = fake([idea]);
    await show(core, { about: { project: project() } });
    const edit = () => fireEvent.click(within(screen.getByRole('article', { name: 'Idea: Fewer examples' })).getByRole('button', { name: 'Edit' }));
    edit();
    fireEvent.click(within(form('Change the idea')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Change the idea' })).toBeNull());
    expect(core.groupSharedChange).not.toHaveBeenCalled();
    edit();
    type('Title', 'Two examples');
    fireEvent.click(within(form('Change the idea')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'edit', id: 'i1', patch: { title: 'Two examples' }, seen: { title: 'Fewer examples' } }));
  });

  it('an idea a later version added parts to is changed as the group keeps it, and named as it was seen (review R5-6k-01)', async () => {
    const later = { status: 'exploring' as const, fields: { problem: 'Examples are scarce.' }, workIds: ['w1'], priority: 'high' };
    const idea = { ...common, id: 'i1', kind: 'page', authorId: 'm1', workId: null, title: 'Fewer examples', text: '', handout: false, may: all, idea: later } as SharedItem;
    const core = fake([idea]);
    await show(core, { about: { project: project() } });
    fireEvent.click(within(screen.getByRole('article', { name: 'Idea: Fewer examples' })).getByRole('button', { name: 'Edit' }));
    type(/^Gap in existing work/, 'Nothing on pairs.');
    fireEvent.click(within(form('Change the idea')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(core.groupSharedChange).toHaveBeenCalledWith('ws_1', { do: 'edit', id: 'i1',
      patch: { idea: { status: 'exploring', fields: { problem: 'Examples are scarce.', gap: 'Nothing on pairs.' }, workIds: ['w1'] } }, seen: { idea: later } }));
  });

  it('a viewer reads the ideas and is offered no form; about one paper, no idea is offered', async () => {
    const idea: SharedItem = { ...common, id: 'i1', kind: 'page', authorId: 'm1', workId: null, title: 'Fewer examples', text: '', handout: false, may: none, idea: { status: 'proposed', fields: {}, workIds: [] } };
    await show(fake([idea]), { about: { project: project({ role: 'viewer' }) }, projects: [project({ role: 'viewer' })] });
    expect(screen.getByRole('article', { name: 'Idea: Fewer examples' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share an idea…' })).toBeNull();
    fireEvent.click(screen.getByText('Read the idea'));
    expect(screen.getByText('Nothing written yet but its title.')).toBeInTheDocument();
  });
});

describe('about one paper', () => {
  it('offers no idea: an idea belongs to its project', async () => {
    await show(fake([]));
    expect(screen.queryByRole('button', { name: 'Share an idea…' })).toBeNull();
    expect(button('Write a page…')).toBeInTheDocument();
  });
});
