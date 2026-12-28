import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { SimulatedCore } from '../../demo/simulatedCore';
import { CoreProvider } from '../core';
import { NavProvider } from '../nav';

/** Render with a fresh, non-persisting simulated core (test-only helper). */
export function renderLib(ui: ReactElement, core = new SimulatedCore({ persist: false })) {
  const r = render(
    <CoreProvider core={core} demo>
      <NavProvider persist={false}>{ui}</NavProvider>
    </CoreProvider>,
  );
  return { ...r, core };
}
