import type { Id } from './types';

/**
 * What a group's server recorded about who may do what, and about its files (REQ-ACL-08, ADR 0024). The server decides
 * which entries a member is told; nothing here hides or reveals any.
 */
export const AUDIT_ACTIONS = [
  'create-workspace', 'invite', 'revoke-invitation', 'redeem-invitation', 'approve-member', 'set-role', 'remove-member', 'leave', 'refused-after-end',
  'create-project', 'set-project-access', 'admin-gives-self-sight', 'set-file-policy', 'set-online-only', 'set-ai-rule', 'share-file', 'withdraw-file-grant', 'open-file', 'restore-backup',
  'set-internal-reading',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
  seq: number;
  at: string;
  /** Who did it; null for the server itself, and for someone who is no member. */
  actor: { id: Id; name: string } | null;
  action: AuditAction;
  /** What it was about, by name: a member, a project or a file. Null when there is none, or its name is not known. */
  about: string | null;
  /** The project, for a file. */
  project: string | null;
  /** How it ended: `ok`, with details after colons, or why not. */
  outcome: string;
}

export interface GroupAuditView {
  entries: AuditEntry[];
  /** Where older entries go on, also when this part has none the member may know of; null at the beginning of the record. */
  next: number | null;
}

const ROLE: Record<string, string> = { owner: 'owner', admin: 'admin', researcher: 'researcher', contributor: 'contributor', viewer: 'viewer' };
const VISIBILITY: Record<string, string> = { private: 'its owner only', selected: 'selected members', group: 'everyone in the group' };
const FILES: Record<string, string> = { none: 'no files may be shared', 'selected-members': 'files may be shared while only selected members see it', 'any-audience': 'files may be shared' };

const AI: Record<string, string> = {
  disabled: 'no model reads its papers', 'local-only': 'only a model on a member’s own computer reads its papers', 'lab-only': 'an institution’s model may read its papers too',
  'cloud-confirm': 'a cloud service may read its papers, confirmed each time', 'cloud-allowed': 'a cloud service may read its papers',
};

/** An entry as a sentence. `you` is the reader's own membership. */
export function auditText(e: AuditEntry, you: Id | null = null): string {
  const who = e.actor ? (e.actor.id === you ? 'You' : e.actor.name || 'A member without a name') : null;
  const what = e.about ? `“${e.about}”` : null;
  const [state, first = '', second = ''] = e.outcome.split(':');
  const ok = state === 'ok';
  const project = e.project ? ` in “${e.project}”` : '';
  const file = what ?? 'a file';
  switch (e.action) {
    case 'create-workspace': return `${who ?? 'Someone'} created the group.`;
    case 'invite': return `${who ?? 'Someone'} made an invitation as ${ROLE[first] ?? 'member'}${second === 'bound' ? ', for one email address' : ', with approval'}.`;
    case 'revoke-invitation': return `${who ?? 'Someone'} withdrew an invitation.`;
    case 'redeem-invitation':
      return ok ? `${who ?? 'Someone'} joined${first === 'pending' ? ' and waited for approval' : ''}.` : `${who ?? 'Someone who is not a member'} tried an invitation that was not valid for them.`;
    case 'approve-member': return `${who ?? 'Someone'} approved ${e.about ?? 'a member'}.`;
    case 'set-role': return `${who ?? 'Someone'} changed the role of ${e.about ?? 'a member'} to ${ROLE[first] ?? 'another one'}.`;
    case 'remove-member': return `${who ?? 'Someone'} removed ${e.about ?? 'a member'} from the group.`;
    case 'leave': return `${who ?? 'Someone'} left the group.`;
    case 'refused-after-end': return `${e.about ?? 'A former member'} was refused: ${first === 'device' ? 'that computer was removed' : 'no longer a member'}.`;
    case 'create-project': return `${who ?? 'Someone'} created the project ${what ?? 'of an unknown name'}.`;
    case 'set-project-access': {
      const parts = e.outcome.split(':');
      const lost = parts.indexOf('reduced');
      const n = lost > 0 ? Number(parts[lost + 1]) : 0;
      return `${who ?? 'Someone'} changed who sees the project ${what ?? 'of an unknown name'}: ${VISIBILITY[first] ?? 'others'}${n > 0 ? `; ${n} ${n === 1 ? 'member' : 'members'} lost sight of it` : ''}${parts.includes('owner') ? '; it has a new owner' : ''}.`;
    }
    case 'admin-gives-self-sight': return `${who ?? 'Someone'} administers the group and gave themselves sight of the project ${what ?? 'of an unknown name'}.`;
    case 'set-file-policy': return `${who ?? 'Someone'} changed the project ${what ?? 'of an unknown name'}: ${FILES[first] ?? 'its rule for files'}.`;
    case 'set-online-only': return `${who ?? 'Someone'} changed the project ${what ?? 'of an unknown name'}: ${first === 'on' ? 'computers keep no copy of its files and shared words' : 'computers may keep copies'}.`;
    case 'set-ai-rule': return `${who ?? 'Someone'} changed the project ${what ?? 'of an unknown name'}: ${AI[first] ?? 'its rule for AI'}.`;
    case 'set-internal-reading': return `${who ?? 'Someone'} changed the project ${what ?? 'of an unknown name'}: ${first === 'on' ? 'files with an institutional licence or unknown rights may be shared for its internal reading' : 'no more files are shared for internal reading only'}.`;
    case 'share-file':
      if (!ok) return `${who ?? 'Someone'} tried to share the file ${file}; it was not shared.`;
      return first === 'internal'
        ? `${who ?? 'Someone'} shared the file ${file}${project} for internal reading, confirming that its members are authorized users under ${second === 'institutional-licence' ? 'the institution’s licence' : 'the institution’s licence (its rights were not known)'}.`
        : `${who ?? 'Someone'} shared the file ${file}${project}.`;
    case 'withdraw-file-grant': return `${who ?? 'Someone'} withdrew the file ${file}${project}.`;
    case 'open-file': return `${who ?? 'Someone'} got the file ${file} from the server.`;
    case 'restore-backup': return 'The server was restored from a backup.';
  }
}
