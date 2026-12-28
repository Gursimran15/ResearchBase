import type { Root } from 'react-dom/client';
import { App } from '../ui/App';
import { CoreProvider } from '../ui/core';
import type { RbBridge } from './bridge';
import { RemoteCore } from './remoteCore';
import { keepUiPrefs, restoreUiPrefs } from './uiPrefs';

/** Starts the interface against the real core in the desktop application. */
export function bootDesktop(root: Root, rb: RbBridge): void {
  // Links to the web open in the system browser only after the user confirms (ADR 0008); never in the app. Set up
  // before anything renders, so no link can navigate the window while the core is starting.
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || a.origin === window.location.origin) return;
    e.preventDefault();
    if (/^(https:|mailto:)/.test(a.href)) void rb.openExternal(a.href);
  });
  root.render(<main className="nocore" role="main" aria-busy="true"><p>Opening your library…</p></main>);
  RemoteCore.connect(rb).then(
    async (core) => {
      // The interface's preferences, before anything reads them (uiPrefs.ts).
      await restoreUiPrefs(core);
      keepUiPrefs(core);
      window.addEventListener('unhandledrejection', (e) => {
        // Refusals of the core are already shown as notices; do not report them twice.
        if ((e.reason as { code?: string } | undefined)?.code) e.preventDefault();
      });
      root.render(
        <CoreProvider core={core} demo={false}>
          <App />
        </CoreProvider>,
      );
    },
    (err: Error) => {
      // Not "ResearchBase": main.ts reads that title as the shell shown (start-up measurement), and the window
      // should not keep saying "(opening)" (review M3-06).
      document.title = 'ResearchBase could not start';
      root.render(
        <main className="nocore" role="alert">
          <h1>ResearchBase could not start</h1>
          <p>{err.message}</p>
        </main>,
      );
    },
  );
}
