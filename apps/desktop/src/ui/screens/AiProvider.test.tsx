import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiCheck, AiProviderSettings } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from '../dialogs/testHarness';
import { remoteFake } from '../groups/testCore';
import { AiMethod, AiProvider } from './AiProvider';

const settings = new SimulatedCore({ persist: false }).getSnapshot().settings;
function show(aiProvider: AiProviderSettings, check: AiCheck, aiEnabled = true) {
  const calls = { setAiProvider: vi.fn(async () => undefined), setAiKey: vi.fn(async () => undefined), checkAi: vi.fn(async () => check) };
  const core = remoteFake({ settings: { ...settings, aiEnabled, aiProvider } }, calls);
  renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
  return calls;
}
const none = { kind: 'none', label: '', endpoint: '' } as AiProviderSettings;
const local = { kind: 'local', label: 'Local', endpoint: 'http://localhost:11434/v1', model: 'small-model', room: 8000 } as AiProviderSettings;
const answers = (over: Partial<Extract<AiCheck, { ok: true }>> = {}) => ({ ok: true, models: ['small-model', 'other-model'], answers: true, place: 'local', json: true, pictures: true, ...over }) as AiCheck;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => localStorage.clear());

describe('the model provider in Settings (REQ-AI-01)', () => {
  it('says what each choice costs and where the text goes, before anything is set up', () => {
    show(none, answers());
    expect(screen.getByText(/Nothing is sent anywhere/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Where the model runs'), { target: { value: 'cloud' } });
    expect(screen.getByText(/charges the account of the key for each request/).textContent).toMatch(/subscription such as ChatGPT Plus or Claude Pro does not pay for use with a key; Anthropic does not allow other programs to use a Claude subscription, and using a ChatGPT plan is not offered yet\./);
    // The check itself sends requests that a cloud service may charge for (review M53-B-06).
    expect(screen.getByText(/The check sends up to three short requests of ResearchBase’s own, never a paper; the service may charge for them\./)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Where the model runs'), { target: { value: 'local' } });
    expect(screen.getByText(/Free to use, apart from your computer’s power/)).toBeTruthy();
  });

  it('looks for a model on this computer when asked, and takes the one chosen', async () => {
    const calls = { setAiProvider: vi.fn(async () => undefined), setAiKey: vi.fn(async () => undefined), checkAi: vi.fn(async () => answers()),
      findLocalModels: vi.fn(async () => [{ name: 'Ollama', endpoint: 'http://127.0.0.1:11434/v1', models: ['llama-small', 'qwen'] }, { name: 'LM Studio', endpoint: 'http://127.0.0.1:1234/v1', models: null, reason: 'no' }]) };
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiProvider: none } }, calls);
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    fireEvent.change(screen.getByLabelText('Where the model runs'), { target: { value: 'local' } });
    expect(calls.findLocalModels).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Look for a model on this computer' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Ollama answers and offers 2 models.'));
    fireEvent.click(screen.getByRole('group', { name: 'Models of Ollama' }).querySelectorAll('button')[1]!);
    expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('http://127.0.0.1:11434/v1');
    expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('qwen');
    expect((screen.getByLabelText('Models the server offers') as HTMLSelectElement).value).toBe('qwen');
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls.setAiProvider).toHaveBeenCalledWith({ kind: 'local', endpoint: 'http://127.0.0.1:11434/v1', model: 'qwen', room: 8000 }));
  });

  it('says so when neither program answers', async () => {
    const calls = { checkAi: vi.fn(async () => answers()), findLocalModels: vi.fn(async () => [{ name: 'Ollama', endpoint: 'x', models: null }, { name: 'LM Studio', endpoint: 'y', models: null }]) };
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiProvider: local } }, calls);
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    fireEvent.click(screen.getByRole('button', { name: 'Look for a model on this computer' }));
    // Beside the button, not under the form, with where to get each program (Run 4 W4).
    const said = await screen.findByTestId('look-said');
    expect(said).toHaveAttribute('role', 'status');
    expect(said.textContent).toMatch(/^Neither Ollama nor LM Studio answers on this computer\. Install and start one of them, then look again/);
    expect(within(said).getByRole('link', { name: 'Download Ollama' })).toHaveAttribute('href', 'https://ollama.com/download');
    expect(within(said).getByRole('link', { name: 'Download LM Studio' })).toHaveAttribute('href', 'https://lmstudio.ai/');
    const button = screen.getByRole('button', { name: 'Look for a model on this computer' });
    expect(button.compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(said.compareDocumentPosition(screen.getByLabelText('Address')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names services, fills their address, never offers ChatGPT sign-in, and shows which step of the check failed (Run 4 W4)', async () => {
    const calls = { checkAi: vi.fn(async () => ({ ok: false as const, reason: 'The server refused the key.', step: 'key' as const })), setAiProvider: vi.fn(async () => undefined) };
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiMode: 'cloud-confirm', aiProvider: local } }, calls);
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    const which = screen.getByLabelText('Which service');
    expect(within(which).getByRole('option', { name: /ChatGPT, signing in with my plan/ })).toBeDisabled();
    fireEvent.change(which, { target: { value: 'claude' } });
    expect(screen.getByLabelText('Where the model runs')).toHaveValue('cloud');
    expect(screen.getByLabelText('Address')).toHaveValue('https://api.anthropic.com/v1');
    expect(screen.getByRole('link', { name: 'Get a key at console.anthropic.com' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'a-model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));
    const steps = await screen.findByRole('list', { name: 'Steps of the check' });
    expect(within(steps).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['✓ The address is allowed', '✓ The server is reached', '✗ It takes the key: no']);
    expect(screen.getByText('The server refused the key.')).toBeInTheDocument();
  });

  it('a key this computer no longer has: the server is not said to be reached, since nothing was sent (review R4-3-11)', async () => {
    const calls = { checkAi: vi.fn(async () => ({ ok: false as const, reason: 'The key is no longer kept here.', step: 'key' as const, notTried: ['reach' as const] })), setAiProvider: vi.fn(async () => undefined) };
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiMode: 'cloud-confirm', aiProvider: local } }, calls);
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'a-model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));
    const steps = await screen.findByRole('list', { name: 'Steps of the check' });
    expect(within(steps).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['✓ The address is allowed', '– The server is reached: not tried, nothing was sent', '✗ It takes the key: no']);
    expect(within(steps).getAllByRole('listitem').map((l) => l.getAttribute('data-passed'))).toEqual(['true', 'false', 'false']);
  });

  it('Another server stays chosen after a model server of the institution, until a listed service is chosen (review R4-3-11)', () => {
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiMode: 'lab-only', aiProvider: local } }, {});
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    const which = screen.getByLabelText('Which service');
    fireEvent.change(which, { target: { value: 'lab' } });
    expect(which).toHaveValue('lab');
    expect(screen.getByLabelText('Where the model runs')).toHaveValue('lab');
    fireEvent.change(which, { target: { value: 'other' } });
    expect(which).toHaveValue('other');
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: 'https://models.example.edu/v1' } });
    expect(which).toHaveValue('other');
    fireEvent.change(which, { target: { value: 'ollama' } });
    expect(which).toHaveValue('ollama');
  });

  it('says when where content may go forbids the place chosen, and offers to change it (Run 4 W4)', async () => {
    const calls = { updateSettings: vi.fn(async () => undefined) };
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiMode: 'local-only', aiProvider: { kind: 'cloud', label: '', endpoint: 'https://api.openai.com/v1' } } }, calls);
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    expect(screen.getByRole('note')).toHaveTextContent('Where content may go is set to “This computer only”, so nothing would be sent to a cloud service.');
    fireEvent.click(screen.getByRole('button', { name: 'Let it go to a cloud, asking each time' }));
    expect(calls.updateSettings).toHaveBeenCalledWith({ aiMode: 'cloud-confirm' });
    fireEvent.change(screen.getByLabelText('Which service'), { target: { value: 'ollama' } });
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('saves address, model, size and key, checks them, and forgets the typed key', async () => {
    const calls = show(none, answers());
    fireEvent.change(screen.getByLabelText('Where the model runs'), { target: { value: 'lab' } });
    type('Address', 'https://models.example.org/v1');
    type('Model', 'small-model');
    type('How much text the model takes (tokens)', '32000');
    type('Key', 'synthetic-key');
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('The model answers. It recognises pictures, so you can also ask about a marked part of a page.'));
    expect(calls.setAiProvider).toHaveBeenCalledExactlyOnceWith({ kind: 'lab', endpoint: 'https://models.example.org/v1', model: 'small-model', room: 32000 });
    expect(calls.setAiKey).toHaveBeenCalledExactlyOnceWith('synthetic-key');
    // The key belongs to the server just saved, so it is kept after it.
    expect(calls.setAiProvider.mock.invocationCallOrder[0]!).toBeLessThan(calls.setAiKey.mock.invocationCallOrder[0]!);
    expect(screen.getByLabelText('Key')).toHaveProperty('value', '');
  });

  it('says that a chat subscription does not include this access (REQ-AI-10)', () => {
    show(local, answers());
    expect(screen.getByText(/A chat subscription usually does not include use through a key/)).toBeTruthy();
  });

  it('an empty key field leaves the kept key alone; removing it is a step of its own', async () => {
    const calls = show({ ...local, keyKept: true }, answers());
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));
    await waitFor(() => expect(calls.checkAi).toHaveBeenCalled());
    expect(calls.setAiKey).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove the key' })).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByRole('button', { name: 'Remove the key' }));
    await waitFor(() => expect(calls.setAiKey).toHaveBeenCalledExactlyOnceWith(null));
  });

  it('says what the check found: models to choose from, an unusable answer, a cloud behind a local program, a refusal', async () => {
    const cases: [AiCheck, RegExp][] = [
      [answers({ answers: null }), /offers 2 models\. Choose one/],
      [answers({ answers: false }), /did not keep to the form/],
      [answers({ pictures: false }), /did not recognise a picture, so only text/],
      [answers({ pictures: null }), /could not be found out/],
      [answers({ place: 'cloud' }), /runs in a cloud behind the program on this computer/],
      [{ ok: false, reason: 'The server does not answer.' } as AiCheck, /^The server does not answer\.$/],
    ];
    for (const [check, said] of cases) {
      const { unmount } = (() => {
        const calls = { setAiProvider: vi.fn(async () => undefined), checkAi: vi.fn(async () => check) };
        const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiProvider: local } }, calls);
        return renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
      })();
      fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(said));
      unmount();
    }
  });

  it('says that the rules for cloud services apply to a cloud entered as an institution’s server (review M54-03)', async () => {
    const calls = { setAiProvider: vi.fn(async () => undefined), checkAi: vi.fn(async () => answers({ place: 'cloud' })) };
    const core = remoteFake({ settings: { ...settings, aiEnabled: true, aiProvider: { ...local, kind: 'lab', endpoint: 'https://api.anthropic.com/v1' } } }, calls);
    renderLib(<AiProvider core={core} />, core as unknown as SimulatedCore);
    fireEvent.click(screen.getByRole('button', { name: 'Save and check' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/is a cloud service, so the rules for cloud services apply/));
  });

  it('choosing none sends nothing and checks nothing', async () => {
    const calls = show(local, answers());
    fireEvent.change(screen.getByLabelText('Where the model runs'), { target: { value: 'none' } });
    expect(screen.queryByLabelText('Address')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Nothing can be sent'));
    expect(calls.setAiProvider).toHaveBeenCalledExactlyOnceWith({ kind: 'none', endpoint: '', model: '', room: 8000 });
    expect(calls.checkAi).not.toHaveBeenCalled();
  });

  it('cannot be saved without an address or with an impossible size, nor while AI is off', () => {
    show(local, answers());
    const save = () => screen.getByRole('button', { name: 'Save and check' });
    expect(save()).toHaveProperty('disabled', false);
    type('Address', '  ');
    expect(save()).toHaveProperty('disabled', true);
    type('Address', 'http://localhost:1234/v1');
    expect(screen.getByText('Not saved yet.')).toBeTruthy();
    for (const bad of ['2499', '2000001', '3000.5', '']) {
      type('How much text the model takes (tokens)', bad);
      expect(save()).toHaveProperty('disabled', true);
    }
    type('How much text the model takes (tokens)', '2500');
    expect(save()).toHaveProperty('disabled', false);
  });

  it('is closed while AI is off', () => {
    show(local, answers(), false);
    expect(screen.getByRole('button', { name: 'Save and check' })).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Address')).toHaveProperty('disabled', true);
  });

  it('lets the reader choose for each place whether a request is shown before it is sent', () => {
    localStorage.setItem('researchbase.ai-unshown.local', 'yes');
    show(local, answers());
    const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    expect([box('to a model on this computer').checked, box('to my institution').checked, box('to a cloud service').checked]).toEqual([false, true, true]);
    fireEvent.click(box('to a model on this computer'));
    expect(localStorage.getItem('researchbase.ai-unshown.local')).toBeNull();
    expect(box('to a model on this computer').checked).toBe(true);
    fireEvent.click(box('to my institution'));
    expect(localStorage.getItem('researchbase.ai-unshown.lab')).toBe('yes');
    expect(localStorage.getItem('researchbase.ai-unshown.cloud')).toBeNull();
    // And whether notes about other papers go along on this computer (review M34-04).
    const notes = box('What I wrote about related papers goes along to a model on this computer');
    expect(notes.checked).toBe(true);
    fireEvent.click(notes);
    expect([notes.checked, localStorage.getItem('researchbase.ai-notes-here')]).toEqual([false, 'no']);
    fireEvent.click(notes);
    expect([notes.checked, localStorage.getItem('researchbase.ai-notes-here')]).toEqual([true, null]);
  });
});

