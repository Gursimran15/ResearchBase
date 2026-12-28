/**
 * Synthetic demonstration world. Every person, group, project and paper here
 * is fictional. Nothing is fetched or uploaded anywhere.
 */
import type {
  ActivityEvent,
  AuditEntry,
  Collection,
  Discussion,
  FileGrant,
  Idea,
  Invitation,
  Member,
  Membership,
  Nugget,
  OpenProblem,
  Project,
  ReadingSession,
  Tag,
  WikiPage,
  Work,
  Workspace,
} from '@researchbase/domain/types';

export const NOW = '2026-12-17T09:30:00.000Z';
const d = (daysAgo: number, h = 10) => new Date(Date.parse(NOW) - daysAgo * 86_400_000 + (h - 10) * 3_600_000).toISOString();

export const LAB_ID = 'ws-lab';
export const PERSONAL_IDS: Record<string, string> = {
  'm-ada': 'ws-personal-ada',
  'm-ben': 'ws-personal-ben',
  'm-chandra': 'ws-personal-chandra',
};

export const LAB: Workspace = { id: LAB_ID, name: 'Synthetic Systems Lab', kind: 'group', authority: 'group-server', revocationEpoch: 1 };

export function personalWorkspace(memberId: string): Workspace {
  return { id: PERSONAL_IDS[memberId] ?? `ws-personal-${memberId}`, name: 'Personal', kind: 'personal', authority: 'this-device', revocationEpoch: 0 };
}

export const MEMBERS: Member[] = [
  {
    id: 'm-ada', name: 'Ada Varga', initials: 'AV', role: 'researcher', email: 'ada@lab.example', status: 'active',
    devices: [{ id: 'dev-ada-laptop', label: 'Ada’s laptop', state: 'active', lastSeen: d(0) }, { id: 'dev-ada-desk', label: 'Office desktop', state: 'active', lastSeen: d(2) }],
  },
  {
    id: 'm-ben', name: 'Ben Osei', initials: 'BO', role: 'contributor', email: 'ben@lab.example', status: 'active',
    devices: [{ id: 'dev-ben-laptop', label: 'Ben’s new laptop', state: 'active', lastSeen: d(0) }],
  },
  {
    id: 'm-chandra', name: 'Chandra Iyer', initials: 'CI', role: 'owner', email: 'chandra@lab.example', status: 'active',
    devices: [{ id: 'dev-chandra-laptop', label: 'Chandra’s laptop', state: 'active', lastSeen: d(0) }],
  },
  {
    id: 'm-eli', name: 'Eli Brandt', initials: 'EB', role: 'researcher', email: 'eli@lab.example', status: 'active',
    devices: [{ id: 'dev-eli-laptop', label: 'Eli’s laptop', state: 'active', lastSeen: d(1) }, { id: 'dev-eli-old', label: 'Old tablet', state: 'lost', lastSeen: d(40) }],
  },
  {
    id: 'm-dana', name: 'Dana Kowal', initials: 'DK', role: 'viewer', email: 'dana@partner-university.example', status: 'active',
    devices: [{ id: 'dev-dana', label: 'Dana’s workstation', state: 'active', lastSeen: d(3) }],
  },
];

/** Personas the demo can switch between, each standing for a person on their own device. */
export const PERSONAS = [
  { memberId: 'm-ada', deviceId: 'dev-ada-laptop', summary: 'Researcher. Owns the caching project; has a full personal library.' },
  { memberId: 'm-ben', deviceId: 'dev-ben-laptop', summary: 'New contributor. Empty library on a new laptop; sees only what is shared with him.' },
  { memberId: 'm-chandra', deviceId: 'dev-chandra-laptop', summary: 'Workspace owner. Manages members, roles, devices and grants.' },
] as const;

export const WORKSPACE_MEMBERS: Record<string, string[]> = {
  'm-ada': [LAB_ID],
  'm-ben': [LAB_ID],
  'm-chandra': [LAB_ID],
  'm-eli': [LAB_ID],
  'm-dana': [LAB_ID],
};

