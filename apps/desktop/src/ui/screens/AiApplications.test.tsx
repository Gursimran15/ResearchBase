import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { setupFor } from '@researchbase/domain/ai/clients';
import type { AiGrantView, ServingState } from '@researchbase/domain/client';
import { renderLib } from '../dialogs/testHarness';
import { AiApplications, type AiAppsCore } from './AiApplications';
import { SimulatedCore } from '../../demo/simulatedCore';

// ADR 0051 and ADR 0057: Settings › AI applications with a stand-in for the desktop's core. Nothing is served.
const state = (o: Partial<ServingState> = {}): ServingState => ({ available: true, refused: null, on: false, listening: false, connections: 0, refusedConnections: 0, papers: 12, servable: 0, modeRefuses: null, grants: 0, projects: 0, lastRequest: null, grantsFile: null, grantsProblem: null, ...o });
const grant: AiGrantView = { id: 'g1', target: 'project', targetId: 'p1', parts: ['details', 'abstract', 'text'], until: 'revoked', madeAt: '2026-12-27T00:00:00.000Z', name: 'Mosses' };
function fake(s: ServingState, grants: AiGrantView[] = []) {
  let now = s;
  let kept = grants;
  const core = {
    servingState: vi.fn(async () => now),
    setServing: vi.fn(async (on: boolean) => (now = { ...now, on, listening: on })),
    serveAgain: vi.fn(async () => now),
    servedLog: vi.fn(async () => []),
    extensionBytes: vi.fn(async () => new Uint8Array([1])),
    updateSettings: vi.fn(async () => undefined),
    aiGrants: vi.fn(async () => kept),
    revokeAiGrant: vi.fn(async (id: string | null) => { kept = id === null ? [] : kept.filter((g) => g.id !== id); now = { ...now, grants: kept.length }; }),
    whyServedFor: vi.fn(async () => ({ served: false, parts: [], lines: [{ source: 'this paper', says: 'its status is not known', effect: 'refuses' as const }], refusal: 'Nobody has confirmed that this paper is public, and it was not shared by itself with that confirmed.', action: 'Share this paper with AI applications by itself, confirming it; its status stays as it is.', grants: [] })),
    readableByAi: vi.fn(async () => [{ id: 'w1', title: 'Moss on Walls', parts: ['details' as const] }]),
    testServingNow: vi.fn(async () => ({ ok: true, steps: [{ step: 'connection file' as const, ok: true, said: 'Found.' }, { step: 'handshake' as const, ok: true, said: 'Proved.' }, { step: 'list_projects' as const, ok: true, said: 'Answered: 1 project may be named.' }] })),
    aiClientSetup: vi.fn(async () => setupFor('C:\\Data\\ai-applications\\researchbase-mcp.cjs', 'C:\\Data')),
  } satisfies AiAppsCore;
  return core;
}
const SWITCH = 'Share with AI applications on this computer';

