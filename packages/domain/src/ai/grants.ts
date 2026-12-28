import type { AiPrivacyMode, Id, IsoDate, PublicationStatus } from '../types';
import { isPublic, type PublicState } from './privacy';

/**
 * What a person shares with AI applications on this computer, such as Claude Desktop or ChatGPT desktop (ADR 0057,
 * D-137, REQ-AI-14, REQ-AI-15). One rule decides what is served, and the same rule explains itself, rule by rule, to the
 * inspector and to the diagnosis: what the screen says is what is applied.
 *
 * Precedence (review R5-1-01): AI turned off, a group's paper, a paper kept after a group's access ended, a paper's or
 * a project's rule stricter than "cloud with confirmation", and a title kept for another reason always win. A grant
 * is the person's explicit confirmation and stands in only for a "cloud with confirmation" rule (the person's default
 * mode other than off, a project's rule, a paper's own rule) and for a status that is not confirmed public, the last
 * only by a grant on that very paper confirmed for its present status. The reading method's limits apply to every part
 * that quotes the paper, page by page, where the text is served.
 */

/** The parts of a paper that may be granted. `details` is the title, authors, year, venue and identifiers. */
export const GRANT_PARTS = ['details', 'abstract', 'text', 'passages', 'notes'] as const;
export type GrantPart = (typeof GRANT_PARTS)[number];
export const isGrantPart = (v: unknown): v is GrantPart => (GRANT_PARTS as readonly unknown[]).includes(v);

/** What was served before grants existed (rc.3), and is served without a grant where every rule says yes to a cloud. */
export const WITHOUT_GRANT: readonly GrantPart[] = ['details', 'abstract', 'text'];

export interface AiGrant {
  id: Id;
  target: 'paper' | 'project' | 'folder';
  /** The paper, project or folder (a collection) granted. */
  targetId: Id;
  /** For a folder: its project. */
  projectId?: Id;
  parts: GrantPart[];
  /** Until revoked, or until serving stops or ResearchBase quits. */
  until: 'revoked' | 'session';
  madeAt: IsoDate;
  /** For a paper not confirmed public: the status the person confirmed sharing it with. Another status suspends it. */
  confirmedFor?: PublicationStatus;
}

/** A project a paper is in, with the folders that hold it there and every folder above them. */
export interface ServeProject {
  id: Id;
  name: string;
  rule: AiPrivacyMode;
  folders: Id[];
}

export interface ServeFacts {
  /** AI enabled and the person's own default mode. */
  aiOn: boolean;
  mode: AiPrivacyMode;
  paper: PublicState & {
    id: Id;
    aiPolicy?: AiPrivacyMode;
    importedFrom?: string;
    /** A group's paper: never served in this version. */
    group: boolean;
    /** Why its title stays here for a reason other than its status (a project with searches off), or null. */
    keptOther: string | null;
  };
  projects: ServeProject[];
  grants: readonly AiGrant[];
}

export type RuleEffect = 'allows' | 'confirmed by a grant' | 'refuses';
export interface RuleLine {
  /** Where the rule comes from, in words: "AI and privacy", "the project “X”", "this paper". */
  source: string;
  /** What it says. */
  says: string;
  effect: RuleEffect;
}

export interface WhyServed {
  served: boolean;
  /** What may be read when served; empty otherwise. */
  parts: GrantPart[];
  lines: RuleLine[];
  /** The first rule that refuses, in words, with what the person can do; null when served. */
  refusal: string | null;
  action: string | null;
  /** The grants that cover the paper. */
  grants: AiGrant[];
}

const STRICT: readonly AiPrivacyMode[] = ['disabled', 'local-only', 'lab-only'];
const MODE_WORDS: Record<AiPrivacyMode, string> = {
  disabled: 'AI off', 'local-only': 'this computer only', 'lab-only': 'this computer or the institution’s server',
  'cloud-confirm': 'cloud with confirmation', 'cloud-allowed': 'cloud allowed',
};
export const modeWords = (m: AiPrivacyMode): string => MODE_WORDS[m];

/** Whether a grant covers a paper: on the paper, on a project it is in, or on a folder that holds it. */
export function covers(g: AiGrant, paperId: Id, projects: readonly ServeProject[]): boolean {
  if (g.target === 'paper') return g.targetId === paperId;
  if (g.target === 'project') return projects.some((p) => p.id === g.targetId);
  return projects.some((p) => (g.projectId === undefined || p.id === g.projectId) && p.folders.includes(g.targetId));
}

