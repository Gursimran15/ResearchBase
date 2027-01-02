import type { FileSharingPolicy, PublicationStatus, RightsBasis } from '../types';

/**
 * Rights-aware decision for sharing a file with a project audience (P0-2, owner decision D-46).
 *
 * A file version is published only when all of these hold:
 *  - the rights basis permits redistribution (discoverability, a publisher copy or institutional subscription access
 *    is not permission to redistribute);
 *  - the project administrator's policy permits files for this project and audience;
 *  - the uploader confirms that redistribution is permitted.
 * Otherwise members get metadata and the source link; unknown rights never publish bytes.
 *
 * One exception, owner decision D-235 (ADR 0063): in a project whose administrator turned on *Internal Research Group
 * Reading*, a file whose basis is an institutional licence or unknown may be shared with that project's members for
 * internal reading, when the sharer also confirms that every member with access is an authorized user under the
 * institution's licence and that it permits sharing copies for internal research reading. The policy, the audience
 * and the ordinary confirmation still apply; a publisher's restriction and unpublished work are never affected. On this
 * path alone (R7-1-05), since before D-235 an unknown basis never published bytes and that kept unmarked drafts out:
 * work under review needs the institution's approval as unpublished work does, and for a paper whose public status no
 * person has confirmed the sharer confirms it, paper by paper.
 */

/** Internal Research Group Reading for this decision (D-235): the project's option and the sharer's confirmation. */
export interface InternalReading {
  /** The project's administrator turned the option on. */
  projectAllows: boolean;
  /** The sharer confirmed the members' authorization under the institution's licence (ADR 0063 §2). */
  confirmed: boolean;
  /**
   * The paper's publication status as the group's record of it says, and whether a person confirmed it: on the internal
   * path, work that is not known to be public needs the institution's approval (R7-1-05). Absent: not known.
   */
  status?: { status: PublicationStatus; confirmed: boolean };
  /** The sharer confirmed, for this paper, that it is published, accepted or a preprint (R7-1-05). */
  publicChecked?: boolean;
}

