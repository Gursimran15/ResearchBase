import { readAdmin, type Ask } from './groupAdmin';

/**
 * What the server answers about a group's members, as the desktop takes it (review R4-W5S2-04): a key member's computer
 * for owners and admins, and every name on one line, without what could make one name look like another.
 */
const ID = (s: string) => s.padEnd(22, 'x');
const answer = (members: unknown[]): Ask => async (_m, where) =>
  where.endsWith('/members') ? { members } : where.endsWith('/projects') ? { projects: [] } : { invitations: [] };

describe('the members of a group, as the server tells them', () => {
  it('a key member comes with its computer’s name; a provider member without one', async () => {
    const view = await readAdmin(answer([
      { id: ID('ada'), name: 'Ada', email: 'ada@example.org', role: 'owner', status: 'active', kind: 'provider' },
      { id: ID('ben'), name: 'Ben', email: null, role: 'researcher', status: 'pending', kind: 'key', checkReady: true, device: 'Ben’s laptop' },
      { id: ID('cyd'), name: 'Cyd', email: null, role: 'viewer', status: 'active', kind: 'key', device: null },
      { id: ID('dan'), name: 'Dan', email: null, role: 'viewer', status: 'active', kind: 'provider', device: 'not for a provider member' },
    ]), ID('ws'), ID('ada'));
    expect(view.members.map((m) => [m.name, m.device])).toEqual([['Ada', undefined], ['Ben', 'Ben’s laptop'], ['Cyd', null], ['Dan', undefined]]);
  });

  it('names and computers lose direction, invisible and control characters, on one line', async () => {
    const view = await readAdmin(answer([
      { id: ID('ada'), name: 'Ada', email: null, role: 'owner', status: 'active' },
      { id: ID('mal'), name: 'Ad\u200Ba\u202E', email: null, role: 'viewer', status: 'pending', kind: 'key', device: 'Lap\u202Etop\n\u2066two\u2069' },
    ]), ID('ws'), ID('ada'));
    expect(view.members[1]).toMatchObject({ name: 'Ada', device: 'Laptop two' });
  });

  it('keeps the joiners that Persian and Indic names need (review R4-W5S2b-03)', async () => {
    const view = await readAdmin(answer([
      { id: ID('ada'), name: 'Ada', email: null, role: 'owner', status: 'active' },
      { id: ID('nim'), name: 'نیم\u200Cفاصله', email: null, role: 'viewer', status: 'active', kind: 'key', device: 'क्\u200Dष\u200B' },
    ]), ID('ws'), ID('ada'));
    expect(view.members[1]).toMatchObject({ name: 'نیم\u200Cفاصله', device: 'क्\u200Dष' });
  });
});
