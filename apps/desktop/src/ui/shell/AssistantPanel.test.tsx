import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiPreview } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { remoteFake } from '../groups/testCore';
import { NavProvider, useNav } from '../nav';
import { AssistantPanel, forgetTurns, whereText } from './AssistantPanel';

beforeEach(() => forgetTurns());
import { setOpenVersion } from '../reader/openVersion';

// Run 4 W4.4 (ADR 0051 §7, REQ-AI-13): the assistant beside every area. A stand-in core; no model is used.
const preview = (id: string, model = 'small-model'): AiPreview => ({ ok: true, id, place: 'local', host: 'localhost:11434', model, mode: 'local-only', confirm: false, scope: 'selection', scopes: [{ id: 'selection', label: 'your question only, nothing of any paper' }], messages: [{ role: 'user', content: 'q' }], tokens: 3, left: [], cut: [] });

function Open({ workId }: { workId: string }) {
  const nav = useNav();
  return <button type="button" onClick={() => nav.openPaper(workId)}>open the paper</button>;
}
function setUp(o: { provider?: boolean; on?: boolean; place?: 'local' | 'lab' | 'cloud'; versions?: number } = {}) {
  const base = new SimulatedCore({ persist: false }).getSnapshot();
  // A paper of one's own whose text has been read: the demonstration's papers have none, so one is given here.
  const own = base.works.find((w) => !w.group && w.versions.length > 0)!;
  const ready = (v: typeof own.versions[number], id: string, addedAt: string) => ({ ...v, fileAvailable: true, version: { ...v.version, id, kind: 'pdf' as const, addedAt, text: { state: 'ready' as const, pages: 2, truncatedAfter: null } } });
  // One version by default; with two, the older first in record order, as the core lists them.
  const work = { ...own, versions: (o.versions ?? 1) === 1 ? [ready(own.versions[0]!, 'v-new', '2026-12-01T00:00:00Z')] : [ready(own.versions[0]!, 'v-old', '2026-01-01T00:00:00Z'), ready(own.versions[0]!, 'v-new', '2026-12-01T00:00:00Z')] };
  const calls = {
    prepareAiQuestion: vi.fn(async () => preview('q1')),
    prepareAi: vi.fn(async () => preview('p1')),
    sendAi: vi.fn(async (id: string) => (id === 'q1' ? { ok: true, fragmentIds: [], said: 'Caches hide the latency of memory.' } : { ok: true, fragmentIds: [] })),
    cancelAi: vi.fn(),
    checkAi: vi.fn(async () => ({ ok: true })),
    listAiModels: vi.fn(async () => []),
    aiPlace: vi.fn(async () => (o.provider === false ? null : { place: o.place ?? 'local', host: o.place === 'cloud' ? 'ollama.com' : 'localhost:11434', model: 'small-model' })),
  };
  const core = remoteFake({ works: base.works.map((w) => (w.work.id === work.work.id ? work : w)), settings: { ...base.settings, aiEnabled: o.on ?? true, aiMode: 'local-only', aiProvider: o.provider === false ? { ...base.settings.aiProvider, kind: 'none', endpoint: '', model: '' } : { ...base.settings.aiProvider, kind: 'local', endpoint: 'http://localhost:11434/v1', model: 'small-model' } } }, calls);
  const onClose = vi.fn();
  const outside = document.createElement('button');
  document.body.appendChild(outside);
  outside.focus();
  const r = render(<CoreProvider core={core} demo={false}><NavProvider persist={false}><Open workId={work.work.id} /><AssistantPanel onClose={onClose} /></NavProvider></CoreProvider>);
  return { calls, onClose, work, outside, ...r };
}
const ask = async (q: string) => {
  fireEvent.change(screen.getByLabelText(/Your question/), { target: { value: q } });
  fireEvent.keyDown(screen.getByLabelText(/Your question/), { key: 'Enter', ctrlKey: true });
  // The request is shown before it goes, as in the reader.
  fireEvent.click(await screen.findByRole('button', { name: /^Send to small-model/ }));
};

