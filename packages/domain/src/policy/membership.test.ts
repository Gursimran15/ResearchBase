import { toB64url, utf8 } from '../keyAccounts';
import type { Role } from '../types';
import {
  canAdministerProjects, canApprove, canChangeRole, canCreateProject, canInvite, canRemove, lostAccess, formatInvitation, invitationExpiry, invitationLink, joinableOrigin, parseInvitation, readInvitationInput, redeemDecision,
  INVITATION_MAX_DAYS, type Invitation, type WorkspaceMember,
} from './membership';

/** Membership rules for group workspaces (REQ-ACL-02, REQ-ACL-03, TC-ACL-01, TC-ACL-04). */
const m = (id: string, role: Role, status: WorkspaceMember['status'] = 'active'): WorkspaceMember => ({ id, role, status });
const team = [m('own', 'owner'), m('adm', 'admin'), m('res', 'researcher'), m('con', 'contributor'), m('vie', 'viewer'), m('pen', 'researcher', 'pending'), m('gone', 'admin', 'removed')];
const code = (d: { ok: boolean; code?: string }) => (d.ok ? 'ok' : d.code);

describe('inviting and approving', () => {
  it('lets owners invite any role and admins any role but owner; nobody else, and no removed or pending member', () => {
    for (const role of ['owner', 'admin', 'researcher', 'contributor', 'viewer'] as Role[]) {
      expect([role, code(canInvite(team[0], role))]).toEqual([role, 'ok']);
      expect([role, code(canInvite(team[1], role))]).toEqual([role, role === 'owner' ? 'forbidden' : 'ok']);
      for (const x of team.slice(2, 5)) expect(code(canInvite(x, role))).toBe('forbidden');
    }
    expect(code(canInvite(team.find((x) => x.id === 'gone'), 'viewer'))).toBe('not-found');
    expect(code(canInvite(team.find((x) => x.id === 'pen'), 'viewer'))).toBe('not-found');
    expect(code(canInvite(undefined, 'viewer'))).toBe('not-found');
  });

  it('approves only a pending member, by someone who could have invited them', () => {
    const pendingOwner = m('po', 'owner', 'pending');
    expect(code(canApprove(team[1], team[5]))).toBe('ok');
    expect(code(canApprove(team[1], pendingOwner))).toBe('forbidden');
    expect(code(canApprove(team[0], pendingOwner))).toBe('ok');
    expect(code(canApprove(team[2], team[5]))).toBe('forbidden');
    expect(code(canApprove(team[1], team[2]))).toBe('not-found');
  });
});

describe('roles and removal', () => {
  it('protects the last owner from demotion, removal and leaving, and allows it once there is a second owner', () => {
    expect(canChangeRole(team, 'own', 'own', 'admin')).toEqual({ ok: false, code: 'last-owner', message: expect.stringMatching(/needs an owner/) });
    expect(code(canRemove(team, 'own', 'own'))).toBe('last-owner');
    // A removed or pending owner does not count.
    const withGhost = [...team, m('ghost', 'owner', 'removed'), m('late', 'owner', 'pending')];
    expect(code(canRemove(withGhost, 'own', 'own'))).toBe('last-owner');
    const two = [...team, m('own2', 'owner')];
    expect(code(canChangeRole(two, 'own', 'own', 'admin'))).toBe('ok');
    expect(code(canRemove(two, 'own2', 'own'))).toBe('ok');
    expect(code(canRemove(two, 'own', 'own'))).toBe('ok');
  });

  it('keeps owners out of an admin’s reach', () => {
    const two = [...team, m('own2', 'owner')];
    expect(code(canChangeRole(two, 'adm', 'own', 'admin'))).toBe('forbidden');
    expect(code(canChangeRole(two, 'adm', 'res', 'owner'))).toBe('forbidden');
    expect(code(canChangeRole(two, 'adm', 'adm', 'owner'))).toBe('forbidden');
    expect(code(canRemove(two, 'adm', 'own'))).toBe('forbidden');
    expect(code(canChangeRole(two, 'adm', 'res', 'admin'))).toBe('ok');
    expect(code(canRemove(two, 'adm', 'con'))).toBe('ok');
    expect(code(canChangeRole(two, 'own', 'res', 'owner'))).toBe('ok');
  });

  it('lets anyone leave, and nobody without administration change or remove others', () => {
    for (const id of ['res', 'con', 'vie', 'adm']) expect([id, code(canRemove(team, id, id))]).toEqual([id, 'ok']);
    expect(code(canRemove(team, 'res', 'con'))).toBe('forbidden');
    expect(code(canChangeRole(team, 'res', 'con', 'viewer'))).toBe('forbidden');
    expect(code(canChangeRole(team, 'res', 'res', 'admin'))).toBe('forbidden');
    // A pending member may be removed (declined) by an admin; a removed one is not found.
    expect(code(canRemove(team, 'adm', 'pen'))).toBe('ok');
    expect(code(canRemove(team, 'adm', 'gone'))).toBe('not-found');
    expect(code(canChangeRole(team, 'own', 'pen', 'viewer'))).toBe('not-found');
    expect(code(canChangeRole(team, 'gone', 'res', 'viewer'))).toBe('not-found');
  });
});

