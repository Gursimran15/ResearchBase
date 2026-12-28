import type { AiPrivacyMode, PublicationStatus } from '../types';
import { AI_MODES } from './privacy';
import { covers, grantParts, projectListed, whyServed, WITHOUT_GRANT, type AiGrant, type ServeFacts, type ServeProject } from './grants';

// The precedence of ADR 0057 (review R5-1-01): a grant is the person's confirmation and stands in for nothing else.
const at = '2026-12-27T00:00:00.000Z';
const grant = (target: AiGrant['target'], targetId: string, extra: Partial<AiGrant> = {}): AiGrant => ({ id: `g-${target}-${targetId}`, target, targetId, parts: ['details', 'abstract', 'text'], until: 'revoked', madeAt: at, ...extra });
const project = (rule: AiPrivacyMode, folders: string[] = ['f1']): ServeProject => ({ id: 'pr1', name: 'Mosses', rule, folders });
type State = 'public' | 'unknown' | 'unpublished' | 'published unconfirmed';
const stateOf = (s: State): Pick<ServeFacts['paper'], 'status' | 'statusConfirmed'> =>
  s === 'public' ? { status: 'published', statusConfirmed: { status: 'published', at } }
    : s === 'unpublished' ? { status: 'unpublished', statusConfirmed: { status: 'unpublished', at } }
      : s === 'published unconfirmed' ? { status: 'published' } : { status: 'unknown' };
const facts = (o: { mode?: AiPrivacyMode; aiOn?: boolean; own?: AiPrivacyMode; state?: State; projects?: ServeProject[]; grants?: AiGrant[]; group?: boolean; shared?: boolean; kept?: string | null }): ServeFacts => ({
  aiOn: o.aiOn ?? true, mode: o.mode ?? 'cloud-confirm',
  paper: { id: 'p1', ...stateOf(o.state ?? 'public'), ...(o.own ? { aiPolicy: o.own } : {}), ...(o.shared ? { importedFrom: 'shared' } : {}), group: o.group ?? false, keptOther: o.kept ?? null },
  projects: o.projects ?? [], grants: o.grants ?? [],
});

describe('whyServed: the cases that made Claude Desktop see nothing (D-137)', () => {
  it('a default library (AI on, cloud with confirmation, a default project, an unconfirmed paper) serves nothing without a grant, and says the first reason', () => {
    const w = whyServed(facts({ state: 'unknown', projects: [project('cloud-confirm')] }));
    expect(w.served).toBe(false);
    expect(w.refusal).toMatch(/Nobody has confirmed that this paper is public/);
    expect(w.action).toMatch(/Share this paper/);
  });
  it('a paper shared by itself, confirmed for its status, is served in that default library; its status is not changed', () => {
    const f = facts({ state: 'unknown', projects: [project('cloud-confirm')], grants: [grant('paper', 'p1', { confirmedFor: 'unknown' })] });
    const w = whyServed(f);
    expect(w.served).toBe(true);
    expect(w.parts).toEqual(['details', 'abstract', 'text']);
    expect(f.paper.status).toBe('unknown');
    expect(w.lines.map((l) => l.effect)).toEqual(['confirmed by a grant', 'confirmed by a grant', 'confirmed by a grant']);
  });
  it('a project grant serves its confirmed public papers, never an unconfirmed one', () => {
    expect(whyServed(facts({ projects: [project('cloud-confirm')], grants: [grant('project', 'pr1')] })).served).toBe(true);
    expect(whyServed(facts({ state: 'unknown', projects: [project('cloud-confirm')], grants: [grant('project', 'pr1')] })).served).toBe(false);
    expect(whyServed(facts({ state: 'unknown', projects: [project('cloud-confirm')], grants: [grant('folder', 'f1', { projectId: 'pr1' })] })).served).toBe(false);
  });
  it('a confirmation tied to a status is suspended when the status changes, and says so', () => {
    const w = whyServed(facts({ state: 'unpublished', grants: [grant('paper', 'p1', { confirmedFor: 'unknown' })] }));
    expect(w.served).toBe(false);
    expect(w.refusal).toMatch(/status has changed since/);
  });
  it('a folder grant confirms a project’s “cloud with confirmation” for the papers it holds, not for another folder', () => {
    expect(whyServed(facts({ projects: [project('cloud-confirm', ['f1', 'root'])], grants: [grant('folder', 'root', { projectId: 'pr1' })] })).served).toBe(true);
    expect(whyServed(facts({ projects: [project('cloud-confirm', ['f1'])], grants: [grant('folder', 'f2', { projectId: 'pr1' })] })).served).toBe(false);
  });
});