/** Statuses of work already public: a published, accepted or preprint paper, once a person confirmed it (R7-1-05). */
export const PUBLIC_STATUSES = ['published', 'accepted', 'preprint'] as const satisfies readonly PublicationStatus[];
const STATUSES: readonly string[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
/**
 * A paper's status as the group's record of it says (a `work` body, as a server or a folder holds it), and whether a
 * person confirmed that status (`statusConfirmed` naming it). Not the sharer's word: undefined when it says nothing.
 */
export function recordedStatus(work: unknown): InternalReading['status'] {
  if (typeof work !== 'object' || work === null) return undefined;
  const w = work as { status?: unknown; statusConfirmed?: { status?: unknown } | null };
  if (typeof w.status !== 'string' || !STATUSES.includes(w.status)) return undefined;
  return { status: w.status as PublicationStatus, confirmed: w.statusConfirmed?.status === w.status };
}

/** Whether a paper counts as public on the internal path: a public status a person confirmed. */
export const knownPublic = (s: InternalReading['status']): boolean => !!s && s.confirmed && (PUBLIC_STATUSES as readonly string[]).includes(s.status);

/** The bases that internal reading can carry (D-235). Everything else is decided as before. */
export const INTERNAL_READING_BASES = ['institutional-licence', 'unknown'] as const satisfies readonly RightsBasis[];

export interface RightsInput {
  basis: RightsBasis;
  licence: string;
  audience: 'selected' | 'group';
  /** The item is the group's own unpublished work. */
  unpublished: boolean;
  /** Institution approved storing unpublished work with this provider (A-04). */
  institutionApprovedExternalStore: boolean;
  /** The project administrator's file policy (D-46); absent means files are not allowed. */
  projectPolicy: FileSharingPolicy | undefined;
  /** The uploader confirmed that redistribution to this audience is permitted (D-46). */
  uploaderConfirmed: boolean;
  /** Where the file would be kept: the group's server (the default) or its shared folder (ADR 0062 §8.3). */
  store?: 'server' | 'folder';
  /** Absent, or the project's option off: decided exactly as before D-235. */
  internalReading?: InternalReading;
}

export type RightsOutcome =
  /** `reading: 'internal'` when the file is shared only for the project's internal reading (D-235). */
  | { share: 'file'; explanation: string; reading?: 'internal' }
  /** Everything else allows the file; the uploader has not confirmed yet. */
  | { share: 'needs-confirmation'; explanation: string }
  | { share: 'link-only'; explanation: string }
  | { share: 'blocked'; explanation: string };

// The arXiv non-exclusive licence lets arXiv distribute a paper; it gives readers
// no right to redistribute it, so it is not an open licence here (review P2-09).
const OPEN_LICENCE = /^(CC[ -]BY(?:[ -](?:SA|NC|ND|NC-SA|NC-ND))?(?: \d\.\d)?|CC0(?: 1\.0)?|public domain)$/i;

/** What the rights basis alone allows. */
function byBasis(input: RightsInput): { share: 'file' | 'link-only'; explanation: string } {
  switch (input.basis) {
    case 'open-licence':
      return OPEN_LICENCE.test(input.licence.trim())
        ? { share: 'file', explanation: `Shared under ${input.licence.trim()}. The licence travels with the file.` }
        : { share: 'link-only', explanation: 'The licence named is not a recognised open licence. Members get the source link.' };
    case 'own-work':
      return { share: 'file', explanation: 'The group’s own work. Shared with the chosen audience.' };
    case 'author-permission':
      return { share: 'file', explanation: 'Shared on the authors’ permission, recorded with the grant.' };
    case 'institutional-licence':
      // D-46: institutional subscription access alone is not a rights basis for redistribution.
      return { share: 'link-only', explanation: 'An institutional subscription lets each member read the paper through the institution; it does not permit passing the file on. Members get the source link and use their own access.' };
    case 'publisher-restricted':
      return { share: 'link-only', explanation: 'The publisher does not allow redistribution. Members open it from the source with their own access.' };
    case 'unknown':
      return { share: 'link-only', explanation: 'Rights are unknown, so the file is not uploaded. Members get metadata and the source link.' };
  }
}

export function decideFileSharing(input: RightsInput): RightsOutcome {
  if (input.unpublished && !input.institutionApprovedExternalStore) {
    return {
      share: 'blocked',
      explanation: input.store === 'folder'
        ? 'Unpublished work needs your institution’s approval before it is stored in the group’s shared folder at your storage provider. It stays on this computer.'
        : 'Unpublished work needs your institution’s approval before it is stored on the group server. It stays on this computer.',
    };
  }
  const internal = input.internalReading?.projectAllows === true && (INTERNAL_READING_BASES as readonly RightsBasis[]).includes(input.basis);
  const status = input.internalReading?.status;
  if (internal && (status?.status === 'under-review' || status?.status === 'unpublished') && !input.institutionApprovedExternalStore) {
    return {
      share: 'blocked',
      explanation: 'Work under review or unpublished is shared for internal reading only with your institution’s approval, as unpublished work is. Mark the approval, or share a link.',
    };
  }
  const basis = internal
    ? { share: 'file' as const, reading: 'internal' as const, explanation: 'Shared for this project’s internal research reading only, on your confirmation that its members are authorized users under your institution’s licence. It is not passed on outside the project.' }
    : byBasis(input);
  if (basis.share === 'link-only') return basis;
  const policy = input.projectPolicy ?? 'none';
  if (policy === 'none') {
    return { share: 'link-only', explanation: 'The project’s administrator has not allowed files to be shared in this project. Members get the source link.' };
  }
  if (policy === 'selected-members' && input.audience === 'group') {
    return { share: 'link-only', explanation: 'The project’s administrator allows files only in projects for selected members, and this project is open to the whole group. Members get the source link.' };
  }
  // On the internal path the question alone is said: the outcome's own words would read as if it were shared already.
  const lead = internal ? 'For internal reading in this project.' : basis.explanation;
  if (!input.uploaderConfirmed) {
    return { share: 'needs-confirmation', explanation: `${lead} Confirm that passing this file on to the project’s members is permitted.` };
  }
  if (internal && input.internalReading?.confirmed !== true) {
    return { share: 'needs-confirmation', explanation: `${lead} Confirm that every member who can open this project is an authorized user under your institution’s licence, and that it permits sharing copies for internal research reading.` };
  }
  if (internal && !knownPublic(status) && input.internalReading?.publicChecked !== true && !input.institutionApprovedExternalStore) {
    return { share: 'needs-confirmation', explanation: `${lead} Confirm that this paper is published, accepted or a preprint: nobody has confirmed its status yet.` };
  }
  return basis;
}