export const PROJECTS: Project[] = [
  {
    id: 'p-cache', workspaceId: LAB_ID, name: 'Adaptive Edge Caching', color: '#2f6f9f',
    description: 'Admission and eviction policies for edge caches under bursty, heavy-tailed workloads.',
    goal: 'Decide whether learned admission is worth its operational cost for a mid-size CDN, and write the related-work chapter.',
    ownerId: 'm-ada', visibility: 'group', selectedMemberIds: [], roleOverrides: { 'm-dana': 'viewer' }, aiPolicy: 'local-only', onlineOnly: false, fileSharing: 'any-audience', createdAt: d(120),
  },
  {
    id: 'p-routing', workspaceId: LAB_ID, name: 'Interdomain Routing Security', color: '#7a4fa0',
    description: 'Deployment and measurement of route-origin validation and path security.',
    goal: 'Survey deployment evidence since 2020 and identify measurement gaps.',
    ownerId: 'm-chandra', visibility: 'group', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'cloud-confirm', onlineOnly: false, fileSharing: 'any-audience', createdAt: d(200),
  },
  {
    id: 'p-grant', workspaceId: LAB_ID, name: 'Proposal: cache-aware routing (2027)', color: '#a0522d',
    description: 'Grant proposal in preparation. Restricted to the proposal team.',
    goal: 'Submit the proposal draft by March.',
    ownerId: 'm-chandra', visibility: 'selected', selectedMemberIds: ['m-ada', 'm-chandra'], roleOverrides: {}, aiPolicy: 'local-only', onlineOnly: true, fileSharing: 'selected-members', createdAt: d(30),
  },
];

export const PERSONAL_PROJECTS: Project[] = [
  {
    id: 'p-thesis', workspaceId: 'ws-personal-ada', name: 'Thesis, chapter 3', color: '#3d7a4f',
    description: 'Related work and positioning for the admission-control chapter.',
    goal: 'A complete related-work section with a comparison table.',
    ownerId: 'm-ada', visibility: 'private', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'local-only', onlineOnly: false, createdAt: d(300),
  },
];

export const COLLECTIONS: Collection[] = [
  { id: 'c-cache-found', projectId: 'p-cache', parentId: null, name: 'Foundations', restrictedTo: null },
  { id: 'c-cache-methods', projectId: 'p-cache', parentId: null, name: 'Methods', restrictedTo: null },
  { id: 'c-cache-learned', projectId: 'p-cache', parentId: 'c-cache-methods', name: 'Learned policies', restrictedTo: null },
  { id: 'c-cache-eval', projectId: 'p-cache', parentId: null, name: 'Evaluation and traces', restrictedTo: null },
  { id: 'c-cache-rg', projectId: 'p-cache', parentId: null, name: 'Reading group', restrictedTo: null },
  { id: 'c-cache-drafts', projectId: 'p-cache', parentId: null, name: 'Reviewer drafts (restricted)', restrictedTo: ['m-ada', 'm-chandra'] },
  { id: 'c-rt-rpki', projectId: 'p-routing', parentId: null, name: 'Origin validation', restrictedTo: null },
  { id: 'c-rt-measure', projectId: 'p-routing', parentId: null, name: 'Measurements', restrictedTo: null },
  { id: 'c-grant-bg', projectId: 'p-grant', parentId: null, name: 'Background', restrictedTo: null },
  { id: 'c-th-related', projectId: 'p-thesis', parentId: null, name: 'Related work', restrictedTo: null },
  { id: 'c-th-later', projectId: 'p-thesis', parentId: null, name: 'To read', restrictedTo: null },
];

