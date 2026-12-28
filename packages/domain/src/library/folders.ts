import type { Collection, Id, Membership } from '../types';

/**
 * Folder rules of a project (REQ-WS-01, TC-LIB-02), shared by every core. Deleting a folder or a project never deletes
 * a paper: papers filed in a deleted folder move to the folder above it (or to the project itself), and papers of a
 * deleted project stay in the library.
 */

/** The folder and every folder below it. */
export function folderAndBelow(cols: readonly Collection[], id: Id): Set<Id> {
  const out = new Set<Id>([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of cols) if (c.parentId && out.has(c.parentId) && !out.has(c.id)) { out.add(c.id); grew = true; }
  }
  return out;
}

/** Why a folder cannot move under `parentId` (null: to the top of its project), or null when it can. */
export function folderMoveProblem(cols: readonly Collection[], id: Id, parentId: Id | null): string | null {
  const c = cols.find((x) => x.id === id);
  if (!c) return 'This folder is not there any more. Open the list again.';
  if (parentId === null) return null;
  const p = cols.find((x) => x.id === parentId);
  if (!p) return 'The folder to move it into is not there any more. Choose another.';
  if (p.projectId !== c.projectId) return 'A folder can move only within its project. Choose a folder of the same project.';
  if (folderAndBelow(cols, id).has(parentId)) return 'A folder cannot move into itself or into a folder inside it. Choose another folder.';
  return null;
}

/** A folder name as stored: trimmed, at most 200 characters; empty is refused. */
export function folderName(name: string): string | null {
  const n = name.trim().slice(0, 200);
  return n || null;
}

/**
 * What deleting a folder changes: the folders removed (it and those below it), and each membership in them moved to
 * the folder above (`collectionId` of the deleted folder's parent, or null for the project itself). A paper already
 * filed in that destination is not filed there twice: its moved membership is dropped instead.
 */
export function planFolderDelete<M extends Membership>(
  cols: readonly Collection[],
  memberships: readonly { recordId: Id; m: M }[],
  id: Id,
): { removeFolders: Id[]; move: { recordId: Id; m: M }[]; drop: Id[] } {
  const c = cols.find((x) => x.id === id);
  if (!c) return { removeFolders: [], move: [], drop: [] };
  const gone = folderAndBelow(cols, id);
  const dest = c.parentId;
  const filed = new Set(memberships.filter(({ m }) => m.projectId === c.projectId && !gone.has(m.collectionId ?? '') && m.collectionId === dest).map(({ m }) => m.workId));
  const move: { recordId: Id; m: M }[] = [];
  const drop: Id[] = [];
  for (const r of memberships) {
    if (r.m.projectId !== c.projectId || r.m.collectionId === null || !gone.has(r.m.collectionId)) continue;
    if (filed.has(r.m.workId)) { drop.push(r.recordId); continue; }
    filed.add(r.m.workId);
    move.push({ recordId: r.recordId, m: { ...r.m, collectionId: dest } });
  }
  return { removeFolders: [...gone], move, drop };
}
