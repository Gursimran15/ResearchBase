import { adminRights, type GroupAdminView, type GroupMember, type GroupProjectAccess } from './groupAdmin';
import type { Role } from './types';

const member = (id: string, role: Role, status: GroupMember['status'] = 'active'): GroupMember => ({ id, name: id, email: null, role, status });
const project = (over: Partial<GroupProjectAccess> = {}): GroupProjectAccess => ({
  id: 'p', name: 'Synthetic', ownerId: 'ada', visibility: 'group', role: 'viewer', canRead: true, ownerActive: true, selectedMemberIds: [], roleOverrides: {}, version: 1, filePolicy: 'none', onlineOnly: false, aiRule: 'local-only', internalReading: false, readingOffered: true, ...over,
});
const people = [member('ada', 'owner'), member('ben', 'admin'), member('cyd', 'researcher'), member('dee', 'viewer'), member('eve', 'researcher', 'pending'), member('fay', 'owner', 'pending')];
const as = (memberId: string, members = people) => adminRights({ workspaceId: 'w', memberId, members, invitations: null, projects: [] } satisfies GroupAdminView);

describe('what a member may do in a group', () => {
  it('an owner may do everything but leave the group without one', () => {
    const r = as('ada');
    expect(r.invite).toEqual(['owner', 'admin', 'researcher', 'contributor', 'viewer']);
    expect(r.roles('ben')).toEqual(['owner', 'researcher', 'contributor', 'viewer']);
    expect(r.approve('fay')).toBe(true);
    // The only active owner: an owner who waits for approval is none yet.
    expect(r.roles('ada')).toEqual([]);
    expect(r.remove('ada')).toMatchObject({ ok: false, code: 'last-owner' });
    const two = [...people, member('gil', 'owner')];
    expect(as('ada', two).roles('ada')).toContain('admin');
    expect(as('ada', two).remove('ada').ok).toBe(true);
  });

  it('an admin administers everyone but owners, and makes nobody one', () => {
    const r = as('ben');
    expect(r.invite).not.toContain('owner');
    expect(r.roles('cyd')).toEqual(['admin', 'contributor', 'viewer']);
    expect(r.roles('ada')).toEqual([]);
    expect(r.remove('ada').ok).toBe(false);
    expect(r.remove('cyd').ok).toBe(true);
    expect(r.approve('eve')).toBe(true);
    expect(r.approve('fay')).toBe(false);
  });

  it('others may only leave; a researcher also creates projects', () => {
    for (const id of ['cyd', 'dee']) {
      const r = as(id);
      expect(r.invite).toEqual([]);
      expect(r.roles(id)).toEqual([]);
      expect(r.approve('eve')).toBe(false);
      expect(r.remove('ben').ok).toBe(false);
      expect(r.remove(id).ok).toBe(true);
    }
    expect(as('cyd').createProject).toBe(true);
    expect(as('dee').createProject).toBe(false);
  });

  it('someone who waits for approval, or is not listed, may do nothing', () => {
    for (const id of ['eve', 'nobody']) {
      const r = as(id);
      expect(r.invite).toEqual([]);
      expect(r.createProject).toBe(false);
      expect(r.manage(project({ role: 'owner' }))).toBe(false);
      expect(r.remove('cyd').ok).toBe(false);
    }
  });

  it('a project is managed by its owner and admins, and by the group’s without seeing it', () => {
    expect(as('cyd').manage(project({ role: 'owner', ownerId: 'cyd' }))).toBe(true);
    expect(as('dee').manage(project({ role: 'admin' }))).toBe(true);
    expect(as('cyd').manage(project({ role: 'researcher' }))).toBe(false);
    expect(as('ben').manage(project({ role: null, canRead: false }))).toBe(true);
  });

  it('M25-04: a project is given away, and an invitation withdrawn, only where the server lets one', () => {
    // Its owner; the group's owners; the group's admins unless an owner of the group has it. Not an admin of the project only.
    const owned = (ownerId: string) => project({ ownerId, role: 'admin' });
    const may = (ownerId: string) => ['ada', 'ben', 'cyd', 'dee', 'eve'].filter((id) => as(id).giveAway(owned(ownerId)));
    expect(may('ada')).toEqual(['ada']);
    expect(may('cyd')).toEqual(['ada', 'ben', 'cyd']);
    // An owner who left, or who waits for approval, holds nothing against the admins.
    expect(may('gone')).toEqual(['ada', 'ben']);
    expect(may('fay')).toEqual(['ada', 'ben']);
    expect(['ada', 'ben', 'cyd', 'eve'].map((id) => [as(id).withdraw('owner'), as(id).withdraw('admin')])).toEqual([[true, true], [false, true], [false, false], [false, false]]);
  });
});
