import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiPreview, AiRequest, AiResult } from '@researchbase/domain/client';
import type { RemoteCore } from '../../remote/remoteCore';
import { notesGoAlong, setNotesGoAlong, setUnshown, unshownPlaces } from './aiPrefs';
import { useAiSender } from './SendDialog';

type Ready = Extract<AiPreview, { ok: true }>;
const ready = (over: Partial<Ready> = {}): Ready => ({
  ok: true, id: 'prepared-1', place: 'cloud', host: 'api.example.com', model: 'model-a', mode: 'cloud-confirm', confirm: true,
  scope: 'selection', scopes: [{ id: 'selection', label: 'These sections' }, { id: 'paper', label: 'The whole paper' }] as Ready['scopes'],
  messages: [{ role: 'system', content: 'Answer from the text only.' }, { role: 'user', content: 'What is claimed in section 2?' }],
  tokens: 1200, left: [], cut: [], ...over,
});
const request: AiRequest = { kind: 'ask', pieceIds: ['piece-0001'], question: 'What is claimed?' };

/** A reader's panel that asks once per click and shows what came back. */
function Panel({ core, workId = 'work-0001' }: { core: RemoteCore; workId?: string }) {
  const s = useAiSender(core, workId, 'version-0001');
  return (
    <>
      <button type="button" onClick={() => void s.send(request).then((r) => answers.push(r))}>Ask</button>
      {s.shown}
    </>
  );
}
let answers: AiResult[] = [];
function core(prepared: AiPreview[], sent: () => Promise<AiResult> = async () => ({ ok: true, fragmentIds: ['fragment-1'] })) {
  const c = { prepareAi: vi.fn(async () => prepared.shift()!), sendAi: vi.fn((_id: string, _confirmed: boolean) => sent()), cancelAi: vi.fn() };
  return { c, remote: c as unknown as RemoteCore };
}
const ask = async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask' })); await act(async () => undefined); };

beforeEach(() => { localStorage.clear(); answers = []; });