describe('redeeming an invitation', () => {
  const base: Invitation = { id: 'i1', workspaceId: 'w1', role: 'researcher', createdAt: '2026-12-18T10:00:00.000Z', expiresAt: '2026-12-25T10:00:00.000Z', consumedAt: null, revokedAt: null, boundTo: { issuer: 'https://idp.example.org', email: 'Ada@Example.org' } };
  const ada = { issuer: 'https://idp.example.org', email: 'ada@example.org', emailVerified: true };
  const now = '2026-12-19T10:00:00.000Z';

  it('accepts the bound identity, email compared without case, and makes the member active', () => {
    expect(redeemDecision(base, ada, now, undefined)).toEqual({ ok: true, status: 'active' });
    expect(redeemDecision(base, ada, now, m('x', 'viewer', 'removed'))).toEqual({ ok: true, status: 'active' });
  });

  it('refuses another account of the provider, the same email under another issuer, and an unverified email (TC-ACL-04)', () => {
    for (const who of [
      { ...ada, email: 'ben@example.org' },
      { ...ada, issuer: 'https://other-idp.example.org' },
      { ...ada, emailVerified: false },
      { ...ada, email: null },
    ]) expect(code(redeemDecision(base, who, now, undefined))).toBe('identity');
  });

  it('makes an unbound invitation pending approval, for any identity', () => {
    expect(redeemDecision({ ...base, boundTo: null }, { issuer: 'https://x.example', email: null, emailVerified: false }, now, undefined)).toEqual({ ok: true, status: 'pending' });
  });

  it('refuses a used, expired or revoked invitation and a current member; a revoked one looks unknown', () => {
    expect(code(redeemDecision({ ...base, consumedAt: now }, ada, now, undefined))).toBe('used');
    expect(code(redeemDecision(base, ada, base.expiresAt, undefined))).toBe('expired');
    expect(code(redeemDecision({ ...base, revokedAt: now }, ada, now, undefined))).toBe('not-found');
    expect(code(redeemDecision(undefined, ada, now, undefined))).toBe('not-found');
    expect(code(redeemDecision(base, ada, now, m('x', 'viewer')))).toBe('already-member');
    expect(code(redeemDecision(base, ada, now, m('x', 'viewer', 'pending')))).toBe('already-member');
  });

  it('expires within a week at most', () => {
    expect(invitationExpiry('2026-12-18T10:00:00.000Z', 7)).toBe('2026-12-25T10:00:00.000Z');
    expect(invitationExpiry('2026-12-18T10:00:00.000Z', 1)).toBe('2026-12-19T10:00:00.000Z');
    for (const d of [0, INVITATION_MAX_DAYS + 1, 1.5, -1, Number.NaN]) expect(invitationExpiry('2026-12-18T10:00:00.000Z', d)).toBeNull();
    expect(invitationExpiry('not a date', 3)).toBeNull();
  });
});

