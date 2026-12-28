import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { NavProvider } from '../nav';

/** Renders UI against a fresh, non-persistent simulated core. */
export function renderWithCore(ui: ReactNode, core = new SimulatedCore()) {
  const r = render(
    <CoreProvider core={core} demo>
      <NavProvider persist={false}>{ui}</NavProvider>
    </CoreProvider>,
  );
  return { ...r, core };
}
