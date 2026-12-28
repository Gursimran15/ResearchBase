import { exportBib, takenKeys } from '@researchbase/domain/biblio/bibtex';
import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';
import type { Collection, Id, Work } from '@researchbase/domain/types';
import { keepUntilSaved } from '../../remote/savedFiles';
import './dialogs.css';

/** Every key that means a paper of this library, with those in Trash: none may be given to another (U-37). */
export const libraryKeys = (core: Pick<CoreClient, 'trashedWorks'>, snap: CoreSnapshot): Set<string> => takenKeys([...snap.works.map((w) => w.work), ...core.trashedWorks()]);

/**
 * The papers with the keys a document will cite them by. One without a key gets it now and keeps it: what was copied or
 * saved must mean the same paper the next time (U-31, U-34, U-37). Papers of a group keep their key with the group.
 */
export async function withKeys(core: Pick<CoreClient, 'trashedWorks' | 'persistProposedKeys'>, snap: CoreSnapshot, given: readonly Work[]): Promise<Work[]> {
  if (given.every((w) => w.citationKey)) return [...given];
  // One may have got its key since it was read, in the first of several archives.
  const now = new Map(snap.works.map((w) => [w.work.id, w.work.citationKey]));
  const works = given.map((w) => (w.citationKey ? w : { ...w, citationKey: now.get(w.id) ?? '' }));
  const { proposedKeys } = exportBib(works, 'biblatex', libraryKeys(core, snap));
  const own = new Set(snap.works.filter((w) => !w.group).map((w) => w.work.id));
  const mine = Object.fromEntries(Object.entries(proposedKeys).filter(([id]) => own.has(id)));
  if (Object.keys(mine).length) await core.persistProposedKeys(mine);
  return works.map((w) => (proposedKeys[w.id] ? { ...w, citationKey: proposedKeys[w.id]! } : w));
}

export interface Destination {
  projectId: Id | null;
  collectionId: Id | null;
  /** A project of this name is made for it. */
  newProject?: string;
}

export function encodeDest(d: Destination): string {
  return d.newProject ? '+|' : `${d.projectId ?? ''}|${d.collectionId ?? ''}`;
}

export function decodeDest(v: string): Destination {
  const [p, c] = v.split('|');
  return { projectId: p || null, collectionId: c || null };
}

/** Collections of a project in depth-first order with their depth. */
export function collectionTree(snap: CoreSnapshot, projectId: Id): { c: Collection; depth: number }[] {
  const out: { c: Collection; depth: number }[] = [];
  const walk = (parent: Id | null, depth: number) => {
    for (const c of snap.collections.filter((x) => x.projectId === projectId && x.parentId === parent).sort((a, b) => a.name.localeCompare(b.name))) {
      out.push({ c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function personalWsId(snap: CoreSnapshot): Id | undefined {
  return snap.workspaces.find((w) => w.kind === 'personal')?.id;
}

/**
 * Destination select: the personal workspace first (the default for imports,
 * REQ-ZOT-07), then each project and its nested folders, grouped by workspace.
 */
export function DestinationPicker({
  snap,
  value,
  onChange,
  id,
  allowNone = true,
  groupOnly = false,
  newProject,
}: {
  snap: CoreSnapshot;
  value: Destination;
  onChange: (d: Destination) => void;
  id?: string;
  allowNone?: boolean;
  groupOnly?: boolean;
  /** Offers a new project of this name. */
  newProject?: string;
}) {
  const personal = personalWsId(snap);
  const groups = snap.workspaces.filter((w) => (groupOnly ? w.kind === 'group' : true));
  return (
    <select id={id} className="select" value={encodeDest(value)} onChange={(e) => onChange(e.target.value === '+|' ? { projectId: null, collectionId: null, newProject: newProject! } : decodeDest(e.target.value))}>
      {newProject && <option value="+|">A new project “{newProject}”</option>}
      {allowNone && !groupOnly && <option value="|">Personal workspace (no project)</option>}
      {groups.map((ws) => (
        <optgroup key={ws.id} label={ws.id === personal ? 'Personal workspace · this computer only' : `${ws.name} · shared`}>
          {snap.projects
            .filter((p) => p.workspaceId === ws.id)
            .map((p) => [
              <option key={p.id} value={`${p.id}|`}>
                {p.name}
              </option>,
              ...collectionTree(snap, p.id).map(({ c, depth }) => (
                <option key={c.id} value={`${p.id}|${c.id}`}>
                  {'\u00a0\u00a0'.repeat(depth + 1)}
                  {'› '}
                  {c.name}
                </option>
              )),
            ])}
        </optgroup>
      ))}
    </select>
  );
}

export function destinationLabel(snap: CoreSnapshot, d: Destination): string {
  if (d.newProject) return `New project “${d.newProject}”`;
  if (!d.projectId) return 'Personal workspace';
  const p = snap.projects.find((x) => x.id === d.projectId);
  const c = d.collectionId ? snap.collections.find((x) => x.id === d.collectionId) : null;
  return `${p?.name ?? 'Project'}${c ? ` › ${c.name}` : ''}`;
}

export function isGroupDestination(snap: CoreSnapshot, d: Destination): boolean {
  if (!d.projectId) return false;
  const p = snap.projects.find((x) => x.id === d.projectId);
  return !!p && p.workspaceId !== personalWsId(snap);
}

/** Download a text file locally (no network). */
export function saveTextFile(name: string, text: string, mime = 'text/plain') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  keepUntilSaved(url);
}

/**
 * Hands bytes to the save dialog as one Blob made of the given parts, so a large archive is never copied whole.
 * The answer comes when the saving ended: whether it was saved.
 */
export function saveBytes(name: string, parts: readonly (Uint8Array | Blob)[], mime: string): Promise<boolean> {
  const blob = new Blob(parts as unknown as BlobPart[], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Kept until the download ends, however long the save dialog stays open (review M20-09).
  return keepUntilSaved(url);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