describe('whyServed: two grants on one paper (review R5-3-04)', () => {
  const kept = (o: Partial<AiGrant>) => grant('paper', 'p1', { id: 'kept', ...o });
  const session = (o: Partial<AiGrant>) => grant('paper', 'p1', { id: 'session', until: 'session', ...o });
  it('a stale kept grant does not hide a fresh one for this session, in either order; the parts are those of the grants that confirm', () => {
    for (const order of [[kept({ confirmedFor: 'unknown' }), session({ confirmedFor: 'preprint', parts: ['details', 'notes'] })], [session({ confirmedFor: 'preprint', parts: ['details', 'notes'] }), kept({ confirmedFor: 'unknown' })]]) {
      const w = whyServed({ ...facts({ state: 'unknown', grants: order }), paper: { ...facts({}).paper, status: 'preprint' } });
      expect(w.served).toBe(true);
      expect(w.parts).toEqual(['details', 'notes']);
    }
  });
  it('a grant made while the paper was public, then a confirmation of its new status, also serves', () => {
    const w = whyServed(facts({ state: 'unknown', grants: [kept({}), session({ confirmedFor: 'unknown' })] }));
    expect(w.served).toBe(true);
  });
  it('with only stale grants it says the sharing is suspended', () => {
    const w = whyServed(facts({ state: 'unknown', grants: [kept({ confirmedFor: 'published' }), session({})] }));
    expect(w.refusal).toMatch(/its status has changed since, so the sharing is suspended/);
  });
});

describe('whyServed: what a grant never overrides (review R5-1-01)', () => {
  const every = [grant('paper', 'p1', { confirmedFor: 'published' }), grant('project', 'pr1'), grant('folder', 'f1', { projectId: 'pr1' })];
  it('AI turned off, in either way', () => {
    expect(whyServed(facts({ aiOn: false, grants: every, mode: 'cloud-allowed' })).refusal).toMatch(/AI is turned off/);
    expect(whyServed(facts({ mode: 'disabled', grants: every })).served).toBe(false);
  });
  it('a group’s paper and a paper kept after a group’s access ended', () => {
    expect(whyServed(facts({ group: true, grants: every, mode: 'cloud-allowed' })).served).toBe(false);
    expect(whyServed(facts({ shared: true, own: 'cloud-allowed', grants: every, mode: 'cloud-allowed', projects: [project('cloud-allowed')] })).served).toBe(false);
  });
  it.each(['disabled', 'local-only', 'lab-only'] as const)('a paper’s own rule “%s”', (own) => {
    expect(whyServed(facts({ own, grants: every, mode: 'cloud-allowed', projects: [project('cloud-allowed')] })).served).toBe(false);
  });
  it.each(['disabled', 'local-only', 'lab-only'] as const)('a project’s rule “%s”, whatever grant', (rule) => {
    const w = whyServed(facts({ grants: every, mode: 'cloud-allowed', projects: [project(rule)] }));
    expect(w.served).toBe(false);
    expect(w.refusal).toContain('Mosses');
  });
  it('a title kept here for another reason (a project with searches off)', () => {
    expect(whyServed(facts({ grants: every, mode: 'cloud-allowed', kept: 'the project “Quiet” keeps its papers out of searches' })).served).toBe(false);
  });
  it('a paper’s own “cloud with confirmation” is confirmed only by a grant on that paper', () => {
    expect(whyServed(facts({ own: 'cloud-confirm', grants: [grant('project', 'pr1')], projects: [project('cloud-allowed')], mode: 'cloud-allowed' })).served).toBe(false);
    expect(whyServed(facts({ own: 'cloud-confirm', grants: [grant('paper', 'p1')], projects: [project('cloud-allowed')], mode: 'cloud-allowed' })).served).toBe(true);
  });
});

