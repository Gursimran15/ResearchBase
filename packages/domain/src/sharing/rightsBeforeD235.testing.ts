import type { FileSharingPolicy, RightsBasis } from '../types';

/**
 * Rights-aware decision for sharing a file with a project audience (P0-2, owner decision D-46).
 *
 * A file version is published only when all of these hold:
 *  - the rights basis permits redistribution (discoverability, a publisher copy or institutional subscription access
 *    is not permission to redistribute);
 *  - the project administrator's policy permits files for this project and audience;
 *  - the uploader confirms that redistribution is permitted.
 * Otherwise members get metadata and the source link; unknown rights never publish bytes.
 */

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
}

export type RightsOutcome =
  | { share: 'file'; explanation: string }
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

export function decideFileSharingBeforeD235(input: RightsInput): RightsOutcome {
  if (input.unpublished && !input.institutionApprovedExternalStore) {
    return {
      share: 'blocked',
      explanation: input.store === 'folder'
        ? 'Unpublished work needs your institution’s approval before it is stored in the group’s shared folder at your storage provider. It stays on this computer.'
        : 'Unpublished work needs your institution’s approval before it is stored on the group server. It stays on this computer.',
    };
  }
  const basis = byBasis(input);
  if (basis.share === 'link-only') return basis;
  const policy = input.projectPolicy ?? 'none';
  if (policy === 'none') {
    return { share: 'link-only', explanation: 'The project’s administrator has not allowed files to be shared in this project. Members get the source link.' };
  }
  if (policy === 'selected-members' && input.audience === 'group') {
    return { share: 'link-only', explanation: 'The project’s administrator allows files only in projects for selected members, and this project is open to the whole group. Members get the source link.' };
  }
  if (!input.uploaderConfirmed) {
    return { share: 'needs-confirmation', explanation: `${basis.explanation} Confirm that passing this file on to the project’s members is permitted.` };
  }
  return basis;
}
