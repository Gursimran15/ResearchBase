import { isAiMode } from './ai/privacy';
import { normDoi } from './biblio/zoteroPlan';
import type { WorkPatch } from './client';
import type { KeepSetting } from './groupKeeping';
import type { EffectiveSync } from './sync/scope';
import type { OptionalDetails } from './biblio/fields';
import type { AiPrivacyMode, Author, FileSharingPolicy, Id, PublicationStatus, Role, EntryType, Visibility, Work } from './types';

/**
 * A group's projects, folders and papers as one member sees them (V02_PLAN increment 9). They are kept apart from the
 * personal library, so nothing here is part of `CoreSnapshot.works`: a group's paper is never found, exported, backed
 * up or merged as one's own.
 */
export interface GroupProject {
  id: Id;
  name: string;
  visibility: Visibility;
  ownerId: Id;
  /** This member's role in it. */
  role: Role;
  /** Whether files may be shared in it; absent when the server did not say. */
  filePolicy?: FileSharingPolicy;
  /** Computers keep no copy of its files and shared words after use (REQ-ACL-09). */
  onlineOnly?: true;
  /** Where a model may read its papers (ADR 0026); absent when the server did not say, and then none may. */
  aiRule?: AiPrivacyMode;
  /** Internal Research Group Reading is on (D-235, ADR 0063); absent when off or not said. */
  internalReading?: true;
  /** The group's server did not say whether it is on: it is older and does not offer it (R7-1-01). */
  readingNotOffered?: true;
}

export interface GroupPerson {
  id: Id;
  name: string;
  role: Role;
}

/** Who and what there is in a workspace, as the server last said; only what this member may read. */
export interface GroupDirectory {
  projects: GroupProject[];
  people: GroupPerson[];
}

export interface GroupFolder {
  id: Id;
  projectId: Id;
  parentId: Id | null;
  name: string;
}

export interface GroupPaper extends OptionalDetails {
  id: Id;
  title: string;
  authors: Author[];
  year: number | null;
  venue: string;
  citationKey: string;
  entryType: EntryType;
  status: PublicationStatus;
  statusConfirmed?: Work['statusConfirmed'];
  /** One per project it is in. */
  places: { projectId: Id; folderId: Id | null }[];
  /** Changed here and not yet taken by the server. */
  unsent: boolean;
  /** What this computer keeps of it and why (ADR 0024). `words`: whether what is said about it stays here. */
  keep?: PaperKeep;
}

export interface PaperKeep {
  residency: EffectiveSync['residency'];
  because: string;
  words: boolean;
  /** The setting made for this paper by itself. */
  own: KeepSetting | null;
  /**
   * A paper's files (REQ-SYNC-15): whether its PDFs and supplements stay here after use, by the setting and the kinds of
   * content this computer keeps, and how many of the files last listed are here. `asked`: whether this computer ever
   * asked for its files; when not, `listed` and `here` say nothing (review R5-5-01). Absent for places.
   */
  files?: { pdfs: boolean; supplements: boolean; asked: boolean; listed: number; here: number };
  /** Kept less than its places would keep because a project of it is kept online only. Set for papers only. */
  capped?: boolean;
}

export interface GroupLibraryView {
  workspaceId: Id;
  memberId: Id;
  /** Null until the server has said who and what there is: nothing can be shown or added before. */
  directory: GroupDirectory | null;
  folders: GroupFolder[];
  papers: GroupPaper[];
  /** Deleted papers that can be restored. */
  trash: { id: Id; title: string; canRestore: boolean }[];
  /** What this computer keeps, per place, and the papers it keeps nothing of; absent before the server said what there is. */
  keeping?: GroupKeepView;
}

/** The papers of a place and their files, as last listed: each file counted once, and how much of it is here (Run 4 W5.4). */
export interface KeepSpace { papers: number; files: number; bytes: number; here: number }