/** Whether a grant confirms a project's "cloud with confirmation": on that project, a folder of it, or the paper. */
const confirmsProject = (g: AiGrant, paperId: Id, project: ServeProject): boolean =>
  (g.target === 'paper' && g.targetId === paperId) || (g.target === 'project' && g.targetId === project.id) || (g.target === 'folder' && (g.projectId === undefined || g.projectId === project.id) && project.folders.includes(g.targetId));

/** The one rule (ADR 0057). Pure: the caller gathers the facts once. */
export function whyServed(f: ServeFacts): WhyServed {
  const lines: RuleLine[] = [];
  const id = f.paper.id;
  const mine = f.grants.filter((g) => covers(g, id, f.projects));
  // Every grant on the paper counts, a kept one and one for this session alike (review R5-3-04).
  const paperGrants = mine.filter((g) => g.target === 'paper');
  let confirming: AiGrant[] = [];
  const refuse = (source: string, says: string, refusal: string, action: string | null): WhyServed => {
    lines.push({ source, says, effect: 'refuses' });
    return { served: false, parts: [], lines, refusal, action, grants: mine };
  };

  // 1. AI turned off: nothing is served, whatever was granted.
  if (!f.aiOn || f.mode === 'disabled') return refuse('Settings › AI and privacy', 'AI is turned off', 'AI is turned off in ResearchBase, so nothing is served.', 'Turn on AI features in Settings › AI and privacy.');
  // 2. Papers of groups, and papers kept after a group's access ended.
  if (f.paper.group) return refuse('the group', 'a group’s paper', 'Papers of groups are not served to AI applications in this version.', null);
  if (f.paper.importedFrom === 'shared') return refuse('this paper', 'kept from a group whose access ended', 'This paper was kept from a group after its access ended; it is not served.', null);
  // 3. The paper's own rule.
  const own = f.paper.aiPolicy;
  let needsPaperGrant = false;
  if (own) {
    if (STRICT.includes(own)) return refuse('this paper', `its own rule: ${modeWords(own)}`, `This paper’s own rule is “${modeWords(own)}”.`, 'Change the paper’s rule for AI in its details, if you want it shared.');
    if (own === 'cloud-confirm') {
      if (!paperGrants.length) return refuse('this paper', `its own rule: ${modeWords(own)}`, `This paper’s own rule asks for confirmation, and it was not shared by itself.`, 'Share this paper with AI applications.');
      lines.push({ source: 'this paper', says: `its own rule: ${modeWords(own)}`, effect: 'confirmed by a grant' });
    } else lines.push({ source: 'this paper', says: `its own rule: ${modeWords(own)}`, effect: 'allows' });
  }
  // 4. Its status: only a confirmed public status opens it without a grant on the paper confirmed for that status.
  if (isPublic(f.paper)) lines.push({ source: 'this paper', says: `confirmed ${f.paper.status}`, effect: 'allows' });
  else {
    const status = f.paper.status;
    const said = status === 'unknown' ? 'its status is not known' : f.paper.statusConfirmed?.status === status ? `confirmed ${status}` : `${status}, not confirmed`;
    confirming = paperGrants.filter((g) => g.confirmedFor === status);
    if (!confirming.length) {
      const before = paperGrants[0];
      if (before) return refuse('this paper', said, `This paper was shared while its status was “${before.confirmedFor ?? 'public'}”; its status has changed since, so the sharing is suspended.`, 'Share it again to confirm it with its present status.');
      const why = status === 'unpublished' || status === 'under-review' ? `This paper is ${status === 'unpublished' ? 'unpublished' : 'under review'}` : 'Nobody has confirmed that this paper is public';
      return refuse('this paper', said, `${why}, and it was not shared by itself with that confirmed.`, 'Share this paper with AI applications by itself, confirming it; its status stays as it is.');
    }
    lines.push({ source: 'this paper', says: said, effect: 'confirmed by a grant' });
    needsPaperGrant = true;
  }
  // 5. A title kept here for another reason.
  if (f.paper.keptOther) return refuse('a project', f.paper.keptOther, `This paper’s title stays on this computer: ${f.paper.keptOther}.`, null);
  // 6. Every project it is in.
  for (const p of f.projects) {
    const source = `the project “${p.name}”`;
    if (STRICT.includes(p.rule)) return refuse(source, `its rule: ${modeWords(p.rule)}`, `The project “${p.name}” keeps its papers ${p.rule === 'disabled' ? 'away from AI' : 'off the cloud'} (“${modeWords(p.rule)}”).`, 'Change the project’s rule, if you may, or take the paper out of it.');
    if (p.rule === 'cloud-confirm') {
      if (!mine.some((g) => confirmsProject(g, id, p))) return refuse(source, `its rule: ${modeWords(p.rule)}`, `The project “${p.name}” asks for confirmation, and neither it, a folder of it holding this paper, nor the paper was shared.`, `Share the project “${p.name}”, a folder of it, or this paper.`);
      lines.push({ source, says: `its rule: ${modeWords(p.rule)}`, effect: 'confirmed by a grant' });
    } else lines.push({ source, says: `its rule: ${modeWords(p.rule)}`, effect: 'allows' });
  }
  // 7. The person's own default mode.
  const source = 'Settings › AI and privacy';
  if (f.mode === 'cloud-allowed') lines.push({ source, says: `where content may go: ${modeWords(f.mode)}`, effect: 'allows' });
  else if (mine.length) lines.push({ source, says: `where content may go: ${modeWords(f.mode)}`, effect: 'confirmed by a grant' });
  else return refuse(source, `where content may go: ${modeWords(f.mode)}`, `Where content may go is “${modeWords(f.mode)}”, and this paper was not shared.`, 'Share this paper, its project or its folder with AI applications.');

  // What may be read: with grants, what they grant together; without any, what rc.3 served. A paper whose status needed
  // its own grant is read only as that grant allows.
  const parts = needsPaperGrant ? [...new Set(confirming.flatMap((g) => g.parts))] : mine.length ? [...new Set(mine.flatMap((g) => g.parts))] : [...WITHOUT_GRANT];
  const ordered = GRANT_PARTS.filter((p) => parts.includes(p));
  if (!ordered.includes('details')) return refuse('the sharing', 'its details were not shared', 'Its details were not shared, so it cannot be listed.', 'Share it again with its details.');
  return { served: true, parts: ordered, lines, refusal: null, action: null, grants: mine };
}