describe('the instructions to the model in Settings (READ-PRIN-05)', () => {
  const where = 'data/ai/method.json';
  it('offers a copy to change, and names what of it cannot be used', async () => {
    const aiMethod = vi.fn(async () => ({ where, own: false, problems: [] as string[] }));
    const aiMethodCopy = vi.fn(async () => ({ where, own: true, problems: [] as string[] }));
    render(<AiMethod core={{ aiMethod, aiMethodCopy }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Write a copy to change' }));
    expect(await screen.findByText(/Your own file is in use/)).toBeTruthy();
    aiMethod.mockResolvedValue({ where, own: true, problems: ['ladder', 'tasks.ask'] });
    fireEvent.click(screen.getByRole('button', { name: 'Read it again' }));
    expect(await screen.findByText(/built-in ones stand in their place: ladder, tasks\.ask\./)).toBeTruthy();
    aiMethod.mockResolvedValue({ where, own: false, problems: ['It cannot be read or is not valid JSON.'] });
    fireEvent.click(screen.getByRole('button', { name: 'Read it again' }));
    expect(await screen.findByText(/Your file cannot be used/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Write a copy to change' })).toBeNull();
  });

  it('says when the copy cannot be written', async () => {
    render(<AiMethod core={{ aiMethod: async () => ({ where, own: false, problems: [] }), aiMethodCopy: async () => { throw new Error('The file could not be written.'); } }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Write a copy to change' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The file could not be written.');
  });
});
