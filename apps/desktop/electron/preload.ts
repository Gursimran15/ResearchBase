// The only bridge between the page and the application (ADR 0008). The core's port stays in this isolated world;
// the page gets five frozen functions. Results are plain data; nothing else of Electron or Node is reachable.
import { contextBridge, ipcRenderer } from 'electron';

type Result = { t: 'result'; id: number; ok: boolean; value?: unknown; error?: { code: string; message: string; about?: string; reason?: string } };

let port: MessagePort | null = null;
let nextId = 1;
const pending = new Map<number, (r: Result) => void>();
// Arguments are copied, not transferred: Electron's MessagePortMain, the core's end of this port, accepts only ports
// in a transfer list, and a message transferring an ArrayBuffer to it is dropped (measured; review M1-08). Imports
// therefore send one file at a time, so at most one file's bytes are in flight.
const queued: { id: number; method: string; args: unknown[] }[] = [];
const listeners = new Set<(e: unknown) => void>();
const early: unknown[] = [];
/** Set when the core cannot serve this page; every call then fails at once with the reason (review M1-04). */
let fatal: { reason: string; message: string } | null = null;

function emit(e: unknown): void {
  if (listeners.size === 0) { early.push(e); return; }
  for (const l of listeners) l(e);
}

ipcRenderer.on('rb:core-port', (event) => {
  const p = event.ports[0];
  if (!p || fatal) return;
  if (port) {
    // A new page load or a restarted core: calls sent on the old port can no longer be answered.
    port.close();
    for (const [id, done] of pending) done({ t: 'result', id, ok: false, error: { code: 'internal', message: 'The connection to the ResearchBase core was reset. Try again.' } });
    pending.clear();
  }
  port = p;
  p.onmessage = (m: MessageEvent) => {
    const data = m.data as Result | { t: string };
    if (data && data.t === 'result') {
      const r = data as Result;
      const done = pending.get(r.id);
      if (done) { pending.delete(r.id); done(r); }
    } else emit(data);
  };
  p.start();
  for (const c of queued.splice(0)) p.postMessage({ t: 'call', ...c });
});

ipcRenderer.on('rb:fatal', (_e, f: unknown) => {
  const v = (f ?? {}) as { reason?: unknown; message?: unknown };
  fatal = { reason: String(v.reason ?? 'open-failed').slice(0, 40), message: String(v.message ?? 'The core could not start.').slice(0, 1000) };
  port?.close();
  port = null;
  const error = { code: 'unavailable', message: fatal.message };
  for (const [id, done] of pending) done({ t: 'result', id, ok: false, error });
  pending.clear();
  queued.length = 0;
  emit({ t: 'fatal', ...fatal });
});

// The outcome of a save dialog started by the interface (exports).
ipcRenderer.on('rb:download', (_e, d: unknown) => {
  const v = (d ?? {}) as { name?: unknown; state?: unknown; url?: unknown };
  emit({ t: 'download', name: String(v.name ?? '').slice(0, 200), state: String(v.state ?? '').slice(0, 20), url: String(v.url ?? '').slice(0, 200) });
});

contextBridge.exposeInMainWorld('rb', Object.freeze({
  /** Calls a core method; resolves with { ok, value } or { ok: false, error }. */
  call: (method: string, args: unknown[]): Promise<Result> =>
    new Promise((resolve) => {
      const id = nextId++;
      if (fatal) { resolve({ t: 'result', id, ok: false, error: { code: 'unavailable', message: fatal.message } }); return; }
      pending.set(id, resolve);
      const msg = { id, method: String(method), args: Array.isArray(args) ? args : [] };
      if (port) port.postMessage({ t: 'call', ...msg });
      else queued.push(msg);
    }),
  /** Receives the core's events: the first projection ('ready'), deltas, and fatal errors. */
  onEvent: (cb: (e: unknown) => void): void => {
    listeners.add(cb);
    for (const e of early.splice(0)) cb(e);
  },
  /** Opens an https: or mailto: link in the system browser after the user confirms. */
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('rb:open-external', String(url)),
  info: (): Promise<unknown> => ipcRenderer.invoke('rb:info'),
  /** Prints a self-contained HTML report to PDF in a window without scripts or network; null if it could not. */
  printPdf: async (html: string): Promise<Uint8Array | null> => {
    const r: unknown = await ipcRenderer.invoke('rb:print-pdf', String(html));
    return r instanceof Uint8Array ? r : null;
  },
  /** Shows the system's print dialog for a self-contained HTML document, in the same window without scripts or network. */
  printHtml: async (html: string): Promise<boolean> => (await ipcRenderer.invoke('rb:print-html', String(html))) === true,
  /** Zooms the window: 1 in, -1 out, 0 back to 100 %. */
  zoomWindow: (dir: number): Promise<void> => ipcRenderer.invoke('rb:zoom-window', dir === 1 ? 1 : dir === -1 ? -1 : 0),
}));
