import type { ReactElement } from 'react';
import type { CoreSnapshot, WorkView } from '@researchbase/domain/client';
import type { Author, Grounding, HighlightCategory, Id, PieceState, ReadingStatus, Residency, Role } from '@researchbase/domain/types';
import { Cloud, CloudOff, Download, FileText, Globe, HardDrive, Link2, Lock, Users } from 'lucide-react';

export function memberName(snap: CoreSnapshot, id: Id | null | undefined): string {
  if (!id) return 'Unknown';
  if (id === snap.me.id) return `${snap.me.name.split(' ')[0]} (you)`;
  return [...snap.members, ...snap.personas].find((m) => m.id === id)?.name ?? 'Former member';
}

export function memberInitials(snap: CoreSnapshot, id: Id): string {
  return [...snap.members, ...snap.personas].find((m) => m.id === id)?.initials ?? '?';
}

/** A year, or "n.d." when it is not known. */
export const yearLabel = (y: number | null | undefined): string => (y == null ? 'n.d.' : String(y));
/** A citation count, or a dash when no source was asked. */
export const citationsLabel = (n: number | null | undefined): string => (n == null ? '—' : String(n));

export function authorsShort(authors: Author[]): string {
  if (authors.length === 0) return 'Unknown authors';
  const f = (a: Author) => (a.corporate ? a.family : a.family);
  if (authors.length === 1) return f(authors[0]!);
  if (authors.length === 2) return `${f(authors[0]!)} and ${f(authors[1]!)}`;
  return `${f(authors[0]!)} et al.`;
}

export function authorsFull(authors: Author[]): string {
  return authors.map((a) => (a.corporate ? a.family : `${a.given} ${a.family}`.trim())).join(', ');
}

/**
 * A size given in megabytes, in the unit that reads best (Run 5 audit, UX-05): "48 kB" rather than "0.0 MB", "1.2 TB"
 * rather than "1,234,567 MB". Decimal units, as the operating systems' file managers show them.
 */
export function sizeText(mb: number): string {
  if (mb <= 0) return '0 kB';
  if (mb < 1) return `${Math.max(1, Math.round(mb * 1000)).toLocaleString('en')} kB`;
  if (mb < 1000) return `${mb.toFixed(1)} MB`;
  if (mb < 1_000_000) return `${(mb / 1000).toFixed(1)} GB`;
  return `${(mb / 1_000_000).toFixed(1)} TB`;
}

export function relTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const diff = Date.now() - Date.parse(iso);
  const m = Math.round(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 14) return `${d} day${d > 1 ? 's' : ''} ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A date without a time (`2027-03-09`) is that day everywhere; read as a moment in UTC it would be the day before in America. */
export function shortDate(iso: string): string {
  return new Date(/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso}T00:00` : iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const STATUS_LABEL: Record<ReadingStatus, { short: string; label: string }> = {
  unread: { short: '–', label: 'Unread' },
  skimmed: { short: 'P1', label: 'Pass 1 done' },
  reading: { short: 'R…', label: 'Reading' },
  read: { short: 'R', label: 'Read' },
  reference: { short: 'Ref', label: 'Saved for reference' },
  later: { short: 'L', label: 'Read later' },
  stopped: { short: 'S', label: 'Stopped' },
};

export const CATEGORY_LABEL: Record<HighlightCategory, string> = {
  highlight: 'Highlight',
  question: 'Research question',
  claim: 'Claim',
  evidence: 'Evidence',
  assumption: 'Assumption',
  note: 'Note',
};

export const CATEGORY_SHAPE: Record<HighlightCategory, string> = {
  highlight: '▮',
  question: '?',
  claim: '!',
  evidence: '✓',
  assumption: '~',
  note: '•',
};

export const GROUNDING_LABEL: Record<Grounding, string> = {
  paper: 'From the paper',
  background: 'Background',
  interpretation: 'Interpretation',
  unverified: 'Unverified',
};

