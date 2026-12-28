/**
 * The addresses of files handed to the save dialog, kept until their download ends (review M20-09): a person may
 * take longer than a minute to choose where to save a large archive. The main process says which address a download
 * had when it ends, and exactly that one goes: downloads do not always end in the order they began (review M21-11).
 * An address nothing reports on (the browser build, where no main process answers) goes after half an hour.
 */
const KEEP_MS = 30 * 60_000;
const pending = new Map<string, { ended: (saved: boolean) => void; timer: ReturnType<typeof setTimeout> }>();

/** The answer comes when the address is given back: whether the file was saved. */

export function keepUntilSaved(url: string, revoke: (url: string) => void = URL.revokeObjectURL): Promise<boolean> {
  return new Promise((ended) => {
    pending.set(url, { ended, timer: setTimeout(() => saveEnded(url, false, revoke), KEEP_MS) });
  });
}

/** A download ended (saved, cancelled or failed): its address is given back, if it is one kept here. */
export function saveEnded(url: string, saved: boolean, revoke: (url: string) => void = URL.revokeObjectURL): void {
  const kept = pending.get(url);
  if (!kept) return;
  clearTimeout(kept.timer);
  pending.delete(url);
  revoke(url);
  kept.ended(saved);
}

/** How many addresses are kept (for tests). */
export function keptCount(): number {
  return pending.size;
}