/** Place works by topic; a few explicit placements show multi-project membership. */
export function placeWorks(works: Work[]): Membership[] {
  const out: Membership[] = [];
  const add = (workId: string, projectId: string, collectionId: string | null, addedBy = 'm-ada', at = d(60)) =>
    out.push({ workId, projectId, collectionId, addedBy, addedAt: at });
  for (const w of works) {
    if (w.workspaceId === 'ws-personal-ada') {
      add(w.id, 'p-thesis', w.id === 'wp-lattice' ? 'c-th-related' : out.filter((m) => m.projectId === 'p-thesis').length % 2 ? 'c-th-later' : 'c-th-related', 'm-ada', w.addedAt);
      continue;
    }
    if (w.workspaceId !== LAB_ID) continue;
    const t = new Set(w.topics);
    if (w.status === 'unpublished') {
      add(w.id, 'p-cache', 'c-cache-drafts', w.addedBy, w.addedAt);
    } else if (t.has('routing') || t.has('rpki') || t.has('bgp') || t.has('security')) {
      add(w.id, 'p-routing', t.has('rpki') ? 'c-rt-rpki' : 'c-rt-measure', w.addedBy, w.addedAt);
    } else if (t.has('learned-policies')) {
      add(w.id, 'p-cache', 'c-cache-learned', w.addedBy, w.addedAt);
    } else if (t.has('measurement') || t.has('cdn')) {
      add(w.id, 'p-cache', 'c-cache-eval', w.addedBy, w.addedAt);
    } else if (t.has('consistent-hashing') || t.has('queueing') || t.has('workload-modeling')) {
      add(w.id, 'p-cache', 'c-cache-found', w.addedBy, w.addedAt);
    } else {
      add(w.id, 'p-cache', 'c-cache-methods', w.addedBy, w.addedAt);
    }
  }
  // One paper in two projects, with separate grants and discussions (REQ-WS-03).
  if (works.some((w) => w.id === 'w-lattice')) add('w-lattice', 'p-grant', 'c-grant-bg', 'm-chandra', d(20));
  if (works.some((w) => w.id === 'w-rov')) add('w-rov', 'p-grant', 'c-grant-bg', 'm-chandra', d(20));
  if (works.some((w) => w.id === 'w-lattice')) add('w-lattice', 'p-cache', 'c-cache-rg', 'm-ada', d(10));
  return out;
}

export function initialGrants(versionIds: string[]): FileGrant[] {
  const has = (v: string) => versionIds.includes(v);
  const g: FileGrant[] = [];
  const mk = (id: string, versionId: string, projectId: string, rightsBasis: FileGrant['rightsBasis'], licence: string, state: FileGrant['state'], note = '') => {
    if (has(versionId)) g.push({ id, versionId, projectId, rightsBasis, licence, state, approvedBy: 'm-ada', approvedAt: d(14), note });
  };
  mk('g-lat2-cache', 'v-lattice-2', 'p-cache', 'open-licence', 'CC BY 4.0', 'shared', 'Camera-ready under CC BY.');
  mk('g-lat1-cache', 'v-lattice-1', 'p-cache', 'open-licence', 'CC BY 4.0', 'shared', 'Submitted version, kept for anchors made on it.');
  mk('g-latsup-cache', 'v-lattice-sup', 'p-cache', 'own-work', 'Artifact by the authors, shared with permission', 'shared');
  mk('g-lat2-grant', 'v-lattice-2', 'p-grant', 'open-licence', 'CC BY 4.0', 'shared');
  mk('g-hash-cache', 'v-hashring-1', 'p-cache', 'author-permission', 'Author permission, e-mail on file', 'shared');
  mk('g-cdn-cache', 'v-cdnmeasure-1', 'p-cache', 'publisher-restricted', 'Publisher copyright', 'link-only', 'Members open it from the publisher.');
  mk('g-rov-routing', 'v-rov-1', 'p-routing', 'open-licence', 'CC BY-SA 4.0', 'shared');
  return g;
}

export const TAGS: Tag[] = [
  { id: 't-core', name: 'core' },
  { id: 't-baseline', name: 'baseline' },
  { id: 't-trace', name: 'has-trace' },
  { id: 't-cite', name: 'cite-in-ch3' },
];

const wiki = (id: string, title: string, body: string, tags: string[], by: string, daysAgo: number, audience: WikiPage['audience'], workspaceId = LAB_ID, parentId: string | null = null): WikiPage => ({
  id, workspaceId, title, body, tags, parentId, audience, updatedAt: d(daysAgo), updatedBy: by, serverVersion: workspaceId === LAB_ID ? 3 : 0,
  history: [
    { at: d(daysAgo + 9), authorId: by, body: body.split('\n').slice(0, 3).join('\n') },
    { at: d(daysAgo + 4), authorId: by, body: body.split('\n').slice(0, 6).join('\n') },
  ],
});

