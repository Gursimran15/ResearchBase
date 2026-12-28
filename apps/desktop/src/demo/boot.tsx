import type { Root } from 'react-dom/client';
import { App } from '../ui/App';
import { CoreProvider } from '../ui/core';
import { SimulatedCore } from './simulatedCore';

export function boot(root: Root): void {
  const core = new SimulatedCore({ persist: true });
  core.startClock();
  // Exposed for automated browser verification only (demo builds).
  (window as unknown as { __rbCore: SimulatedCore }).__rbCore = core;
  root.render(
    <CoreProvider core={core} demo>
      <App />
    </CoreProvider>,
  );
}