describe('before something is sent to a model (REQ-AI-02)', () => {
  it('shows where it goes and the exact text, and sends nothing before the reader says so', async () => {
    const { c, remote } = core([ready()]);
    render(<Panel core={remote} />);
    await ask();
    const dialog = await screen.findByRole('dialog', { name: 'Before it is sent' });
    expect(dialog.textContent).toContain('It leaves this computer');
    // A request that may cost money says so, with its size, before it is sent (Run 3 goal: never a silent charge).
    expect(dialog.textContent).toMatch(/If it charges for use, this request costs money: about [\d,]+ tokens, billed to the account of the key, and its answer is billed too and can be longer\./);
    expect(dialog.textContent).toContain('model-a at api.example.com');
    expect(screen.getByRole('region', { name: 'The text that is sent' }).textContent).toContain('Answer from the text only.');
    expect(screen.getByRole('region', { name: 'The text that is sent' }).textContent).toContain('What is claimed in section 2?');
    expect(c.sendAi).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(answers).toEqual([{ ok: true, fragmentIds: ['fragment-1'] }]));
    expect(c.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-1', true);
  });

  it('a request the reader does not want is dropped, with nothing to report', async () => {
    const { c, remote } = core([ready(), ready({ id: 'prepared-2' })]);
    render(<Panel core={remote} />);
    await ask();
    fireEvent.click(await screen.findByRole('button', { name: 'Do not send' }));
    await waitFor(() => expect(answers).toEqual([{ ok: false, reason: '' }]));
    expect(c.cancelAi).toHaveBeenCalledWith('prepared-1');
    await ask();
    await screen.findByRole('dialog');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(c.cancelAi).toHaveBeenCalledWith('prepared-2');
    expect(c.sendAi).not.toHaveBeenCalled();
  });

  it('another part of the paper is prepared anew, and that text is what is shown and sent', async () => {
    const whole = ready({ id: 'prepared-2', scope: 'paper' as Ready['scope'], messages: [{ role: 'user', content: 'All of the paper.' }], left: ['References'], cut: ['Appendix A'] });
    const { c, remote } = core([ready(), whole]);
    render(<Panel core={remote} />);
    await ask();
    fireEvent.click(await screen.findByRole('radio', { name: 'The whole paper' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'The text that is sent' }).textContent).toContain('All of the paper.'));
    expect(c.prepareAi).toHaveBeenLastCalledWith('work-0001', 'version-0001', request, 'paper');
    expect(c.cancelAi).toHaveBeenCalledWith('prepared-1');
    expect(screen.getByRole('dialog').textContent).toContain('Only the beginning goes: Appendix A.');
    expect(screen.getByRole('dialog').textContent).toContain('Left out: References.');
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(c.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-2', true));
  });

  it('what the reader wrote about other papers goes only as they say, also with another part (READ-PRIN-02)', async () => {
    const notes = (sent: number) => ({ papers: 2, sent, kept: 1 });
    const { c, remote } = core([ready({ notes: notes(0) }), ready({ id: 'prepared-2', notes: notes(1) }), ready({ id: 'prepared-3', scope: 'paper' as Ready['scope'], notes: notes(0) }), ready({ id: 'prepared-4', notes: notes(0) })]);
    render(<Panel core={remote} />);
    await ask();
    const box = () => screen.getByRole('checkbox', { name: 'Also what you wrote about 2 related papers' });
    const dialog = await screen.findByRole('dialog');
    expect([box()].map((b) => (b as HTMLInputElement).checked)).toEqual([false]);
    expect(dialog.textContent).toContain('Your notes about 1 related paper stay here');
    expect(dialog.textContent).not.toContain('room for your notes');
    fireEvent.click(box());
    await waitFor(() => expect(dialog.textContent).toContain('There is room for your notes about 1 of them.'));
    expect(c.prepareAi).toHaveBeenLastCalledWith('work-0001', 'version-0001', request, 'selection', true);
    expect(box()).toHaveProperty('checked', true);
    // The wish stays when there is no room with another part of the paper.
    fireEvent.click(screen.getByRole('radio', { name: 'The whole paper' }));
    await waitFor(() => expect(dialog.textContent).toContain('There is no room for your notes about any of them.'));
    expect(c.prepareAi).toHaveBeenLastCalledWith('work-0001', 'version-0001', request, 'paper', true);
    expect(box()).toHaveProperty('checked', true);
    fireEvent.click(box());
    await waitFor(() => expect(box()).toHaveProperty('checked', false));
    expect(c.prepareAi).toHaveBeenLastCalledWith('work-0001', 'version-0001', request, 'paper', false);
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(c.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-4', true));
  });

  it('a standing choice says whether the notes go along where no dialog asks, as it was when it was made (review M34-04)', async () => {
    const here = (id: string, sent: number) => ready({ id, place: 'local', confirm: false, notes: { papers: 2, sent, kept: 0 } });
    const { c, remote } = core([here('prepared-1', 2), here('prepared-2', 0), here('prepared-3', 0), here('prepared-4', 2)]);
    render(<Panel core={remote} />);
    await ask();
    await screen.findByRole('dialog');
    expect(screen.getByRole('checkbox', { name: 'Send without showing it, while it stays on this computer, with what I wrote about related papers' })).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: /Also what you wrote/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Send without showing it, while it stays on this computer, without what I wrote about related papers' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send to model-a' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect([unshownPlaces(), notesGoAlong()]).toEqual([['local'], false]);
    await ask();
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(c.prepareAi).toHaveBeenLastCalledWith('work-0001', 'version-0001', request, undefined, false);
    setNotesGoAlong(true);
    await ask();
    await waitFor(() => expect(answers).toHaveLength(3));
    expect(c.prepareAi.mock.lastCall).toHaveLength(3);
  });

  it('what of a conversation does not go is counted, for want of room and because of a rule (review M35-06)', async () => {
    const { remote } = core([ready({ talk: { left: 2, kept: 1 } }), ready({ id: 'prepared-2', talk: { left: 0, kept: 3 } }), ready({ id: 'prepared-3' })]);
    render(<Panel core={remote} />);
    const next = async () => { await ask(); const text = (await screen.findByRole('dialog')).textContent!; fireEvent.click(screen.getByRole('button', { name: 'Do not send' })); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); return text; };
    const first = await next();
    expect(first).toContain('There is no room for 2 earlier questions of this conversation.');
    expect(first).toContain('1 earlier question of this conversation stays here');
    const second = await next();
    expect(second).not.toContain('There is no room');
    expect(second).toContain('3 earlier questions of this conversation stay here');
    expect(await next()).not.toContain('of this conversation');
  });

  it('a request with a picture goes without the dialog where the reader chose that, and is the one that was prepared (review M35-08)', async () => {
    setUnshown('local', true);
    const { c, remote } = core([ready({ place: 'local', confirm: false, picture: { data: 'AAAA', width: 10, height: 10 } })]);
    render(<Panel core={remote} />);
    await ask();
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(c.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-1', false);
  });

  it('to another place the standing choice neither names the notes nor decides about them', async () => {
    const { remote } = core([ready({ confirm: false, notes: { papers: 2, sent: 0, kept: 0 } })]);
    render(<Panel core={remote} />);
    await ask();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Send without showing it, while it may go to a cloud service' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect([unshownPlaces(), notesGoAlong()]).toEqual([['cloud'], true]);
  });

  it('a part that cannot be prepared is explained, and the one shown before stays', async () => {
    const { c, remote } = core([ready(), { ok: false, reason: 'Not all of it was marked as read.' }]);
    render(<Panel core={remote} />);
    await ask();
    fireEvent.click(await screen.findByRole('radio', { name: 'The whole paper' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not all of it was marked as read.');
    expect(screen.getByRole('radio', { name: 'These sections' })).toHaveProperty('checked', true);
    expect(c.cancelAi).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(c.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-1', true));
  });

  it('is shown on this computer too, until the reader chooses otherwise for that place alone', async () => {
    const here = (id: string) => ready({ id, place: 'local', host: 'localhost:11434', mode: 'local-only', confirm: false });
    const { c, remote } = core([here('prepared-1'), here('prepared-2'), ready({ id: 'prepared-3', confirm: false, mode: 'cloud-allowed' })]);
    render(<Panel core={remote} />);
    await ask();
    expect((await screen.findByRole('dialog')).textContent).toContain('It stays on this computer');
    fireEvent.click(screen.getByRole('checkbox', { name: /Send without showing it/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(unshownPlaces()).toEqual(['local']);
    await ask();
    await waitFor(() => expect(answers).toHaveLength(2));
    // Nobody was asked this time, and the core is told so (review M32-05).
    expect(c.sendAi.mock.calls).toEqual([['prepared-1', true], ['prepared-2', false]]);
    // The choice for this computer says nothing about a cloud service.
    await ask();
    await screen.findByRole('dialog');
    expect(c.sendAi).toHaveBeenCalledTimes(2);
    setUnshown('local', false);
    expect(unshownPlaces()).toEqual([]);
  });

  it('where a rule asks for confirmation the question is asked whatever was chosen before', async () => {
    localStorage.setItem('researchbase.ai-unshown.cloud', 'yes');
    const { c, remote } = core([ready()]);
    render(<Panel core={remote} />);
    await ask();
    await screen.findByRole('dialog');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(c.sendAi).not.toHaveBeenCalled();
  });

  it('shows the picture that goes with a question about a part of a page', async () => {
    const { remote } = core([ready({ picture: { data: 'iVBORw0KGgo=', width: 800, height: 600 } })]);
    render(<Panel core={remote} />);
    await ask();
    expect((await screen.findByRole('img', { name: /as it is sent/ })).getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(screen.getByText(/800 × 600 points/)).toBeTruthy();
  });

  it('what can be asked only with the notes is shown with them, with the reason, whatever was chosen before (review M36-03)', async () => {
    const only: AiPreview = { ok: false, reason: 'There is nothing without them.', notes: 1 };
    const here = (id: string) => ready({ id, place: 'local', confirm: false, notes: { papers: 1, sent: 1, kept: 0 } });
    const { c, remote } = core([only, here('prepared-1'), only, here('prepared-2'), only, { ok: false, reason: 'Nor with them.' }]);
    setUnshown('local');
    setNotesGoAlong(false);
    render(<Panel core={remote} />);
    await ask();
    const dialog = await screen.findByRole('dialog');
    expect(c.prepareAi.mock.calls).toEqual([['work-0001', 'version-0001', request, undefined, false], ['work-0001', 'version-0001', request, undefined, true]]);
    expect(dialog.textContent).toContain('There is nothing without them. So it can be asked only with what you wrote about other papers.');
    expect(screen.getByRole('checkbox', { name: 'Also what you wrote about 1 related paper' })).toHaveProperty('checked', true);
    // It is always shown: nothing to choose about that (review M37-13).
    expect(screen.queryByRole('checkbox', { name: /^Send without showing it/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Do not send' }));
    await waitFor(() => expect(answers).toEqual([{ ok: false, reason: '' }]));
    expect(c.sendAi).not.toHaveBeenCalled();
    await ask();
    fireEvent.click(await screen.findByRole('button', { name: 'Send to model-a' }));
    await waitFor(() => expect(c.sendAi).toHaveBeenCalledExactlyOnceWith('prepared-2', true));
    await ask();
    expect(answers.at(-1)).toEqual({ ok: false, reason: 'Nor with them.' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a refusal at preparing is told without a question', async () => {
    const { c, remote } = core([{ ok: false, reason: 'AI is turned off in Settings.' }]);
    render(<Panel core={remote} />);
    await ask();
    expect(answers).toEqual([{ ok: false, reason: 'AI is turned off in Settings.' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(c.sendAi).not.toHaveBeenCalled();
  });

  it('a running request can be stopped, and ends when the paper is left', async () => {
    localStorage.setItem('researchbase.ai-unshown.local', 'yes');
    const here = (id: string) => ready({ id, place: 'local', confirm: false });
    const ends: ((r: AiResult) => void)[] = [];
    const { c, remote } = core([here('prepared-1'), here('prepared-2')], () => new Promise((done) => ends.push(done)));
    const { rerender } = render(<Panel core={remote} />);
    await ask();
    expect((await screen.findByRole('status')).textContent).toContain('model-a is answering');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(c.cancelAi).toHaveBeenCalledExactlyOnceWith('prepared-1');
    await act(async () => ends[0]!({ ok: false, reason: 'Stopped.' }));
    expect(screen.queryByRole('status')).toBeNull();
    await ask();
    await screen.findByRole('status');
    rerender(<Panel core={remote} workId="work-0002" />);
    expect(c.cancelAi).toHaveBeenLastCalledWith('prepared-2');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a question still open when the paper is left is answered with no', async () => {
    const { c, remote } = core([ready()]);
    const { rerender } = render(<Panel core={remote} />);
    await ask();
    await screen.findByRole('dialog');
    rerender(<Panel core={remote} workId="work-0002" />);
    await waitFor(() => expect(answers).toEqual([{ ok: false, reason: '' }]));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(c.sendAi).not.toHaveBeenCalled();
    expect(c.cancelAi).toHaveBeenCalledWith('prepared-1');
  });

  it('a failure of the core is a reason, not an exception', async () => {
    localStorage.setItem('researchbase.ai-unshown.local', 'yes');
    const { remote } = core([ready({ place: 'local', confirm: false })], async () => { throw new Error('The model server does not answer.'); });
    render(<Panel core={remote} />);
    await ask();
    await waitFor(() => expect(answers).toEqual([{ ok: false, reason: 'The model server does not answer.' }]));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
