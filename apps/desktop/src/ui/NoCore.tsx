import { useEffect } from 'react';

/** Shown when the production interface is opened outside the desktop application. Never simulates anything. */
export function NoCore() {
  useEffect(() => { document.title = 'ResearchBase'; }, []);
  return (
    <main className="nocore" role="main">
      <h1>ResearchBase</h1>
      <p>This is the ResearchBase interface without its core. Open the ResearchBase desktop application to use your library; the core (storage, import, search) runs only there.</p>
    </main>
  );
}