const shared = (projectId: string) => ({ kind: 'project' as const, projectId });

export const WIKI: WikiPage[] = [
  wiki('wk-admission', 'Cache admission control', `# Cache admission control

Admission decides **whether** an object enters the cache at all; eviction decides what leaves. Under one-hit-wonder heavy traffic, admission matters more than eviction (see [[One-hit wonders]]).

## Approaches
- Frequency sketches gate admission on estimated popularity ([[Count-min sketch]]).
- Learned admission, e.g. ![[paper:w-lattice]], scores each miss with a small model.
- Size-aware admission penalizes large objects: $$p(\\text{admit}) = e^{-s/c}$$

## Open questions
- How stable are learned policies when the workload shifts? See [[Workload drift]].
- What is the operational cost of retraining at the edge?

Related: [[Byte hit ratio vs object hit ratio]], [[Reading group: December]].
`, ['concept', 'caching'], 'm-ada', 2, shared('p-cache')),
  wiki('wk-onehit', 'One-hit wonders', `# One-hit wonders

Objects requested exactly once in a trace window. In CDN traces they can be a large share of distinct objects, so admitting them wastes space.

Measured share in the synthetic traces we use: between 38% and 61% of distinct objects.

See also [[Cache admission control]].
`, ['concept'], 'm-ben', 6, shared('p-cache')),
  wiki('wk-cms', 'Count-min sketch', `# Count-min sketch

A compact frequency estimator: $d$ hash rows of width $w$; estimates never undercount. Used to gate admission by approximate popularity.

Error bound: with $w = \\lceil e/\\varepsilon \\rceil$ and $d = \\lceil \\ln(1/\\delta) \\rceil$ the overestimate is at most $\\varepsilon N$ with probability $1-\\delta$.
`, ['concept', 'data-structure'], 'm-eli', 15, shared('p-cache')),
  wiki('wk-drift', 'Workload drift', `# Workload drift

Changes in request popularity over time. Learned admission assumes popularity is roughly stationary over short windows; this page collects evidence for and against that assumption.

- Diurnal shifts are predictable; flash crowds are not.
- TODO: compare drift in the three synthetic traces.

Linked from [[Cache admission control]].
`, ['concept', 'open'], 'm-ada', 4, shared('p-cache')),
  wiki('wk-bhr', 'Byte hit ratio vs object hit ratio', `# Byte hit ratio vs object hit ratio

Object hit ratio counts requests; byte hit ratio counts bytes. A policy that favours small objects raises the first and can lower the second. Always report both.
`, ['concept', 'metrics'], 'm-chandra', 21, shared('p-cache')),
  wiki('wk-rg-dec', 'Reading group: December', `# Reading group: December

**Paper:** ![[paper:w-lattice]]
**Presenter:** Ada · **Date:** 19 December

## Discussion questions
1. Does the stationarity assumption hold for the traces we have?
2. Would the admission model survive a flash crowd?

Handout: see the shared handout once published.
`, ['meeting'], 'm-ada', 1, shared('p-cache')),
  wiki('wk-rov-notes', 'ROV deployment evidence', `# ROV deployment evidence

Notes collected for the routing survey. Key paper: ![[paper:w-rov]].

- Measured filtering is uneven across regions.
- Invalid announcements still propagate through non-filtering transit.
`, ['survey'], 'm-chandra', 9, shared('p-routing')),
  wiki('wk-ch3-outline', 'Chapter 3 outline', `# Chapter 3 outline (private)

1. Problem: admission under bursty workloads
2. Related work: frequency-based, size-aware, learned ([[Cache admission control]])
3. Gap: robustness to drift

Personal page: not shared.
`, ['thesis'], 'm-ada', 3, { kind: 'private' }, 'ws-personal-ada'),
];

export const NUGGETS: Nugget[] = [];

