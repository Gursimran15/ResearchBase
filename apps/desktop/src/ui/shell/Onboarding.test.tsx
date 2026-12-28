import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { NavProvider, useNav } from '../nav';
import { Onboarding } from './Onboarding';

/** The application's first start (not the demonstration): capabilities as the real core reports them. */
function setup(completeOnboarding: (c: string) => Promise<void>) {
  const sim = new SimulatedCore({ persist: false });
  const snap0 = sim.getSnapshot.bind(sim);
  let base: ReturnType<typeof snap0> | null = null;
  let view: ReturnType<typeof snap0> | null = null;
  sim.getSnapshot = () => {
    const s = snap0();
    if (s !== base || !view) { base = s; view = { ...s, capabilities: { zotero: true, groupWorkspaces: false, microsoft: false } as never }; }
    return view;
  };
  sim.completeOnboarding = vi.fn(completeOnboarding) as never;
  let active = '';
  function Probe() {
    const nav = useNav();
    active = JSON.stringify(nav.active);
    return null;
  }
  render(
    <CoreProvider core={sim} demo={false}>
      <NavProvider persist={false}>
        <Onboarding />
        <Probe />
      </NavProvider>
    </CoreProvider>,
  );
  return { sim, active: () => active };
}

describe('Onboarding in the application (REQ-UX-04, review M10-05)', () => {
  it('offers Connect Zotero when the core can reach Zotero, records the choice and opens the import', async () => {
    const { sim, active } = setup(async () => undefined);
    expect(screen.getByRole('button', { name: /Join a research group/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Connect Zotero/ }));
    await waitFor(() => expect(sim.completeOnboarding).toHaveBeenCalledWith('zotero'));
    await waitFor(() => expect(active()).toMatch(/"dialog":"zotero"/));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a refusal instead of leaving it unhandled, and stays open', async () => {
    setup(async () => { throw new Error('This installation cannot reach Zotero.'); });
    fireEvent.click(screen.getByRole('button', { name: /Connect Zotero/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This installation cannot reach Zotero.');
    expect(screen.getByRole('button', { name: /Continue locally/ })).toBeInTheDocument();
  });
});
