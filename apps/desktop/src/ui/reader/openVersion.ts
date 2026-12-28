import { useSyncExternalStore } from 'react';
import type { Id } from '@researchbase/domain/types';

/**
 * The version each open reader shows, for the assistant beside it, so that a question about the paper is about the text
 * on screen (review R4-M7-04). Kept in the window only; the reader sets it, nothing else.
 */
const shown = new Map<Id, Id>();
const listeners = new Set<() => void>();
export function setOpenVersion(workId: Id, versionId: Id | null): void {
  if (versionId === null ? !shown.has(workId) : shown.get(workId) === versionId) return;
  if (versionId === null) shown.delete(workId);
  else shown.set(workId, versionId);
  for (const l of listeners) l();
}
export function useOpenVersion(workId: Id | undefined): Id | null {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => (workId ? shown.get(workId) ?? null : null));
}