describe('the invitation’s text', () => {
  const key = 'A'.repeat(43);
  const secret = `${'b'.repeat(42)}w`;
  it('carries the origin and the server key, and reads back', () => {
    for (const origin of ['https://rb.example.org', 'https://rb.example.org:8443', 'http://127.0.0.1:8787', 'http://[::1]:9000', 'http://localhost']) {
      const t = formatInvitation({ origin, serverKey: key, secret });
      expect(parseInvitation(`  ${t}\n`)).toEqual({ origin, serverKey: key, secret });
    }
  });

  it('refuses plain HTTP elsewhere than this computer, paths, users, upper case, default ports and malformed parts', () => {
    for (const origin of ['http://rb.example.org', 'https://rb.example.org/path', 'https://user@rb.example.org', 'ftp://rb.example.org', 'https://RB.example.org', 'https://rb.example.org:443', 'http://127.0.0.1:80', 'https://rb.example.org:65536', 'https://rb.example.org:0', 'https://-rb.example.org', 'https://rb..example.org', 'not a url']) {
      expect([origin, joinableOrigin(origin), parseInvitation(formatInvitation({ origin, serverKey: key, secret }))]).toEqual([origin, false, null]);
    }
    const good = formatInvitation({ origin: 'https://rb.example.org', serverKey: key, secret });
    // The last character of 32 bytes in base64url carries only four bits: 'b' is not one of them.
    for (const bad of [good.replace('invite/1', 'invite/2'), `${good}#x`, good.replace(key, 'A'.repeat(42)), good.replace(secret, `${secret}=`), good.replace(secret, 'b'.repeat(43)), good.slice(0, -1), 'x'.repeat(2000), '']) {
      expect(parseInvitation(bad)).toBeNull();
    }
  });

  it('as a link: made from the text, read back as a link, percent-encoded, or as the text (ADR 0052 §2, review R4-W5S2-02)', () => {
    for (const origin of ['https://rb.example.org', 'https://rb.example.org:8443', 'http://127.0.0.1:8787']) {
      const x = { origin, serverKey: key, secret };
      const link = invitationLink(x);
      expect(link.startsWith(`${origin}/join#rbi1.`)).toBe(true);
      // Its fragment holds no '#' and no '://': nothing a browser would read as another address.
      const fragment = link.slice(link.indexOf('#') + 1);
      expect(fragment).toMatch(/^rbi1\.[A-Za-z0-9_-]+$/);
      expect(parseInvitation(`  ${link}\n`)).toEqual(x);
      expect(parseInvitation(encodeURIComponent(link))).toEqual(x);
      expect(parseInvitation(link.replace('#', '%23'))).toEqual(x);
      expect(parseInvitation(formatInvitation(x))).toEqual(x);
    }
  });

  it('refuses a link whose address is not the invitation’s own, and what is not a link of one', () => {
    const x = { origin: 'https://rb.example.org', serverKey: key, secret };
    const link = invitationLink(x);
    const elsewhere = link.replace('https://rb.example.org', 'https://another.example.org');
    expect(readInvitationInput(elsewhere)).toBe('address-differs');
    expect(parseInvitation(elsewhere)).toBeNull();
    const payload = link.slice(link.indexOf('rbi1.') + 5);
    for (const bad of [
      link.replace('/join#', '/joins#'), link.replace('rbi1.', 'rbi2.'), `${link}#more`, `${link}=`, link.replace(payload, payload.slice(0, -4)),
      `https://rb.example.org/join#rbi1.${'QUJD'.repeat(10)}`, '/join#rbi1.' + payload, `${link.slice(0, link.indexOf('/join'))}%ZZ/join#rbi1.${payload}`,
      `https://rb.example.org/join#rbi1.${toB64url(utf8('researchbase-invite/1#https://rb.example.org#x#y'))}`, 'x'.repeat(2001),
    ]) expect([bad.slice(0, 60), parseInvitation(bad)]).toEqual([bad.slice(0, 60), null]);
    // An origin the text itself refuses stays refused in a link.
    expect(parseInvitation(invitationLink({ ...x, origin: 'http://rb.example.org' }))).toBeNull();
  });

  it('reads a link as mail and chat pass it on: in angle brackets or quotes, with a full stop after it, with a query added to the page (review R4-W5S2b-03)', () => {
    const x = { origin: 'https://rb.example.org', serverKey: key, secret };
    const link = invitationLink(x);
    for (const passed of [`<${link}>`, `"${link}".`, `“${link}”,`, `(${link})`, link.replace('/join#', '/join?utm_source=mail&x=1#')]) {
      expect([passed.slice(0, 30), readInvitationInput(passed)]).toEqual([passed.slice(0, 30), x]);
    }
    // Still refused when what is inside names another address.
    expect(readInvitationInput(`<${link.replace('https://rb.example.org', 'https://another.example.org')}>`)).toBe('address-differs');
  });
});

describe('projects', () => {
  it('lets owners, admins and researchers create projects', () => {
    expect(team.map((x) => [x.id, code(canCreateProject(x))])).toEqual([['own', 'ok'], ['adm', 'ok'], ['res', 'ok'], ['con', 'forbidden'], ['vie', 'forbidden'], ['pen', 'not-found'], ['gone', 'not-found']]);
  });

  it('names who lost sight of a project', () => {
    expect(lostAccess(new Set(['a', 'b', 'c']), new Set(['b', 'd']))).toEqual(['a', 'c']);
    expect(lostAccess(new Set(['a']), new Set(['a', 'b']))).toEqual([]);
  });
});

describe('answers to review M16', () => {
  it('checks the actor before the target, so someone without authority learns nothing about it (M16-10)', () => {
    for (const actor of ['res', 'con', 'vie']) {
      expect(code(canApprove(team.find((x) => x.id === actor), undefined))).toBe('forbidden');
      expect(code(canApprove(team.find((x) => x.id === actor), team.find((x) => x.id === 'pen')))).toBe('forbidden');
      expect(code(canRemove(team, actor, 'no-such-member'))).toBe('forbidden');
      expect(code(canRemove(team, actor, 'pen'))).toBe('forbidden');
      expect(code(canChangeRole(team, actor, 'no-such-member', 'viewer'))).toBe('forbidden');
    }
    // Leaving needs no authority.
    expect(code(canRemove(team, 'vie', 'vie'))).toBe('ok');
    // An administrator is told what does not exist as before.
    expect(code(canApprove(team[1], undefined))).toBe('not-found');
  });

  it('lets workspace owners and admins administer projects, and nobody else (M16-06)', () => {
    expect(team.slice(0, 5).map((x) => code(canAdministerProjects(x)))).toEqual(['ok', 'ok', 'forbidden', 'forbidden', 'forbidden']);
    expect(code(canAdministerProjects(team.find((x) => x.id === 'gone')))).toBe('not-found');
  });
});
