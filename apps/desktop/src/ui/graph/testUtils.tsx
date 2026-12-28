import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { NavProvider, useNav, type Tab } from '../nav';

/** Records the navigation state so tests can assert where a click led. */
export const navProbe: { tabs: Tab[]; active: Tab | null } = { tabs: [], active: null };

function Probe() {
  const nav = useNav();
  navProbe.tabs = nav.tabs;
  navProbe.active = nav.active;
  return null;
}

/** Render with a real, non-persistent simulated core and in-memory tabs. */
export function renderWithCore(ui: ReactElement, core = new SimulatedCore({ persist: false })) {
  navProbe.tabs = [];
  navProbe.active = null;
  const r = render(
    <CoreProvider core={core} demo>
      <NavProvider persist={false}>
        {ui}
        <Probe />
      </NavProvider>
    </CoreProvider>,
  );
  return { ...r, core };
}
