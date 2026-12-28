import { useEffect, useState } from 'react';

/**
 * A short message of the window itself, not of the core: what a key did, or why it did nothing (Run 4 W7). It is read
 * out by screen readers and goes after a few seconds.
 */
type Listener = (text: string) => void;
const listeners = new Set<Listener>();
export const HINT_MS = 4000;

export function hint(text: string): void {
  for (const l of listeners) l(text);
}

export function Hint() {
  const [text, setText] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => {
    const l: Listener = (t) => setText((x) => ({ text: t, n: (x?.n ?? 0) + 1 }));
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  useEffect(() => {
    if (!text) return;
    const t = setTimeout(() => setText(null), HINT_MS);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <div className="hint-line" role="status" aria-live="polite" data-testid="hint">
      {text && <span key={text.n} className="toast toast-info small">{text.text}</span>}
    </div>
  );
}

/**
 * Asks the view on screen to do what a key means (save, print, zoom). A view that does it calls `preventDefault` on the
 * event; otherwise the caller does what fits everywhere.
 */
export function askView(what: 'save' | 'print' | 'zoom', detail?: { dir: 1 | -1 | 0 }): boolean {
  const e = new CustomEvent(`rb:${what}`, { cancelable: true, ...(detail ? { detail } : {}) });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}