describe('Settings › AI applications (ADR 0057)', () => {
  it('turns sharing on and off, and says what is readable and what is shared', async () => {
    const core = fake(state({ servable: 3, grants: 1, projects: 1 }), [grant]);
    renderLib(<AiApplications core={core} />);
    const box = await screen.findByRole('checkbox', { name: SWITCH });
    await waitFor(() => expect(box).not.toBeDisabled());
    expect(screen.getByText(/3 of your 12 papers; 1 project may be named/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'What is shared' })).toHaveTextContent(/Project: Mosses/);
    fireEvent.click(box);
    await waitFor(() => expect(core.setServing).toHaveBeenCalledWith(true));
    expect(await screen.findByText('Sharing is on.')).toBeInTheDocument();
  });

  it('revokes one grant and all of them', async () => {
    const core = fake(state({ grants: 2 }), [grant, { ...grant, id: 'g2', target: 'paper', targetId: 'w1', name: 'Moss on Walls', parts: ['details'] }]);
    renderLib(<AiApplications core={core} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Mosses' }));
    await waitFor(() => expect(core.revokeAiGrant).toHaveBeenCalledWith('g1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke all' }));
    await waitFor(() => expect(core.revokeAiGrant).toHaveBeenLastCalledWith(null));
    expect(await screen.findByText(/Nothing is shared\. Kept on this computer only, never in a backup/)).toBeInTheDocument();
  });

  it('tests the connection step by step, and says what the test does not prove', async () => {
    const core = fake(state({ on: true, listening: true }));
    renderLib(<AiApplications core={core} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    const r = await screen.findByRole('status', { name: 'Test connection' });
    expect(r).toHaveTextContent('The connection works.');
    expect(r).toHaveTextContent(/handshake: Proved/);
    expect(r).toHaveTextContent(/Whether an application is set up/);
  });

  it('gives the settings for ChatGPT desktop and Codex, saying first that they were not tried and may not apply (review R5-3-06)', async () => {
    const core = fake(state());
    renderLib(<AiApplications core={core} />);
    // Before anything is prepared: not confirmed, and only where a local server is offered.
    expect(await screen.findByText(/Not tried with a real ChatGPT desktop or Codex/)).toBeInTheDocument();
    expect(screen.getByText(/Where its settings have no local server, this does not work with it\./)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare the script' }));
    const table = await screen.findByRole('table', { name: 'Settings for ChatGPT desktop' });
    expect(within(table).getByText('STDIO')).toBeInTheDocument();
    expect(within(table).getByText('C:\\Data\\ai-applications\\researchbase-mcp.cjs')).toBeInTheDocument();
    expect(within(table).getByText('RESEARCHBASE_FOLDER=C:\\Data')).toBeInTheDocument();
    expect(screen.getByLabelText('Codex settings')).toHaveTextContent('[mcp_servers.researchbase]');
    expect(screen.getByText(/where its settings offer a local \(STDIO\) MCP server, with:/)).toBeInTheDocument();
    expect(screen.getByText(/full path instead/)).toBeInTheDocument();
    expect(screen.queryByText(/it contains a space/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save the extension…' })).toBeInTheDocument();
  });

  it('warns where the script’s path contains a space', async () => {
    const core = fake(state());
    core.aiClientSetup.mockResolvedValueOnce(setupFor('C:\\Users\\A Person\\Data\\ai-applications\\researchbase-mcp.cjs', 'C:\\Users\\A Person\\Data'));
    renderLib(<AiApplications core={core} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Prepare the script' }));
    expect(await screen.findByText(/it contains a space, so where the form splits arguments at spaces, put it in double quotes/)).toBeInTheDocument();
  });

  // Each reason of the wizard, in order, can be the first that fails (review R5-3-03): the state that fails it, the
  // test passed or not, and the words of its fix.
  const reasons: [string, Partial<ServingState>, boolean, RegExp][] = [
    ['not offered', { available: false, refused: 'Not offered here.' }, false, /Not offered here\./],
    ['sharing off', {}, false, /Sharing is off\. Turn on/],
    ['not listening', { on: true }, false, /ResearchBase is not listening\. Turn sharing off and on again/],
    ['AI off', { on: true, listening: true, modeRefuses: 'AI is turned off in ResearchBase. Turn on AI features in Settings › AI and privacy.' }, false, /AI is turned off in ResearchBase\. Turn on AI features/],
    ['not tested', { on: true, listening: true }, false, /The connection was not tested yet\. Use “Test connection”\./],
    ['tested, no application', { on: true, listening: true }, true, /No application has connected since ResearchBase started\. Set up the application below/],
    ['nothing shared', { on: true, listening: true, lastRequest: { tool: 'search_papers', at: '2026-12-27T08:00:00.000Z', ok: true } }, true, /Nothing is shared yet\. Right-click a paper/],
  ];
  for (const [name, s, tested, said] of reasons) {
    it(`the wizard: ${name} is the first reason when it fails`, async () => {
      const core = fake(state(s));
      renderLib(<AiApplications core={core} />);
      if (tested) fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
      if (tested) await screen.findByRole('status', { name: 'Test connection' });
      if (s.available === false) { expect(await screen.findByText(said)).toBeInTheDocument(); return; }
      fireEvent.click(await screen.findByRole('button', { name: /Why can’t Claude or ChatGPT see my papers/ }));
      const current = screen.getByLabelText('Why can’t Claude or ChatGPT see my papers?').querySelector('[aria-current="step"]')!;
      expect(current).toHaveTextContent(said);
    });
  }

  it('a passed test is forgotten after “Serve again”: the wizard asks for a new one (review R5-3b-06)', async () => {
    const core = fake(state({ on: true, listening: true }));
    renderLib(<AiApplications core={core} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    await screen.findByRole('status', { name: 'Test connection' });
    fireEvent.click(screen.getByRole('button', { name: 'Serve again with a new token' }));
    await waitFor(() => expect(core.serveAgain).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Test connection' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /Why can’t Claude or ChatGPT see my papers/ }));
    expect(screen.getByLabelText('Why can’t Claude or ChatGPT see my papers?').querySelector('[aria-current="step"]')).toHaveTextContent(/The connection was not tested yet/);
  });

  it('“Why can’t Claude or ChatGPT see my papers?” points at the first reason, then explains one paper', async () => {
    const lib = new SimulatedCore({ persist: false });
    const title = lib.getSnapshot().works[0]!.work.title;
    const core = fake(state());
    renderLib(<AiApplications core={core} />, lib);
    fireEvent.click(await screen.findByRole('button', { name: /Why can’t Claude or ChatGPT see my papers/ }));
    const wizard = screen.getByLabelText('Why can’t Claude or ChatGPT see my papers?');
    const current = wizard.querySelector('[aria-current="step"]')!;
    expect(current).toHaveTextContent(/Sharing is off\. Turn on “Share with AI applications on this computer” above\./);
    fireEvent.change(within(wizard).getByLabelText('Find a paper by its title'), { target: { value: title.slice(0, 6) } });
    fireEvent.click(within(wizard).getAllByRole('button', { name: title })[0]!);
    const why = await within(wizard).findByRole('status', { name: 'Why this paper' });
    expect(why).toHaveTextContent(/Not readable\..*Nobody has confirmed/);
    expect(why).toHaveTextContent(/this paper: its status is not known — refuses/);
  });

  it('where sharing is not offered it says why and cannot be turned on', async () => {
    const core = fake(state({ available: false, refused: 'This folder is synchronised with a cloud; serving is not offered from it.' }));
    renderLib(<AiApplications core={core} />);
    expect(await screen.findByText(/synchronised with a cloud/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: SWITCH })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
  });
});