describe('the assistant (ADR 0051 §7)', () => {
  it('takes the focus, says where a question goes, and answers a question with no paper through the core’s own preparation', async () => {
    const { calls } = setUp();
    expect(screen.getByLabelText('Your question (no paper goes with it)')).toHaveFocus();
    expect(await screen.findByText(/^It goes to this computer, small-model, under your rules\. Before it is sent you see exactly what goes/)).toBeInTheDocument();
    await ask('What does a cache do?');
    await waitFor(() => expect(calls.sendAi).toHaveBeenCalledWith('q1', true));
    expect(calls.prepareAiQuestion).toHaveBeenCalledWith('What does a cache do?');
    expect(calls.prepareAi).not.toHaveBeenCalled();
    expect(await screen.findByText('Caches hide the latency of memory.')).toBeInTheDocument();
  });

  it('R4-M7b-02: an answer is still there when the panel is closed and opened again', async () => {
    const { unmount } = setUp();
    await ask('What does a cache do?');
    await screen.findByText('Caches hide the latency of memory.');
    unmount();
    setUp();
    expect(screen.getByText('Caches hide the latency of memory.')).toBeInTheDocument();
    expect(screen.getByText('What does a cache do?')).toBeInTheDocument();
  });

  it('with a paper open, asks about it through the reader’s path; the paper can be taken out of the question', async () => {
    const { calls, work } = setUp();
    fireEvent.click(screen.getByRole('button', { name: 'open the paper' }));
    expect(await screen.findByText(`About: ${work.work.title}`)).toBeInTheDocument();
    expect(await screen.findByText(/under your rules and the paper’s/)).toBeInTheDocument();
    await ask('What does it assume?');
    await waitFor(() => expect(calls.prepareAi).toHaveBeenCalled());
    const [workId, versionId, request] = calls.prepareAi.mock.calls[0] as unknown as [string, string, unknown];
    expect([workId, typeof versionId, request]).toEqual([work.work.id, 'string', { kind: 'ask', pieceIds: [], question: 'What does it assume?' }]);
    expect(calls.prepareAiQuestion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `Ask without “${work.work.title}”` }));
    expect(screen.getByLabelText('Your question (no paper goes with it)')).toBeInTheDocument();
  });

  it('without a model, or with AI off, says what to set up and names the way for a Claude plan', () => {
    setUp({ provider: false });
    expect(screen.getByText(/No model is set up/)).toBeInTheDocument();
    expect(screen.getByText(/With a Claude plan, use Claude Desktop instead/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Your question/)).toBeNull();
  });

  it('Escape closes it, and the focus goes back where it was', async () => {
    const { onClose, outside, unmount } = setUp();
    fireEvent.keyDown(screen.getByLabelText(/Your question/), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    await act(async () => { unmount(); });
    expect(outside).toHaveFocus();
  });

  it('a refused request says why and keeps the question', async () => {
    const { calls } = setUp();
    calls.prepareAiQuestion.mockResolvedValueOnce({ ok: false, reason: 'A model on this computer is not allowed by your own setting. Nothing was sent.' } as AiPreview);
    fireEvent.change(screen.getByLabelText(/Your question/), { target: { value: 'Why?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not allowed by your own setting/);
    expect(screen.getByLabelText(/Your question/)).toHaveValue('Why?');
    expect(calls.sendAi).not.toHaveBeenCalled();
  });
});

describe('review R4-M7', () => {
  it('02: says where the core sends, which can be a cloud for a model declared on this computer', async () => {
    setUp({ place: 'cloud' });
    expect(await screen.findByText(/^It goes to a cloud service at ollama\.com, small-model, under your rules\. It leaves this computer, and if the service charges for use, it costs money\./)).toBeInTheDocument();
    expect(whereText(null, false)).toMatch(/cannot be told.*Nothing is sent/);
    expect(whereText({ place: 'lab', host: 'models.example.org', model: 'm' }, true)).toBe('It goes to your institution’s server models.example.org, m, under your rules and the paper’s. Before it is sent you see exactly what goes, unless you chose not to for that place.');
  });

  it('04: asks about the version on screen, else the newest, as the reader opens it', async () => {
    const { calls, work } = setUp({ versions: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'open the paper' }));
    await screen.findByText(`About: ${work.work.title}`);
    await ask('Which version?');
    await waitFor(() => expect(calls.prepareAi).toHaveBeenCalledTimes(1));
    expect((calls.prepareAi.mock.calls[0] as unknown as unknown[])[1]).toBe('v-new');
    act(() => setOpenVersion(work.work.id, 'v-old'));
    await ask('And this one?');
    await waitFor(() => expect(calls.prepareAi).toHaveBeenCalledTimes(2));
    expect((calls.prepareAi.mock.calls[1] as unknown as unknown[])[1]).toBe('v-old');
    act(() => setOpenVersion(work.work.id, null));
  });

  it('05, R4-M7b-02: the focus moves into it without a model; Escape closes it with the focus in it or on nothing, not from a view’s own control or under a dialog', async () => {
    const { onClose } = setUp({ provider: false });
    const inside = screen.getByRole('button', { name: 'Open AI and privacy' });
    expect(inside).toHaveFocus();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    fireEvent.keyDown(inside, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    dialog.remove();
    // A view's own field, such as the reader's find box: its Escape is its own.
    const find = document.createElement('input');
    document.body.appendChild(find);
    find.focus();
    fireEvent.keyDown(find, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    find.remove();
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    inside.focus();
    fireEvent.keyDown(inside, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('14: a question not sent stays in the box', async () => {
    setUp();
    fireEvent.change(screen.getByLabelText(/Your question/), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: /^Ask/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Do not send' }));
    await waitFor(() => expect(screen.getByLabelText(/Your question/)).toHaveValue('Keep me'));
  });
});

describe('review R4-M7-13: the panel', () => {
  it('T39: the Connection tab shows the model form and checks nothing until asked', async () => {
    const { calls } = setUp();
    fireEvent.click(screen.getByRole('tab', { name: 'Connection' }));
    expect(await screen.findByRole('form', { name: 'Model provider' })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect((calls as unknown as { checkAi: ReturnType<typeof vi.fn> }).checkAi).not.toHaveBeenCalled();
    expect(calls.sendAi).not.toHaveBeenCalled();
  });

  it('T36: AI turned off while answers are shown: the form goes, and what to do is said', async () => {
    const { rerender, calls } = setUp();
    await ask('What does a cache do?');
    await screen.findByText('Caches hide the latency of memory.');
    const base = new SimulatedCore({ persist: false }).getSnapshot();
    const off = remoteFake({ settings: { ...base.settings, aiEnabled: false } }, calls);
    rerender(<CoreProvider core={off} demo={false}><NavProvider persist={false}><AssistantPanel onClose={() => undefined} /></NavProvider></CoreProvider>);
    expect(screen.getByText(/AI is turned off/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Your question/)).toBeNull();
  });
});