/** What the label says and what it does not (REQ-AI-05, review M32-02). */
export const GROUNDING_MEANS: Record<Grounding, string> = {
  paper: 'The quoted words stand in the paper. Whether they support the statement is for you to check.',
  background: 'Not from this paper. The model names a source; nobody checked it.',
  interpretation: 'The model’s own reasoning, or something it names no source for.',
  unverified: 'Without a quotation, or with one that does not stand in the text that was sent.',
};

export const PIECE_LABEL: Record<PieceState, string> = {
  unread: 'Unread',
  read: 'Read',
  questioned: 'Questioned',
  answered: 'Answered',
  checked: 'Checked',
  clear: 'Clear',
};

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', researcher: 'Researcher', contributor: 'Contributor', viewer: 'Viewer' };

/** The names of owner decision D-47 (SYNC_PROTOCOL, residency settings). */
export const RESIDENCY_LABEL: Record<Residency | 'not-synced', string> = {
  offline: 'Always available offline',
  'on-demand': 'On demand',
  'online-only': 'Online only',
  metadata: 'Metadata only',
  'not-synced': 'Not synced',
};

/** What each setting keeps on this device, for choices and explanations (D-47). */
export const RESIDENCY_DESCRIPTION: Record<Residency, string> = {
  offline: 'Records and a synchronized copy of the attachments, available offline',
  'on-demand': 'Records, plus documents once opened, kept in a cache that can be cleared',
  'online-only': 'Records only; documents open with a connection and are not kept afterwards',
  metadata: 'Records only; a document is downloaded only when you ask for it',
};

export function ResidencyIcon({ r, size = 13 }: { r: Residency | 'not-synced'; size?: number }) {
  switch (r) {
    case 'offline':
      return <HardDrive size={size} aria-hidden />;
    case 'on-demand':
      return <Cloud size={size} aria-hidden />;
    case 'online-only':
      return <Globe size={size} aria-hidden />;
    case 'metadata':
      return <FileText size={size} aria-hidden />;
    default:
      return <CloudOff size={size} aria-hidden />;
  }
}

/** The paper an identifier leads to: a merged one leads to the paper it was merged into. */
export function paperHere(snap: CoreSnapshot, id: Id): WorkView | undefined {
  return snap.works.find((w) => w.work.id === id) ?? snap.mergedPapers.flatMap((m) => (m.from === id ? (snap.works.find((w) => w.work.id === m.to) ?? []) : []))[0];
}

/** A paper the person can open: one of the library, or a group's that they read here. */
export function openablePaper(snap: CoreSnapshot, id: Id): WorkView | undefined {
  return paperHere(snap, id) ?? snap.groupPapers?.find((w) => w.work.id === id);
}

/** Where a paper's bytes live and who can see it, in words (P1-1). */
export function whereItLives(snap: CoreSnapshot, wv: WorkView): { icon: ReactElement; text: string } {
  const personal = wv.work.workspaceId === snap.workspaces.find((w) => w.kind === 'personal')?.id;
  if (personal) return { icon: <Lock size={13} aria-hidden />, text: 'Personal · only on this computer' };
  const pdf = [...wv.versions].reverse().find((v) => v.version.kind === 'pdf');
  if (pdf && !pdf.fileAvailable) return { icon: <Link2 size={13} aria-hidden />, text: 'Shared metadata · file not shared (source link)' };
  if (pdf?.downloaded) return { icon: <Download size={13} aria-hidden />, text: 'Shared · file on this computer' };
  return { icon: <Users size={13} aria-hidden />, text: 'Shared · file on the group server' };
}

export function workTitle(snap: CoreSnapshot, id: Id): string {
  return openablePaper(snap, id)?.work.title ?? 'Unavailable paper';
}

export function projectName(snap: CoreSnapshot, id: Id | null | undefined): string {
  if (!id) return 'No project';
  return snap.projects.find((p) => p.id === id)?.name ?? 'Unavailable project';
}

export function isPersonalWork(snap: CoreSnapshot, wv: WorkView): boolean {
  return wv.work.workspaceId === snap.workspaces.find((w) => w.kind === 'personal')?.id;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