export const PROBLEMS: OpenProblem[] = [
  { id: 'op-drift', title: 'Learned admission under abrupt workload drift', whyItMatters: 'Production edges see flash crowds; a policy trained on stationary windows may admit the wrong objects exactly when load peaks.', nuggetId: null, workId: 'w-lattice', projectId: 'p-cache', ownerId: 'm-ada', status: 'open' },
  { id: 'op-cost', title: 'Operational cost of retraining at the edge', whyItMatters: 'Hit-ratio gains must be weighed against CPU and rollout cost on constrained edge nodes.', nuggetId: null, workId: 'w-lattice', projectId: 'p-cache', ownerId: 'm-ada', status: 'open' },
  { id: 'op-rov-gap', title: 'Measuring ROV filtering at transit providers', whyItMatters: 'Existing measurements see stub networks well but transit filtering poorly.', nuggetId: null, workId: 'w-rov', projectId: 'p-routing', ownerId: 'm-chandra', status: 'open' },
];

const ideaFields = (o: Partial<Idea['fields']>): Idea['fields'] => ({
  problem: '', motivation: '', gap: '', hypothesis: '', novelty: '', merit: '', impact: '', feasibility: '', evaluation: '', risks: '', venues: '', literature: '', people: '', ...o,
});

export const IDEAS: Idea[] = [
  {
    id: 'idea-drift-guard', title: 'Drift-guarded learned admission', status: 'exploring', projectId: 'p-cache', ownerId: 'm-ada', contributors: ['m-ben'], fromProblemId: 'op-drift',
    linkedWorkIds: ['w-lattice'], noveltyVerified: false, updatedAt: d(2),
    fields: ideaFields({
      problem: 'Learned admission degrades when popularity shifts abruptly.',
      motivation: 'Flash crowds are when hit ratio matters most.',
      gap: 'Existing learned policies assume stationarity over short windows.',
      hypothesis: 'A drift detector that falls back to a frequency sketch keeps most of the gain without the collapse.',
      novelty: 'Provisional (simulated AI assessment, not verified): no paper in the library combines drift detection with learned admission.',
      evaluation: 'Replay the three synthetic traces with injected flash crowds.',
      risks: 'Detector false positives could erase the gain.',
      venues: 'SNSP, Workshop on Internet Measurement Methods',
    }),
  },
  {
    id: 'idea-cost-model', title: 'Cost model for edge retraining', status: 'proposed', projectId: 'p-cache', ownerId: 'm-ben', contributors: [], fromProblemId: 'op-cost',
    linkedWorkIds: ['w-lattice', 'w-cdnmeasure'], noveltyVerified: false, updatedAt: d(5),
    fields: ideaFields({ problem: 'No accepted way to price retraining against hit-ratio gains.' }),
  },
  {
    id: 'idea-transit-rov', title: 'Transit-provider ROV probing', status: 'active', projectId: 'p-routing', ownerId: 'm-chandra', contributors: ['m-eli'], fromProblemId: 'op-rov-gap',
    linkedWorkIds: ['w-rov'], noveltyVerified: true, updatedAt: d(8),
    fields: ideaFields({ problem: 'Transit filtering is poorly measured.', hypothesis: 'Controlled invalid announcements reveal filtering per transit.', novelty: 'Verified by Chandra on 2 December against the survey.' }),
  },
  {
    id: 'idea-hashing-bench', title: 'Benchmark of consistent-hashing variants', status: 'paused', projectId: 'p-cache', ownerId: 'm-eli', contributors: [], fromProblemId: null,
    linkedWorkIds: ['w-hashring'], noveltyVerified: false, updatedAt: d(40), fields: ideaFields({ problem: 'Variants are compared on different workloads.' }),
  },
];

export const DISCUSSIONS: Discussion[] = [
  {
    id: 'disc-lattice-stationary', projectId: 'p-cache', workId: 'w-lattice', title: 'Is the stationarity window realistic?', resolved: false,
    messages: [
      { id: 'dm1', authorId: 'm-ben', body: 'The 10-minute stationarity window looks short for our traces. Did anyone measure drift at that scale?', createdAt: d(3, 14) },
      { id: 'dm2', authorId: 'm-ada', body: 'Not yet. I started a wiki page, [[Workload drift]], to collect evidence.', createdAt: d(3, 16) },
    ],
  },
  {
    id: 'disc-lattice-grant', projectId: 'p-grant', workId: 'w-lattice', title: 'Use Lattice as the baseline in the proposal?', resolved: false,
    messages: [{ id: 'dm3', authorId: 'm-chandra', body: 'Restricted to the proposal team: I would cite it as the strongest learned baseline.', createdAt: d(5) }],
  },
  {
    id: 'disc-rov-method', projectId: 'p-routing', workId: 'w-rov', title: 'Vantage point bias', resolved: true,
    messages: [{ id: 'dm4', authorId: 'm-eli', body: 'Most vantage points are in two regions; worth flagging in the survey.', createdAt: d(12) }],
  },
];