describe('whyServed over every mode × paper rule × status × project rule × grant (table)', () => {
  const states: State[] = ['public', 'unknown', 'unpublished', 'published unconfirmed'];
  const grants: Record<string, (s: PublicationStatus) => AiGrant[]> = {
    none: () => [],
    paper: (s) => [grant('paper', 'p1', { confirmedFor: s })],
    'paper, other status': () => [grant('paper', 'p1', { confirmedFor: 'preprint' })],
    project: () => [grant('project', 'pr1')],
    folder: () => [grant('folder', 'f1', { projectId: 'pr1' })],
    'other paper': () => [grant('paper', 'p2', { confirmedFor: 'unknown' })],
  };
  const strict = (m?: AiPrivacyMode) => m === 'disabled' || m === 'local-only' || m === 'lab-only';
  // The table of plan M1.2, written out again rule by rule as the oracle.
  function expected(mode: AiPrivacyMode, own: AiPrivacyMode | undefined, state: State, rule: AiPrivacyMode | undefined, g: AiGrant[]): boolean {
    const onPaper = g.find((x) => x.target === 'paper' && x.targetId === 'p1');
    const onProject = g.some((x) => x.target === 'project' && x.targetId === 'pr1');
    const onFolder = rule !== undefined && g.some((x) => x.target === 'folder' && x.targetId === 'f1');
    const any = !!onPaper || (rule !== undefined && (onProject || onFolder));
    if (mode === 'disabled' || strict(own) || strict(rule)) return false;
    if (own === 'cloud-confirm' && !onPaper) return false;
    const status = stateOf(state).status;
    if (state !== 'public' && onPaper?.confirmedFor !== status) return false;
    if (rule === 'cloud-confirm' && !onPaper && !onProject && !onFolder) return false;
    return mode === 'cloud-allowed' || any;
  }
  const modes = AI_MODES;
  const owns: (AiPrivacyMode | undefined)[] = [undefined, ...AI_MODES];
  const rules: (AiPrivacyMode | undefined)[] = [undefined, ...AI_MODES];
  let count = 0;
  it('agrees with the table in every case, and a refusal always says why', () => {
    for (const mode of modes) for (const own of owns) for (const state of states) for (const rule of rules) for (const [name, make] of Object.entries(grants)) {
      const g = make(stateOf(state).status);
      const w = whyServed(facts({ mode, own, state, projects: rule ? [project(rule)] : [], grants: g }));
      const want = expected(mode, own, state, rule, g);
      if (w.served !== want) throw new Error(`mode ${mode}, own ${own ?? 'none'}, ${state}, project ${rule ?? 'none'}, grant ${name}: served ${w.served}, expected ${want}`);
      if (!w.served) expect(w.refusal).toBeTruthy();
      else expect(w.parts).toContain('details');
      count++;
    }
    expect(count).toBe(5 * 6 * 4 * 6 * 6);
  });
});

describe('parts', () => {
  it('without a grant, where every rule allows a cloud, what rc.3 served; with grants, what they grant together', () => {
    expect(whyServed(facts({ mode: 'cloud-allowed' })).parts).toEqual([...WITHOUT_GRANT]);
    const two = [grant('project', 'pr1', { parts: ['details'] }), grant('folder', 'f1', { projectId: 'pr1', parts: ['details', 'notes'] })];
    expect(whyServed(facts({ mode: 'cloud-allowed', projects: [project('cloud-allowed')], grants: two })).parts).toEqual(['details', 'notes']);
  });
  it('a paper opened only by its own confirmation is read only as that grant allows', () => {
    const g = [grant('paper', 'p1', { confirmedFor: 'unknown', parts: ['details'] }), grant('project', 'pr1', { parts: ['details', 'text', 'notes'] })];
    expect(whyServed(facts({ state: 'unknown', projects: [project('cloud-confirm')], grants: g })).parts).toEqual(['details']);
  });
  it('a grant always carries the details, in a fixed order', () => {
    expect(grantParts(['notes', 'text'])).toEqual(['details', 'text', 'notes']);
    expect(grantParts(['nonsense' as never])).toEqual(['details']);
  });
});

describe('covers and projectListed', () => {
  it('a folder grant covers the papers of that folder and its subfolders in its own project only', () => {
    const p = [project('cloud-allowed', ['sub', 'top'])];
    expect(covers(grant('folder', 'top', { projectId: 'pr1' }), 'p1', p)).toBe(true);
    expect(covers(grant('folder', 'top', { projectId: 'pr2' }), 'p1', p)).toBe(false);
    expect(covers(grant('paper', 'p2'), 'p1', p)).toBe(false);
  });
  it('a project is named only where its rule and the mode say yes, or it is itself granted; never against a strict rule', () => {
    expect(projectListed(true, 'cloud-allowed', 'cloud-allowed', 'pr1', [])).toBe(true);
    expect(projectListed(true, 'cloud-confirm', 'cloud-allowed', 'pr1', [])).toBe(false);
    expect(projectListed(true, 'cloud-confirm', 'cloud-confirm', 'pr1', [grant('project', 'pr1')])).toBe(true);
    expect(projectListed(true, 'cloud-confirm', 'cloud-confirm', 'pr1', [grant('folder', 'f1', { projectId: 'pr1' })])).toBe(false);
    expect(projectListed(true, 'cloud-allowed', 'local-only', 'pr1', [grant('project', 'pr1')])).toBe(false);
    expect(projectListed(false, 'cloud-allowed', 'cloud-allowed', 'pr1', [grant('project', 'pr1')])).toBe(false);
  });
});