export interface GroupKeepView {
  /** The space of the group, of each project and of each folder with the folders in it. */
  space?: { group: KeepSpace; projects: Record<Id, KeepSpace>; folders: Record<Id, KeepSpace> };
  group: PaperKeep;
  projects: Record<Id, PaperKeep>;
  /** `below`: a setting made for the folder holds for those in it too. */
  folders: Record<Id, PaperKeep & { below: boolean }>;
  /** Excluded papers: where they are, and whether the paper itself is excluded, not its place. */
  excluded: { id: Id; places: { projectId: Id; folderId: Id | null }[]; own: boolean }[];
}

/** One change a person makes to a group's papers and folders. Adding papers is its own command: it reads the personal library. */
export type GroupLibraryChange =
  /** `seen`: the same details as the person saw them. One that is different now is not written over (review M24-01). */
  | { do: 'edit'; workId: Id; patch: WorkPatch; seen: WorkPatch }
  | { do: 'file'; workIds: Id[]; projectId: Id; folderId: Id | null }
  | { do: 'take-out'; workId: Id; projectId: Id }
  | { do: 'trash'; workId: Id }
  | { do: 'restore'; workId: Id }
  | { do: 'create-folder'; projectId: Id; parentId: Id | null; name: string }
  | { do: 'rename-folder'; folderId: Id; name: string; seen: string }
  | { do: 'move-folder'; folderId: Id; parentId: Id | null }
  | { do: 'delete-folder'; folderId: Id };

/** What tells that two entries are the same paper: its DOI and arXiv identifier, however they are written. */
export const paperMarks = (w: Pick<Work, 'doi' | 'arxiv'>): string[] =>
  [w.doi ? `doi:${normDoi(w.doi)}` : '', w.arxiv ? `arxiv:${w.arxiv.trim().toLowerCase().replace(/^arxiv:\s*/, '').replace(/v\d+$/, '')}` : ''].filter(Boolean);

/** Whether this role may share files in a project; the server decides again. */
export const mayShareFiles = (role: Role): boolean => role === 'owner' || role === 'admin' || role === 'researcher';

/** Whether this role may add and edit papers and folders in a project; the server decides again (SECURITY "Roles"). */
export const mayEdit = (role: Role): boolean => role !== 'viewer';

const ROLES: readonly string[] = ['owner', 'admin', 'researcher', 'contributor', 'viewer'];
const VISIBILITIES: readonly string[] = ['private', 'selected', 'group'];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isFilePolicy = (v: unknown): v is FileSharingPolicy => v === 'none' || v === 'selected-members' || v === 'any-audience';
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v);

/**
 * The server's lists of projects and members, checked before they are kept; null when they are not understood. A
 * project an administrator may manage but not read is left out: there is nothing of it to show here.
 */
export function readDirectory(projects: unknown, members: unknown): GroupDirectory | null {
  if (!isObject(projects) || !Array.isArray(projects.projects) || !isObject(members) || !Array.isArray(members.members)) return null;
  const out: GroupDirectory = { projects: [], people: [] };
  for (const p of projects.projects as unknown[]) {
    if (!isObject(p) || !isId(p.id) || typeof p.name !== 'string' || typeof p.canRead !== 'boolean') return null;
    if (!p.canRead) continue;
    if (!isId(p.ownerId) || !VISIBILITIES.includes(String(p.visibility)) || !ROLES.includes(String(p.role))) return null;
    out.projects.push({ id: p.id, name: p.name.slice(0, 300), visibility: p.visibility as Visibility, ownerId: p.ownerId, role: p.role as Role, ...(isFilePolicy(p.filePolicy) ? { filePolicy: p.filePolicy } : {}), ...(p.onlineOnly === true ? { onlineOnly: true as const } : {}), ...(isAiMode(p.aiRule) ? { aiRule: p.aiRule } : {}), ...(p.internalReading === true ? { internalReading: true as const } : typeof p.internalReading !== 'boolean' ? { readingNotOffered: true as const } : {}) });
  }
  for (const m of members.members as unknown[]) {
    if (!isObject(m) || !isId(m.id) || !(m.name === null || typeof m.name === 'string') || !ROLES.includes(String(m.role))) return null;
    if (m.status !== 'active') continue;
    out.people.push({ id: m.id, name: (m.name ?? '').slice(0, 300) || 'Unnamed member', role: m.role as Role });
  }
  return out;
}