/** Whether a project's name and its list may be served: its rule and the person's mode say yes, or it is itself granted. */
export function projectListed(aiOn: boolean, mode: AiPrivacyMode, rule: AiPrivacyMode, projectId: Id, grants: readonly AiGrant[]): boolean {
  if (!aiOn || mode === 'disabled' || STRICT.includes(rule)) return false;
  if (grants.some((g) => g.target === 'project' && g.targetId === projectId)) return true;
  return rule === 'cloud-allowed' && mode === 'cloud-allowed';
}

/** The most grants kept on one computer. */
export const MOST_GRANTS = 5_000;
const TARGETS = ['paper', 'project', 'folder'] as const;
const STATUSES: readonly PublicationStatus[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
const isId = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 64;

/** The grants of the file kept on this computer, as written by this version; anything else in it is left out. */
export function readGrants(v: unknown): AiGrant[] {
  const list = v && typeof v === 'object' && Array.isArray((v as { grants?: unknown }).grants) ? (v as { grants: unknown[] }).grants : [];
  const out: AiGrant[] = [];
  for (const x of list.slice(0, MOST_GRANTS)) {
    if (!x || typeof x !== 'object') continue;
    const g = x as Record<string, unknown>;
    if (!isId(g.id) || !isId(g.targetId) || !(TARGETS as readonly unknown[]).includes(g.target) || g.until !== 'revoked' || typeof g.madeAt !== 'string' || !Array.isArray(g.parts)) continue;
    if (g.projectId !== undefined && !isId(g.projectId)) continue;
    if (g.confirmedFor !== undefined && !STATUSES.includes(g.confirmedFor as PublicationStatus)) continue;
    out.push({
      id: g.id, target: g.target as AiGrant['target'], targetId: g.targetId, parts: grantParts(g.parts as GrantPart[]), until: 'revoked', madeAt: g.madeAt,
      ...(g.projectId ? { projectId: g.projectId as string } : {}), ...(g.confirmedFor ? { confirmedFor: g.confirmedFor as PublicationStatus } : {}),
    });
  }
  return out;
}

/** A grant as the person makes it: details always go with any other part. */
export function grantParts(parts: readonly GrantPart[]): GrantPart[] {
  const set = new Set<GrantPart>(parts.filter(isGrantPart));
  set.add('details');
  return GRANT_PARTS.filter((p) => set.has(p));
}

export const PART_WORDS: Record<GrantPart, string> = {
  details: 'Details (title, authors, year, venue, identifiers)',
  abstract: 'Abstract',
  text: 'The text of the paper, page by page',
  passages: 'The passages you marked',
  notes: 'Your own notes and marks',
};
