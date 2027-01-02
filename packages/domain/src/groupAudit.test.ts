import { AUDIT_ACTIONS, auditText, type AuditEntry } from './groupAudit';

const entry = (o: Partial<AuditEntry> & Pick<AuditEntry, 'action'>): AuditEntry => ({ seq: 1, at: '2026-12-19T10:00:00.000Z', actor: { id: 'm_ada', name: 'Ada' }, about: null, project: null, outcome: 'ok', ...o });

describe('an entry of a group’s record as a sentence', () => {
  it.each([
    [{ action: 'invite', outcome: 'ok:viewer:bound' }, 'Ada made an invitation as viewer, for one email address.'],
    [{ action: 'invite', outcome: 'ok:admin:approval' }, 'Ada made an invitation as admin, with approval.'],
    [{ action: 'redeem-invitation', outcome: 'ok:active' }, 'Ada joined.'],
    [{ action: 'redeem-invitation', outcome: 'ok:pending' }, 'Ada joined and waited for approval.'],
    [{ action: 'redeem-invitation', outcome: 'refused:used', actor: null }, 'Someone who is not a member tried an invitation that was not valid for them.'],
    [{ action: 'set-role', about: 'Ben', outcome: 'ok:contributor' }, 'Ada changed the role of Ben to contributor.'],
    [{ action: 'refused-after-end', about: 'Cyd', actor: null, outcome: 'refused:membership' }, 'Cyd was refused: no longer a member.'],
    [{ action: 'refused-after-end', about: 'Cyd', actor: null, outcome: 'refused:device:dev_1' }, 'Cyd was refused: that computer was removed.'],
    [{ action: 'set-project-access', about: 'Alpha', outcome: 'ok:selected' }, 'Ada changed who sees the project “Alpha”: selected members.'],
    [{ action: 'set-project-access', about: 'Alpha', outcome: 'ok:private:reduced:1:owner' }, 'Ada changed who sees the project “Alpha”: its owner only; 1 member lost sight of it; it has a new owner.'],
    [{ action: 'set-project-access', about: 'Alpha', outcome: 'ok:group:reduced:3' }, 'Ada changed who sees the project “Alpha”: everyone in the group; 3 members lost sight of it.'],
    [{ action: 'admin-gives-self-sight', about: 'Alpha' }, 'Ada administers the group and gave themselves sight of the project “Alpha”.'],
    [{ action: 'set-online-only', about: 'Alpha', outcome: 'ok:on' }, 'Ada changed the project “Alpha”: computers keep no copy of its files and shared words.'],
    [{ action: 'set-online-only', about: 'Alpha', outcome: 'ok:off' }, 'Ada changed the project “Alpha”: computers may keep copies.'],
    [{ action: 'set-ai-rule', about: 'Alpha', outcome: 'ok:disabled' }, 'Ada changed the project “Alpha”: no model reads its papers.'],
    [{ action: 'set-ai-rule', about: 'Alpha', outcome: 'ok:cloud-confirm' }, 'Ada changed the project “Alpha”: a cloud service may read its papers, confirmed each time.'],
    [{ action: 'set-ai-rule', about: 'Alpha', outcome: 'ok:later' }, 'Ada changed the project “Alpha”: its rule for AI.'],
    [{ action: 'share-file', about: 'a.pdf', project: 'Alpha', outcome: 'ok:p' }, 'Ada shared the file “a.pdf” in “Alpha”.'],
    [{ action: 'share-file', about: 'a.pdf', outcome: 'refused:policy' }, 'Ada tried to share the file “a.pdf”; it was not shared.'],
    [{ action: 'open-file', about: 'a.pdf' }, 'Ada got the file “a.pdf” from the server.'],
    // Internal Research Group Reading (D-235, R7-2-06): the option, and a share naming its basis.
    [{ action: 'set-internal-reading', about: 'Alpha', outcome: 'ok:on' }, 'Ada changed the project “Alpha”: files with an institutional licence or unknown rights may be shared for its internal reading.'],
    [{ action: 'set-internal-reading', about: 'Alpha', outcome: 'ok:off' }, 'Ada changed the project “Alpha”: no more files are shared for internal reading only.'],
    [{ action: 'share-file', about: 'a.pdf', project: 'Alpha', outcome: 'ok:internal:institutional-licence:p' }, 'Ada shared the file “a.pdf” in “Alpha” for internal reading, confirming that its members are authorized users under the institution’s licence.'],
    [{ action: 'share-file', about: 'a.pdf', project: 'Alpha', outcome: 'ok:internal:unknown:p' }, 'Ada shared the file “a.pdf” in “Alpha” for internal reading, confirming that its members are authorized users under the institution’s licence (its rights were not known).'],
  ] as [Parameters<typeof entry>[0], string][])('%j', (o, text) => expect(auditText(entry(o))).toBe(text));

  it('names the reader “You”, and has a sentence for every action also without names', () => {
    expect(auditText(entry({ action: 'leave' }), 'm_ada')).toBe('You left the group.');
    for (const action of AUDIT_ACTIONS) {
      expect(auditText(entry({ action, actor: null }))).toMatch(/^[A-Z].*\.$/);
      expect(auditText(entry({ action, actor: null, outcome: 'ok:unknown' }))).not.toMatch(/undefined|null/);
    }
  });
});
