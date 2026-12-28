/**
 * The interface's preferences (panel widths, zoom, fit width, columns, open tabs) outlive the application (review
 * M15-06). The renderer's session lives in memory only (electron/main.ts), so its localStorage starts empty at every
 * launch; the core keeps the `researchbase.*` entries in its settings on this device instead. At start they are put
 * back into localStorage before the interface renders, so every screen reads them as before; afterwards each change
 * is sent to the core at once (the changes of one task together), so a change made just before quitting is kept too.
 * Never content: only these short preferences (ADR 0008).
 */

export const PREFIX = 'researchbase.';
/** The longest value kept; anything longer stays for this run only (the core refuses it too). */
export const VALUE_MAX = 20_000;
/** The most entries the core takes in one call (rpc.ts); a larger change is sent in parts. */
export const PATCH_MAX = 100;

export interface PrefStore {
  getUiPrefs(): Promise<Record<string, string>>;
  setUiPrefs(patch: Record<string, string | null>): Promise<void>;
}

/**
 * Puts the kept preferences into `storage`, in place of any `researchbase.*` entries already there: after a restore
 * reloads the window, those are the replaced library's, and would otherwise be sent to the restored one at its next
 * change (review M16-09). A core that cannot answer leaves what is there.
 */
export async function restoreUiPrefs(store: PrefStore, storage: Storage = localStorage): Promise<void> {
  let prefs: Record<string, string>;
  try {
    prefs = await store.getUiPrefs();
  } catch {
    return;
  }
  const old = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => k !== null && k.startsWith(PREFIX));
  for (const k of old) storage.removeItem(k);
  for (const [k, v] of Object.entries(prefs)) {
    if (k.startsWith(PREFIX) && typeof v === 'string') storage.setItem(k, v);
  }
}

/**
 * Sends every later change of a `researchbase.*` entry of `storage` to the core, the changes of one task together.
 * Returns a function that stops it.
 */
export function keepUiPrefs(store: PrefStore, storage: Storage = localStorage, win: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const proto = Object.getPrototypeOf(storage) as Storage;
  const { setItem, removeItem, clear } = proto;
  let pending: Record<string, string | null> = {};
  /** Parts waiting to be sent, in order: the chain takes them one after another, and `pagehide` sends them all. */
  const unsent: Record<string, string | null>[] = [];
  let inFlight = false;
  let queued = false;
  const report = (e: unknown) => console.warn(`Interface preferences not kept: ${e instanceof Error ? e.message : String(e)}`);
  /**
   * Sends what changed. Normally in parts the core accepts, one after another: a refusal (more than it keeps) stops
   * the parts after it, which are reported and go again with the next change, not silently lost (reviews M16-09,
   * M17-06, M18-06). Changes made meanwhile follow in their own turn. On `pagehide` there may be no later task, so
   * every part not yet sent, of this change and of earlier ones still waiting, is sent at once, in this task; the
   * core receives calls in the order they are sent (one channel) (review M19-13).
   */
  const flush = (now = false) => {
    queued = false;
    const entries = Object.entries(pending);
    pending = {};
    for (let i = 0; i < entries.length; i += PATCH_MAX) unsent.push(Object.fromEntries(entries.slice(i, i + PATCH_MAX)));
    if (!unsent.length) return;
    if (now) {
      for (const part of unsent.splice(0)) store.setUiPrefs(part).catch(report);
      return;
    }
    // A chain already running takes these parts in its turn.
    if (inFlight) return;
    inFlight = true;
    const next = (): Promise<void> => {
      const part = unsent.shift();
      if (!part) {
        inFlight = false;
        return Promise.resolve();
      }
      // With nothing in flight the first part is sent now, in this task.
      return store.setUiPrefs(part).then(next, (e: unknown) => {
        report(e);
        // The parts after the refused one go with the next change, unless changed since.
        for (const rest of unsent.splice(0)) for (const [k, v] of Object.entries(rest)) if (!(k in pending)) pending[k] = v;
        inFlight = false;
      });
    };
    void next();
  };
  const note = (key: string, value: string | null) => {
    if (!key.startsWith(PREFIX) || key.length > PREFIX.length + 100) return;
    pending[key] = value !== null && value.length > VALUE_MAX ? null : value;
    if (!queued) {
      queued = true;
      queueMicrotask(() => flush());
    }
  };
  proto.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    if (this === storage) note(String(key), String(value));
  };
  proto.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    if (this === storage) note(String(key), null);
  };
  proto.clear = function (this: Storage) {
    const keys = this === storage ? Array.from({ length: this.length }, (_, i) => this.key(i)!).filter((k) => k.startsWith(PREFIX)) : [];
    clear.call(this);
    for (const k of keys) note(k, null);
  };
  const onHide = () => flush(true);
  win.addEventListener('pagehide', onHide);
  return () => {
    flush();
    proto.setItem = setItem;
    proto.removeItem = removeItem;
    proto.clear = clear;
    win.removeEventListener('pagehide', onHide);
  };
}