export const SESSIONS: ReadingSession[] = [
  { id: 'rs-dec', projectId: 'p-cache', workId: 'w-lattice', date: '2026-12-19T15:00:00.000Z', presenterId: 'm-ada', handoutPageId: 'wk-rg-dec', state: 'upcoming', questions: ['Does the stationarity assumption hold for our traces?', 'Would the model survive a flash crowd?'] },
  { id: 'rs-nov', projectId: 'p-cache', workId: 'w-hashring', date: '2026-11-21T15:00:00.000Z', presenterId: 'm-eli', handoutPageId: null, state: 'archived', questions: ['Is bounded load worth the extra lookups?'] },
  { id: 'rs-oct', projectId: 'p-routing', workId: 'w-rov', date: '2026-10-24T15:00:00.000Z', presenterId: 'm-chandra', handoutPageId: 'wk-rov-notes', state: 'archived', questions: ['How representative are the vantage points?'] },
];

export const ACTIVITY: ActivityEvent[] = [
  { id: 'ev1', at: d(0, 9), actorId: 'm-ben', workspaceId: LAB_ID, projectId: 'p-cache', text: 'replied in “Is the stationarity window realistic?”', target: { kind: 'discussion', id: 'disc-lattice-stationary' } },
  { id: 'ev2', at: d(1), actorId: 'm-ada', workspaceId: LAB_ID, projectId: 'p-cache', text: 'scheduled the December reading group on Lattice', target: { kind: 'wiki', id: 'wk-rg-dec' } },
  { id: 'ev3', at: d(2), actorId: 'm-ada', workspaceId: LAB_ID, projectId: 'p-cache', text: 'edited “Cache admission control”', target: { kind: 'wiki', id: 'wk-admission' } },
  { id: 'ev4', at: d(2, 15), actorId: 'm-chandra', workspaceId: LAB_ID, projectId: 'p-cache', text: 'shared the camera-ready PDF of Lattice with Adaptive Edge Caching (CC BY 4.0)', target: { kind: 'work', id: 'w-lattice' } },
  { id: 'ev5', at: d(4), actorId: 'm-eli', workspaceId: LAB_ID, projectId: 'p-routing', text: 'added 3 papers to Origin validation', target: { kind: 'project', id: 'p-routing' } },
  { id: 'ev6', at: d(8), actorId: 'm-chandra', workspaceId: LAB_ID, projectId: 'p-routing', text: 'moved “Transit-provider ROV probing” to Active', target: { kind: 'idea', id: 'idea-transit-rov' } },
];

export const AUDIT: AuditEntry[] = [
  { id: 'au1', at: d(14), actorId: 'm-ada', action: 'grant.file', detail: 'Lattice v2 → Adaptive Edge Caching (CC BY 4.0)' },
  { id: 'au2', at: d(20), actorId: 'm-chandra', action: 'project.visibility', detail: 'Proposal: cache-aware routing → selected members (Ada, Chandra)' },
  { id: 'au3', at: d(30), actorId: 'm-chandra', action: 'member.invite', detail: 'ben@lab.example as contributor' },
  { id: 'au4', at: d(40), actorId: 'm-eli', action: 'device.lost', detail: 'Eli marked “Old tablet” as lost' },
];

export const INVITATIONS: Invitation[] = [
  { id: 'inv-1', workspaceId: LAB_ID, intendedEmail: 'farah@lab.example', role: 'researcher', projectIds: ['p-cache'], expiresAt: '2026-12-22T00:00:00.000Z', state: 'pending', createdBy: 'm-chandra' },
];
