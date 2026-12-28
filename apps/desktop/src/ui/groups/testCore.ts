import { SimulatedCore } from '../../demo/simulatedCore';
import { RemoteCore } from '../../remote/remoteCore';
import type { CoreSnapshot } from '@researchbase/domain/client';

/** The application's core for tests of the screens: what `isRemote` recognises, with a snapshot and calls of the test's own. */
export function remoteFake(snapshot: Partial<CoreSnapshot>, calls: Record<string, unknown> = {}): RemoteCore {
  const base = new SimulatedCore({ persist: false });
  const snap = { ...base.getSnapshot(), ...snapshot };
  return Object.assign(Object.create(RemoteCore.prototype) as RemoteCore, {
    getSnapshot: () => snap, subscribe: () => () => undefined, trashedWorks: () => [], persistProposedKeys: () => Promise.resolve(), focusWorks: () => undefined, ...calls,
  }) as RemoteCore;
}
