import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';

interface Ctx {
  core: CoreClient;
  demo: boolean;
}

const CoreCtx = createContext<Ctx | null>(null);

export function CoreProvider({ core, demo, children }: { core: CoreClient; demo: boolean; children: ReactNode }) {
  return <CoreCtx.Provider value={{ core, demo }}>{children}</CoreCtx.Provider>;
}

export function useCore(): CoreClient {
  const c = useContext(CoreCtx);
  if (!c) throw new Error('useCore outside CoreProvider');
  return c.core;
}

/** True when the simulated demonstration core is in use. */
export function useIsDemo(): boolean {
  return useContext(CoreCtx)?.demo ?? false;
}

export function useSnap(): CoreSnapshot {
  const core = useCore();
  return useSyncExternalStore(core.subscribe.bind(core), () => core.getSnapshot());
}
