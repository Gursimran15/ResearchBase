/**
 * SYNTHETIC DEMONSTRATION CORPUS.
 *
 * Every paper, author, venue, identifier and number in this file is invented
 * for the ResearchBase prototype. No text is taken from a real paper. DOIs use
 * the reserved test prefix 10.5555; arXiv-style identifiers are fictional and
 * do not refer to real preprints. Diagram node coordinates are on a 0..100
 * grid (x to the right, y downwards).
 */
import type { Author, CitationEdge, ExternalWork, Work, WorkVersion } from '@researchbase/domain/types';
import type { Block, ChartSpec, EqPart, PaperDocument, Piece } from '@researchbase/domain/document';

// ---------------------------------------------------------------- helpers

const A = (given: string, family: string): Author => ({ given, family });

/** Deterministic fake SHA-256-like hex digest (not a real hash). */
function fakeHash(seed: string): string {
  let h = 2166136261 >>> 0;
  let out = '';
  for (let i = 0; out.length < 64; i++) {
    for (const c of `${seed}:${i}`) {
      h ^= c.charCodeAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
}

type WorkInput = Omit<Work, 'keyAliases' | 'keySource' | 'tags' | 'hasBody' | 'importedFrom'> &
  Partial<Pick<Work, 'keyAliases' | 'keySource' | 'tags' | 'hasBody' | 'importedFrom'>>;

function work(w: WorkInput): Work {
  return {
    keyAliases: [],
    keySource: 'researchbase',
    tags: [],
    hasBody: false,
    importedFrom: 'pdf',
    ...w,
  };
}

let blockCounter = 0;
const p = (prefix: string, text: string): Block => ({ kind: 'p', id: `${prefix}-b${++blockCounter}`, text });
const eq = (prefix: string, label: string, parts: EqPart[], text: string): Block => ({
  kind: 'eq',
  id: `${prefix}-b${++blockCounter}`,
  label,
  parts,
  text,
});
const fig = (prefix: string, caption: string, chart: ChartSpec): Block => ({
  kind: 'figure',
  id: `${prefix}-b${++blockCounter}`,
  caption,
  chart,
});
const table = (prefix: string, caption: string, header: string[], rows: string[][]): Block => ({
  kind: 'table',
  id: `${prefix}-b${++blockCounter}`,
  caption,
  header,
  rows,
});

function section(id: string, number: string, title: string, page: number, blocks: Block[]): Piece {
  return { id, kind: 'section', number, title, page, blocks };
}
function figurePiece(id: string, number: string, title: string, page: number, blocks: Block[]): Piece {
  return { id, kind: 'figure', number, title, page, blocks };
}

// ---------------------------------------------------------------- works

const LAB = 'ws-lab';
const ADA = 'ws-personal-ada';

const LATTICE_AUTHORS: Author[] = [A('Ines', 'Varga'), A('Kwame', 'Asante'), A('Zhaoyu', 'Lin'), A('Ruth', 'Abernathy')];
const LATTICE_ABSTRACT =
  'Edge caches serve a growing share of web and video traffic, yet their admission decisions are still made by fixed heuristics tuned for stationary workloads. We present Lattice, an admission controller that learns a compact per-object policy from recent request history and adapts it as bursts arrive.';

export const WORKS: Work[] = [
  work({
    id: 'w-lattice',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Lattice: Learning Admission Policies for Edge Caches under Bursty Workloads',
    authors: LATTICE_AUTHORS,
    year: 2025,
    venue: 'Proceedings of the Symposium on Networked Systems Practice (SNSP)',
    pages: '211-226',
    doi: '10.5555/rb.2025.0142',
    abstract: LATTICE_ABSTRACT,
    citationKey: 'varga2025lattice',
    keyAliases: ['varga2025learning'],
    keySource: 'better-bibtex',
    status: 'published',
    addedAt: '2026-10-02T09:14:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'zotero',
    hasBody: true,
    citationCount: 37,
    topics: ['caching', 'learned-policies', 'cdn', 'workload-modeling'],
  }),
  work({
    id: 'w-hashring',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Bounded-Load Rings: Consistent Hashing with Capacity Guarantees for Cache Clusters',
    authors: [A('Dmitri', 'Volkonsky'), A('Aisha', 'Bello'), A('Paul', 'Lindqvist')],
    year: 2019,
    venue: 'Journal of Distributed Caching',
    volume: '7',
    pages: '112-131',
    doi: '10.5555/rb.2019.0031',
    abstract:
      'Consistent hashing spreads objects across cache nodes so that adding or removing a node moves only a small fraction of keys. We describe bounded-load rings, a variant that caps the load of every node at a small multiple of the average.',
    citationKey: 'volkonsky2019bounded',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-11T15:40:00Z',
    addedBy: 'm-ben',
    importedFrom: 'zotero',
    hasBody: true,
    citationCount: 214,
    topics: ['consistent-hashing', 'caching', 'queueing'],
  }),
  work({
    id: 'w-rov',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Who Drops Invalid Routes? Measuring Route Origin Validation Deployment from the Data Plane',
    authors: [A('Mariana', 'Teixeira'), A('Joon-ho', 'Park'), A('Eleni', 'Kostopoulou')],
    year: 2023,
    venue: 'Workshop on Internet Measurement Methods (WIMM)',
    pages: '45-58',
    doi: '10.5555/rb.2023.0207',
    abstract:
      'Route origin validation lets networks discard BGP announcements whose origin contradicts signed records, but how many networks actually do so remains uncertain. We measure enforcement from the data plane using paired prefixes and find that 31 percent of probed transit networks drop invalid routes.',
    citationKey: 'teixeira2023drops',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-08-20T11:02:00Z',
    addedBy: 'm-eli',
    importedFrom: 'doi',
    hasBody: true,
    citationCount: 58,
    topics: ['routing', 'rpki', 'bgp', 'measurement', 'security'],
  }),
  work({
    id: 'w-cdnmeasure',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Where Do the Bytes Come From? A Measurement Study of Edge Cache Hit Ratios across Five CDN Regions',
    authors: [A('Hannah', 'Okafor'), A('Rafael', 'Domínguez'), A('Mei', 'Tanabe')],
    year: 2021,
    venue: 'Proceedings of the Symposium on Networked Systems Practice (SNSP)',
    pages: '88-101',
    doi: '10.5555/rb.2021.0118',
    abstract:
      'We report byte and object hit ratios observed by synthetic clients in five regions of a content delivery network over eight weeks. Hit ratios differ by up to 23 points between regions, and most of the difference is explained by the share of long-tail objects.',
    citationKey: 'okafor2021bytes',
    keySource: 'better-bibtex',
    status: 'published',
    addedAt: '2026-09-02T08:30:00Z',
    addedBy: 'm-ada',
    importedFrom: 'zotero',
    hasBody: true,
    citationCount: 96,
    topics: ['cdn', 'measurement', 'caching'],
  }),
  work({
    id: 'w-burstmodel',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Modelling Request Bursts in Content Delivery Workloads with Marked Point Processes',
    authors: [A('Siobhan', 'Gallagher'), A('Arjun', 'Mehta')],
    year: 2022,
    venue: 'Journal of Distributed Caching',
    volume: '10',
    pages: '1-24',
    doi: '10.5555/rb.2022.0009',
    abstract: 'We model request arrivals as a marked point process whose marks capture object identity and size, and fit it to burst episodes.',
    citationKey: 'gallagher2022bursts',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-15T10:00:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'zotero',
    citationCount: 41,
    topics: ['workload-modeling', 'queueing', 'cdn'],
  }),
  work({
    id: 'w-secondhit',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Revisiting Second-Hit Admission for Flash-Backed Web Caches',
    authors: [A('Olumide', 'Adeyemi'), A('Grace', 'Whitfield')],
    year: 2017,
    venue: 'Workshop on Storage for Networked Services',
    pages: '12-19',
    doi: '10.5555/rb.2017.0044',
    abstract: 'Admitting objects only on their second request reduces flash writes by half with little loss of hit ratio on steady traffic.',
    citationKey: 'adeyemi2017secondhit',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-15T10:05:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'zotero',
    citationCount: 133,
    topics: ['caching', 'cdn'],
  }),
  work({
    id: 'w-sizeaware',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Size-Aware Frequency Filters for Heterogeneous Object Caches',
    authors: [A('Lukas', 'Brandt'), A('Fatima', 'Rahimi'), A('Owen', 'Price')],
    year: 2020,
    venue: 'Proceedings of the Symposium on Networked Systems Practice (SNSP)',
    pages: '301-314',
    doi: '10.5555/rb.2020.0175',
    abstract: 'Adding a size penalty to a frequency-based admission filter improves byte hit ratio when object sizes span several orders of magnitude.',
    citationKey: 'brandt2020sizeaware',
    keyAliases: ['brandt2020size'],
    keySource: 'better-bibtex',
    status: 'published',
    addedAt: '2026-09-16T13:22:00Z',
    addedBy: 'm-ada',
    importedFrom: 'zotero',
    citationCount: 88,
    topics: ['caching', 'cdn'],
  }),
  work({
    id: 'w-learnedevict',
    workspaceId: LAB,
    entryType: 'misc',
    title: 'Imitating the Offline Optimum: Learned Eviction for Video Caches',
    authors: [A('Yara', 'Haddad'), A('Ben', 'Castellano')],
    year: 2022,
    venue: 'arXiv preprint',
    // Synthetic arXiv-style identifier; does not refer to a real preprint.
    arxiv: '2204.07731',
    abstract: 'A ranking model trained to imitate an offline optimal eviction policy reduces origin traffic on video traces.',
    citationKey: 'haddad2022imitating',
    keySource: 'researchbase',
    status: 'preprint',
    addedAt: '2026-10-05T16:45:00Z',
    addedBy: 'm-ada',
    importedFrom: 'arxiv',
    citationCount: 19,
    topics: ['learned-policies', 'caching'],
  }),
  work({
    id: 'w-rpkiops',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Operating the RPKI: Lessons from Five Years of Certificate Authority Outages',
    authors: [A('Ingrid', 'Solberg'), A('Tunde', 'Bakare')],
    year: 2020,
    venue: 'Journal of Network Operations',
    volume: '15',
    pages: '77-95',
    doi: '10.5555/rb.2020.0312',
    abstract: 'We analyse outages of resource certificate authorities and their effect on validated route coverage.',
    citationKey: 'solberg2020operating',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-08-21T09:10:00Z',
    addedBy: 'm-eli',
    importedFrom: 'doi',
    citationCount: 63,
    topics: ['rpki', 'security', 'routing'],
  }),
  work({
    id: 'w-bgpleak',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Detecting BGP Route Leaks & Their Effect on TCP Throughput',
    authors: [A('Carlos', 'Mendes'), A('Ama', 'Owusu'), A('Hiroshi', 'Kanda')],
    year: 2018,
    venue: 'Workshop on Internet Measurement Methods (WIMM)',
    pages: '1-8',
    doi: '10.5555/rb.2018.0090',
    abstract: 'We detect route leaks from public collectors and relate them to throughput drops observed by synthetic TCP flows.',
    citationKey: 'mendes2018leaks',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-08-21T09:12:00Z',
    addedBy: 'm-eli',
    importedFrom: 'bibtex',
    citationCount: 112,
    topics: ['bgp', 'routing', 'measurement', 'security'],
  }),
  work({
    id: 'w-quic',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Measuring QUIC Handshake Latency through Edge Cache Proxies',
    authors: [A('Leila', 'Farahani'), A('Daniel', 'Ekwueme')],
    year: 2024,
    venue: 'Proceedings of the Symposium on Networked Systems Practice (SNSP)',
    doi: '10.5555/rb.2024.0266',
    abstract: 'We measure handshake latency for connections terminated at edge proxies and compare resumed and fresh handshakes.',
    citationKey: 'farahani2024quic',
    keySource: 'better-bibtex',
    status: 'accepted',
    addedAt: '2026-11-01T12:00:00Z',
    addedBy: 'm-ben',
    importedFrom: 'doi',
    citationCount: 4,
    topics: ['cdn', 'measurement'],
  }),
  work({
    id: 'w-ringmulti',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Multi-Probe Rings Revisited: Lookup Cost versus Balance in Cache Clusters',
    authors: [A('Jonas', 'Müller'), A('Sofie', 'Østergaard'), A('Tomás', 'Núñez')],
    year: 2021,
    venue: 'Journal of Distributed Caching',
    volume: '9',
    pages: '201-219',
    doi: '10.5555/rb.2021.0233',
    abstract: 'Probing several positions on a hash ring trades lookup cost for balance; we quantify the trade-off for cache clusters.',
    citationKey: 'muller2021multiprobe',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-12T14:00:00Z',
    addedBy: 'm-ben',
    importedFrom: 'zotero',
    citationCount: 27,
    topics: ['consistent-hashing', 'caching'],
  }),
  work({
    id: 'w-queue',
    workspaceId: LAB,
    entryType: 'article',
    title: 'A Queueing Model of Cache Miss Storms',
    authors: [A('Margaret', 'Ellison'), A('Kofi', 'Mensah')],
    year: 2016,
    venue: 'Performance Modelling Letters',
    volume: '4',
    pages: '33-41',
    doi: '10.5555/rb.2016.0011',
    abstract: 'We model the origin load caused by simultaneous misses for a newly popular object as a bulk-arrival queue.',
    citationKey: 'ellison2016storms',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-12T14:05:00Z',
    addedBy: 'm-ben',
    importedFrom: 'zotero',
    citationCount: 151,
    topics: ['queueing', 'caching', 'workload-modeling'],
  }),
  work({
    id: 'w-cdnsurvey',
    workspaceId: LAB,
    entryType: 'techreport',
    title: 'State of Edge Caching 2023: Survey of Operators',
    authors: [{ given: '', family: 'Open Edge Measurement Consortium', corporate: true }],
    year: 2023,
    venue: 'Open Edge Measurement Consortium',
    url: 'https://example.org/oemc/state-of-edge-caching-2023',
    abstract: 'A survey of 48 fictional operators on cache sizes, admission policies and measurement practice.',
    citationKey: 'oemc2023state',
    keySource: 'researchbase',
    status: 'published',
    addedAt: '2026-10-20T10:30:00Z',
    addedBy: 'm-ada',
    importedFrom: 'pdf',
    citationCount: 12,
    topics: ['cdn', 'caching', 'measurement'],
  }),
  work({
    id: 'w-draft',
    workspaceId: LAB,
    entryType: 'misc',
    title: 'Admission and Eviction under One Budget (working draft)',
    authors: [A('Ada', 'Vance'), A('Chandra', 'Iyer'), A('Ben', 'Ortiz')],
    year: 2026,
    venue: '',
    abstract: 'Working draft of the group. Not for circulation outside the group.',
    citationKey: 'vance2026onebudget',
    keySource: 'researchbase',
    status: 'unpublished',
    addedAt: '2026-12-01T09:00:00Z',
    addedBy: 'm-ada',
    importedFrom: 'pdf',
    citationCount: 0,
    topics: ['caching', 'learned-policies'],
  }),
  work({
    id: 'w-fairness',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Fair Admission across Tenants in Shared Edge Caches',
    authors: [A('Nadia', 'Rossi'), A('Victor', 'Adebayo')],
    year: 2026,
    venue: 'Journal of Distributed Caching',
    abstract: 'We define per-tenant fairness for admission and bound the hit-ratio cost of enforcing it.',
    citationKey: 'rossi2026fair',
    keySource: 'researchbase',
    status: 'under-review',
    addedAt: '2026-11-20T17:00:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'pdf',
    citationCount: 0,
    topics: ['caching', 'cdn'],
  }),
  work({
    id: 'w-nokey',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Popularity Drift in Short-Video Platforms',
    authors: [A('Ravi', 'Subramaniam'), A('Clara', 'Jensen')],
    year: 2024,
    venue: 'Journal of Internet Workloads',
    volume: '3',
    pages: '55-70',
    doi: '10.5555/rb.2024.0071',
    abstract: 'Popularity of short videos decays within hours; we characterise the drift and its effect on caching.',
    citationKey: '',
    keySource: 'researchbase',
    status: 'published',
    addedAt: '2026-12-10T08:00:00Z',
    addedBy: 'm-ben',
    importedFrom: 'pdf',
    citationCount: 22,
    topics: ['workload-modeling', 'caching', 'measurement'],
  }),
  work({
    id: 'w-thesis',
    workspaceId: LAB,
    entryType: 'phdthesis',
    title: 'Caching under Uncertainty: Admission, Eviction and Placement',
    authors: [A('Theo', 'Marchetti')],
    year: 2020,
    venue: 'University of Northbridge',
    abstract: 'A thesis on caching decisions when future demand is uncertain.',
    citationKey: 'marchetti2020thesis',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-20T09:00:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'zotero',
    citationCount: 9,
    topics: ['caching', 'queueing'],
  }),
  work({
    id: 'w-rovsim',
    workspaceId: LAB,
    entryType: 'misc',
    title: 'Simulating Partial Route Origin Validation Deployment',
    authors: [A('Eleni', 'Kostopoulou'), A('Samir', 'Haddou')],
    year: 2024,
    venue: 'arXiv preprint',
    // Synthetic arXiv-style identifier.
    arxiv: '2403.11872',
    abstract: 'A simulation of how partial enforcement of origin validation protects downstream networks.',
    citationKey: 'kostopoulou2024simulating',
    keySource: 'researchbase',
    status: 'preprint',
    addedAt: '2026-08-25T15:00:00Z',
    addedBy: 'm-eli',
    importedFrom: 'arxiv',
    citationCount: 7,
    topics: ['rpki', 'routing', 'bgp'],
  }),
  work({
    id: 'w-tracegen',
    workspaceId: LAB,
    entryType: 'misc',
    title: 'TraceForge: Generating Realistic CDN Traces from Aggregate Statistics',
    authors: [A('Kwame', 'Asante'), A('Ines', 'Varga')],
    year: 2025,
    venue: 'arXiv preprint',
    // Synthetic arXiv-style identifier.
    arxiv: '2502.04410',
    abstract: 'A generator that reproduces popularity, size and burst statistics of content delivery traces.',
    citationKey: 'asante2025traceforge',
    keySource: 'better-bibtex',
    status: 'preprint',
    addedAt: '2026-10-02T09:20:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'arxiv',
    citationCount: 6,
    topics: ['workload-modeling', 'cdn'],
  }),
  work({
    id: 'w-hitmetrics',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Byte or Object Hit Ratio? Choosing the Right Metric for Cache Evaluation',
    authors: [A('Priya', 'Natarajan'), A('Stefan', 'Horvath')],
    year: 2019,
    venue: 'Workshop on Storage for Networked Services',
    pages: '30-37',
    doi: '10.5555/rb.2019.0150',
    abstract: 'Byte and object hit ratios can rank policies differently; we show when each metric is appropriate.',
    citationKey: 'natarajan2019metric',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-03T11:00:00Z',
    addedBy: 'm-ada',
    importedFrom: 'zotero',
    citationCount: 74,
    topics: ['caching', 'measurement'],
  }),
  work({
    id: 'w-sketch',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Compact Frequency Sketches for High-Rate Request Streams',
    authors: [A('Agnieszka', 'Wójcik'), A('Thomas', 'Ferreira')],
    year: 2015,
    venue: 'Journal of Stream Algorithms',
    volume: '2',
    pages: '140-162',
    doi: '10.5555/rb.2015.0060',
    abstract: 'We give a sketch that estimates request frequencies with bounded overestimation and constant update time.',
    citationKey: 'wojcik2015sketches',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-03T11:05:00Z',
    addedBy: 'm-ada',
    importedFrom: 'zotero',
    citationCount: 402,
    topics: ['caching', 'workload-modeling'],
  }),
  work({
    id: 'w-anycast',
    workspaceId: LAB,
    entryType: 'inproceedings',
    title: 'Anycast Catchments and Cache Placement',
    authors: [A('Helga', 'Sigurdardottir'), A('Moses', 'Kiprono')],
    year: 2022,
    venue: 'Workshop on Internet Measurement Methods (WIMM)',
    pages: '22-29',
    doi: '10.5555/rb.2022.0188',
    abstract: 'Anycast catchments determine which cache serves a client; we measure their stability and its effect on hit ratio.',
    citationKey: 'sigurdardottir2022anycast',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-05T10:00:00Z',
    addedBy: 'm-eli',
    importedFrom: 'doi',
    citationCount: 31,
    topics: ['cdn', 'measurement', 'routing'],
  }),
  work({
    id: 'w-flash',
    workspaceId: LAB,
    entryType: 'article',
    title: 'Anatomy of a Flash Crowd: Request Dynamics in the First Ten Minutes',
    authors: [A('Lucia', 'Ferrante'), A('Hamid', 'Jafari')],
    year: 2018,
    venue: 'Journal of Internet Workloads',
    volume: '1',
    pages: '9-27',
    doi: '10.5555/rb.2018.0025',
    abstract: 'We characterise the first minutes of flash crowds and show that request rates for new objects rise within seconds.',
    citationKey: 'ferrante2018flash',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-09-15T10:10:00Z',
    addedBy: 'm-chandra',
    importedFrom: 'zotero',
    citationCount: 167,
    topics: ['workload-modeling', 'measurement', 'cdn'],
  }),
  // ------------------------------------------------ personal workspace
  work({
    id: 'wp-lattice',
    workspaceId: ADA,
    entryType: 'inproceedings',
    title: 'Lattice: Learning Admission Policies for Edge Caches under Bursty Workloads',
    authors: LATTICE_AUTHORS,
    year: 2025,
    venue: 'Proceedings of the Symposium on Networked Systems Practice (SNSP)',
    pages: '211-226',
    doi: '10.5555/rb.2025.0142',
    abstract: LATTICE_ABSTRACT,
    citationKey: 'varga2025lattice',
    keySource: 'better-bibtex',
    status: 'published',
    addedAt: '2026-09-28T20:11:00Z',
    addedBy: 'm-ada',
    importedFrom: 'pdf',
    hasBody: true,
    citationCount: 37,
    topics: ['caching', 'learned-policies', 'cdn', 'workload-modeling'],
  }),
  work({
    id: 'wp-online',
    workspaceId: ADA,
    entryType: 'misc',
    title: 'Online Learning for Systems Builders: A Tutorial',
    authors: [A('Marta', 'Kowalczyk')],
    year: 2023,
    venue: 'Lecture notes',
    abstract: 'Tutorial notes on online learning algorithms for systems that must adapt within milliseconds.',
    citationKey: 'kowalczyk2023online',
    keySource: 'researchbase',
    status: 'published',
    addedAt: '2026-07-01T18:00:00Z',
    addedBy: 'm-ada',
    importedFrom: 'pdf',
    citationCount: 15,
    topics: ['learned-policies'],
  }),
  work({
    id: 'wp-hashing',
    workspaceId: ADA,
    entryType: 'misc',
    title: 'A Gentle Introduction to Consistent Hashing',
    authors: [A('Felix', 'Oyelaran')],
    year: 2017,
    venue: 'Course notes',
    abstract: 'Introductory notes on hash rings, virtual nodes and rebalancing.',
    citationKey: 'oyelaran2017gentle',
    keySource: 'zotero-native',
    status: 'published',
    addedAt: '2026-07-02T18:00:00Z',
    addedBy: 'm-ada',
    importedFrom: 'zotero',
    citationCount: 48,
    topics: ['consistent-hashing'],
  }),
  work({
    id: 'wp-proposal',
    workspaceId: ADA,
    entryType: 'misc',
    title: 'Thesis Proposal Draft: Learned Admission at the Edge',
    authors: [A('Ada', 'Vance')],
    year: 2026,
    venue: '',
    abstract: 'Personal draft. Not shared.',
    citationKey: 'vance2026proposal',
    keySource: 'researchbase',
    status: 'unpublished',
    addedAt: '2026-11-30T21:00:00Z',
    addedBy: 'm-ada',
    importedFrom: 'pdf',
    citationCount: 0,
    topics: ['caching', 'learned-policies'],
  }),
];

// ---------------------------------------------------------------- versions

const SIZES: Record<string, [number, number]> = {
  lattice: [3.4, 10],
  hashring: [1.9, 20],
  rov: [2.6, 8],
  cdnmeasure: [4.1, 14],
  burstmodel: [2.2, 24],
  secondhit: [0.9, 8],
  sizeaware: [1.7, 14],
  learnedevict: [5.8, 18],
  rpkiops: [1.4, 19],
  bgpleak: [1.1, 8],
  quic: [2.0, 12],
  ringmulti: [1.6, 19],
  queue: [0.8, 9],
  cdnsurvey: [6.0, 40],
  draft: [1.3, 11],
  fairness: [1.8, 16],
  nokey: [2.4, 16],
  thesis: [5.2, 160],
  rovsim: [1.5, 12],
  tracegen: [2.9, 14],
  hitmetrics: [1.0, 8],
  sketch: [1.2, 23],
  anycast: [1.9, 8],
  flash: [2.7, 19],
};
const PERSONAL_SIZES: Record<string, [number, number]> = {
  lattice: [3.3, 10],
  online: [2.1, 64],
  hashing: [0.8, 12],
  proposal: [1.0, 14],
};

function pdfVersion(id: string, workId: string, label: string, size: [number, number], addedAt: string, fileName: string): WorkVersion {
  return { id, workId, label, fileHash: fakeHash(id), pages: size[1], sizeMb: size[0], addedAt, kind: 'pdf', fileName };
}

export const VERSIONS: WorkVersion[] = [
  ...WORKS.filter((w) => w.workspaceId === LAB).map((w) => {
    const suffix = w.id.slice(2);
    return pdfVersion(`v-${suffix}-1`, w.id, 'v1', SIZES[suffix] ?? [1.5, 12], w.addedAt, `${w.citationKey || suffix}.pdf`);
  }),
  pdfVersion('v-lattice-2', 'w-lattice', 'v2 camera-ready', [3.6, 10], '2026-11-04T10:00:00Z', 'varga2025lattice-camera-ready.pdf'),
  {
    id: 'v-lattice-sup',
    workId: 'w-lattice',
    label: 'Artifact (trace generator and model)',
    fileHash: fakeHash('v-lattice-sup'),
    pages: 0,
    sizeMb: 5.4,
    addedAt: '2026-11-04T10:05:00Z',
    kind: 'supplement',
    fileName: 'lattice-artifact.zip',
  },
  ...WORKS.filter((w) => w.workspaceId === ADA).map((w) => {
    const suffix = w.id.slice(3);
    return pdfVersion(`vp-${suffix}-1`, w.id, 'v1', PERSONAL_SIZES[suffix] ?? [1.5, 12], w.addedAt, `${w.citationKey}.pdf`);
  }),
];

// ---------------------------------------------------------------- documents: Lattice (showcase)

const L = 'lat';
const latticePieces: Piece[] = [
  section('lat-abs', '', 'Abstract', 1, [
    p(L, LATTICE_ABSTRACT),
    p(
      L,
      'Lattice combines a lightweight gradient-boosted classifier with a frequency sketch, and it runs within the request path of a cache proxy with a median overhead of 3.1 microseconds per miss. Across four week-long traces modelled on three content providers, Lattice raises the byte hit ratio by 4.2 to 9.7 percentage points on three of the four traces relative to the best tuned heuristic, while on the fourth trace it is statistically indistinguishable from the baseline. We release a trace generator and the admission model to support reproduction.',
    ),
  ]),
  section('lat-s1', '1', 'Introduction', 1, [
    p(
      L,
      'Content delivery networks place caches close to users so that popular objects are served without a round trip to the origin. The economics of an edge site depend on how much traffic it can absorb locally: every byte served from the cache saves upstream bandwidth and shortens the response time seen by the user. Because edge servers have limited memory and flash, the cache must decide which objects deserve space. Eviction policies such as LRU and its many variants decide what to remove, but an increasingly important decision happens earlier, when a missed object is fetched and the cache chooses whether to admit it at all.',
    ),
    p(
      L,
      'Admission matters most when workloads are bursty. A news event, a software release or a live stream can produce a sudden wave of requests for objects that were never requested before and will rarely be requested again. Admitting all of them pollutes the cache and pushes out objects with steady long-term demand. Existing admission filters, such as admitting an object only on its second request, protect against one-hit wonders but respond slowly when a genuinely popular object first appears.',
    ),
    p(
      L,
      'This paper asks whether a cache can learn, from its own recent request history and within a strict per-request time budget, an admission policy that outperforms tuned heuristics during bursts without degrading performance on steady traffic. The question is practical rather than theoretical. Operators already tune admission thresholds by hand for each site, and they revisit those thresholds when traffic changes; a policy that tunes itself continuously would remove that work, but only if it never makes the common case worse.',
    ),
    p(
      L,
      'We make three contributions. First, we design Lattice, an admission controller that predicts the reuse probability of a missed object from eleven cheap features and admits it only when the expected benefit per byte exceeds an adaptive threshold. Second, we show that the model can be retrained every ten minutes on a single core without interrupting the request path. Third, we evaluate Lattice on four traces and report where it helps, where it does not, and why.',
    ),
    p(
      L,
      'Section 2 reviews admission policies and explains why bursts defeat models trained offline. Section 3 describes the design of Lattice, Section 4 presents the evaluation, and Section 5 discusses the limitations of our study. We compare with related work in Section 6 and conclude in Section 7.',
    ),
  ]),
  section('lat-s2', '2', 'Background', 2, [
    p(
      L,
      'A cache admission policy maps each missed request to a binary decision: store the fetched object or pass it through. The policy interacts with eviction, because an admitted object displaces others, and with the object size distribution, because large objects consume space that could hold many small ones. The byte hit ratio, the fraction of requested bytes served from the cache, is the metric that matters for upstream bandwidth, while the object hit ratio matters for latency.',
    ),
    p(
      L,
      'Frequency-based admission filters estimate how often an object has been requested using a count-min sketch, a compact probabilistic counter that may overestimate but never underestimates frequencies. A missed object is admitted when its estimated frequency exceeds that of the object it would replace. Size-aware variants add a penalty for large objects. Learned approaches have been proposed for eviction, but they typically assume that a model trained offline remains valid for hours or days.',
    ),
    p(
      L,
      'Bursts violate that assumption. In our traces, the set of the thousand most requested objects changes by more than 40 percent within an hour during the busiest periods, which means that a model trained on yesterday\u2019s traffic misjudges a large share of today\u2019s misses. A useful admission model must therefore be cheap enough to retrain often and robust enough to fall back gracefully when it has not yet seen the objects in a new burst.',
    ),
  ]),
  figurePiece('lat-f1', 'Figure 1', 'Architecture of Lattice', 3, [
    fig(
      L,
      'Figure 1: Lattice sits beside the cache proxy. Missed requests are scored by the admission model; a background trainer refreshes the model every ten minutes from the request log.',
      {
        type: 'diagram',
        nodes: [
          { id: 'client', label: 'Clients', x: 8, y: 50 },
          { id: 'proxy', label: 'Cache proxy', x: 32, y: 50 },
          { id: 'store', label: 'Cache store', x: 32, y: 85 },
          { id: 'origin', label: 'Origin', x: 92, y: 50 },
          { id: 'model', label: 'Admission model', x: 58, y: 22 },
          { id: 'log', label: 'Request log', x: 58, y: 78 },
          { id: 'trainer', label: 'Trainer (every 10 min)', x: 84, y: 18 },
        ],
        edges: [
          ['client', 'proxy'],
          ['proxy', 'store'],
          ['proxy', 'origin'],
          ['proxy', 'model'],
          ['proxy', 'log'],
          ['log', 'trainer'],
          ['trainer', 'model'],
        ],
      },
    ),
  ]),
  section('lat-s3', '3', 'Design', 3, [
    p(
      L,
      'Lattice has three parts: a feature extractor in the request path, an admission model that scores each miss, and a trainer that runs in the background. The feature extractor reads the frequency sketch, the time since the object was last requested, the object size, the content type, and five counters that summarise recent request rates at different time scales.',
    ),
    p(
      L,
      'We assume that request popularity is approximately stationary over windows of ten minutes, so that a model trained on the previous window remains useful for the next one. We also assume that the size of an object is known at admission time, which holds for HTTP responses that carry a content length header.',
    ),
    p(
      L,
      'For each miss, the model estimates the probability p(o) that object o will be requested again before it would be evicted. Lattice admits the object when the expected benefit per byte exceeds a threshold, as shown in Equation 1, where s(o) is the size of the object.',
    ),
    eq(
      L,
      '(1)',
      [
        { t: 'mi', v: 'B' },
        { t: 'mo', v: '(' },
        { t: 'mi', v: 'o' },
        { t: 'mo', v: ')' },
        { t: 'mo', v: '=' },
        { t: 'frac', num: 'p(o)', den: 's(o)' },
        { t: 'mo', v: '>' },
        { t: 'mi', v: 'θ' },
      ],
      'B(o) = p(o) / s(o) > θ (1)',
    ),
    p(
      L,
      'The threshold adapts to the occupancy of the cache. Lattice tracks the benefit of the objects it evicts and moves the threshold towards those values, so that a new object must be expected to be worth more than what it would displace. Equation 2 gives the update rule, where η is a small step size and B_evict is the benefit of the most recently evicted object.',
    ),
    eq(
      L,
      '(2)',
      [
        { t: 'sub', base: 'θ', sub: 't+1' },
        { t: 'mo', v: '=' },
        { t: 'sub', base: 'θ', sub: 't' },
        { t: 'mo', v: '+' },
        { t: 'mi', v: 'η' },
        { t: 'mo', v: '(' },
        { t: 'sub', base: 'B', sub: 'evict' },
        { t: 'mo', v: '−' },
        { t: 'sub', base: 'θ', sub: 't' },
        { t: 'mo', v: ')' },
      ],
      'θ_{t+1} = θ_t + η (B_evict − θ_t) (2)',
    ),
    p(
      L,
      'The trainer labels each logged miss by whether the object was requested again within the eviction horizon, which it estimates from the current median residence time. It fits a gradient-boosted tree ensemble with at most 64 trees of depth four. Training on ten minutes of logs takes 2.4 seconds on one core in our deployment, and the new model replaces the old one atomically.',
    ),
    p(
      L,
      'To keep the per-request cost low, the ensemble is compiled into a flat array of comparisons. Feature extraction and scoring together take a median of 3.1 microseconds and a 99th percentile of 9.8 microseconds per miss on the evaluation hardware. Hits never touch the model.',
    ),
    p(
      L,
      'When no model is available, for example after a restart or when training fails, Lattice falls back to the frequency sketch filter that it uses as a feature. The fallback is also used for any object whose size is unknown. This keeps the worst case close to the behaviour of a well-tuned heuristic rather than to admit-all.',
    ),
    p(
      L,
      'Not all eleven features contribute equally. In the trained ensembles the sketch estimate and the shortest-scale request rate account for most of the split gain, followed by the time since the previous request. Content type matters mainly on the mixed web trace, where it separates small cacheable images from large uncacheable API responses. We keep the remaining features because they are cheap and because their importance shifts between bursts and quiet periods.',
    ),
    p(
      L,
      'Labels are noisy by construction. An object that would have been reused just after the estimated horizon is labelled negative, and the horizon itself moves as the cache fills. We found that small errors in the horizon have little effect on the trained model, because the ensemble learns a ranking of misses more than an absolute probability, and the adaptive threshold absorbs a constant bias.',
    ),
  ]),
  section('lat-s4', '4', 'Evaluation', 5, [
    p(
      L,
      'We evaluate Lattice on four synthetic week-long traces generated to match the published statistics of three content providers: a video service (V), a software download mirror (S), a news site (N), and a mixed web workload (W). Each trace contains between 180 and 410 million requests. We compare against admit-all with LRU eviction, a second-hit filter, a frequency sketch filter, and a size-aware frequency filter whose parameters we tuned per trace with a grid search. All policies use LRU eviction and a cache of 1 percent of the working set.',
    ),
    table(
      L,
      'Table 1: Byte hit ratio (%) at a cache size of 1 percent of the working set. Mean of five runs with different random seeds.',
      ['Policy', 'V', 'S', 'N', 'W'],
      [
        ['Admit-all + LRU', '41.2', '55.0', '33.8', '47.5'],
        ['Second-hit filter', '44.9', '58.3', '37.1', '49.0'],
        ['Frequency sketch', '46.1', '59.2', '38.4', '50.2'],
        ['Size-aware sketch (tuned)', '47.3', '60.1', '39.0', '51.4'],
        ['Lattice', '55.8', '64.3', '48.7', '51.6'],
      ],
    ),
    p(
      L,
      'Lattice achieves the highest byte hit ratio on the video, download and news traces, improving on the tuned size-aware filter by 8.5, 4.2 and 9.7 percentage points respectively. On the mixed web trace the difference of 0.2 points is within the variation we observe between runs with different random seeds. Object hit ratios follow the same ordering, with smaller differences because Lattice favours admitting small objects.',
    ),
    p(
      L,
      'The gains concentrate in bursts. During the twenty busiest hours of the news trace, Lattice serves 61 percent of bytes from the cache against 42 percent for the tuned filter, as Figure 2 shows. Outside these hours the two policies perform within two points of each other.',
    ),
    p(
      L,
      'Retraining frequency matters. When we retrain every hour instead of every ten minutes, the gain on the news trace falls from 9.7 to 3.9 points, and when we freeze the model trained on the first day, Lattice performs worse than the tuned filter on two traces. Figure 3 summarises this sensitivity.',
    ),
    p(
      L,
      'Cache size changes the picture less than we expected. At 0.5 and 2 percent of the working set the ordering of policies in Table 1 is unchanged, and the gain of Lattice on the news trace is 11.2 and 7.4 points respectively. Smaller caches leave more room for better admission because each wrongly admitted object displaces a larger share of the useful content.',
    ),
    p(
      L,
      'An ablation shows where the gain comes from. Replacing the adaptive threshold with the best fixed threshold found by grid search removes about a third of the improvement on the video and news traces. Removing the size feature hurts most on the download trace, where object sizes span four orders of magnitude.',
    ),
    p(
      L,
      'The overhead is small. Lattice adds 0.4 percent to the proxy\u2019s CPU use at peak load and needs 38 megabytes of memory for the sketch, the model and the training buffer. The trainer never delayed a request in our runs because it runs on a separate core with a lower scheduling priority.',
    ),
  ]),
  figurePiece('lat-f2', 'Figure 2', 'Byte hit ratio over time on the news trace', 6, [
    fig(
      L,
      'Figure 2: Byte hit ratio over time on the news trace. Shaded hours mark the twenty busiest hours; Lattice keeps the hit ratio high during bursts while the tuned filter drops.',
      {
        type: 'line',
        xLabel: 'Hour of trace',
        yLabel: 'Byte hit ratio (%)',
        series: [
          {
            name: 'Lattice',
            points: [
              [0, 47], [6, 48], [12, 50], [18, 59], [24, 62], [30, 49], [36, 48], [42, 60], [48, 63], [54, 50], [60, 48], [66, 47], [72, 49],
            ],
          },
          {
            name: 'Size-aware sketch (tuned)',
            dashed: true,
            points: [
              [0, 46], [6, 47], [12, 48], [18, 41], [24, 40], [30, 47], [36, 47], [42, 42], [48, 43], [54, 48], [60, 47], [66, 46], [72, 47],
            ],
          },
        ],
      },
    ),
  ]),
  figurePiece('lat-f3', 'Figure 3', 'Sensitivity to the retraining interval', 7, [
    fig(
      L,
      'Figure 3: Gain over the tuned filter on the news trace for different retraining intervals. A model frozen after the first day loses its advantage.',
      {
        type: 'bar',
        yLabel: 'Gain in byte hit ratio (points)',
        groups: [
          { label: '10 min', values: [{ name: 'News trace', v: 9.7 }] },
          { label: '30 min', values: [{ name: 'News trace', v: 6.8 }] },
          { label: '1 hour', values: [{ name: 'News trace', v: 3.9 }] },
          { label: 'Frozen', values: [{ name: 'News trace', v: -1.6 }] },
        ],
      },
    ),
  ]),
  section('lat-s5', '5', 'Limitations', 8, [
    p(
      L,
      'Our evaluation uses synthetic traces that reproduce published aggregate statistics, not raw production logs. Aggregate statistics can hide correlations, for example between object size and burst membership, that a learned policy might exploit or suffer from. The results therefore show that Lattice can help under realistic conditions, not that it will help at every edge site.',
    ),
    p(
      L,
      'The stationarity assumption breaks for flash crowds that rise within seconds. In the first minutes of such an event the model has seen no examples of the new objects, and Lattice behaves like the frequency filter it falls back on. A faster online update might close this gap but would increase the cost per request.',
    ),
    p(
      L,
      'We evaluated Lattice only with LRU eviction. Admission and eviction interact, and an eviction policy that already protects frequently used objects may leave less for admission to gain. Our single-node experiments also ignore the effect of request routing in a cluster, where the same object may be missed on several nodes and admitted inconsistently.',
    ),
    p(
      L,
      'Lattice also inherits the blind spots of its features. Objects without a content length header, which account for 3 percent of requests in the web trace, are always passed to the fallback filter. Finally, we have not studied adversarial clients that might shape their requests to pollute the cache through the model.',
    ),
  ]),
  section('lat-s6', '6', 'Related Work', 9, [
    p(
      L,
      'Admission control for caches has a long history in web proxies, where size thresholds and second-hit filters were introduced to stop large one-off downloads from flushing the cache. Frequency sketches made it practical to remember popularity for many more objects than the cache holds. Lattice uses such a sketch as one feature and as its fallback.',
    ),
    p(
      L,
      'Learned caching has mostly targeted eviction. Several systems imitate an offline optimal policy computed on past traces, and some approximate it online with a ranking model. These approaches retrain infrequently and are evaluated on traces where popularity drifts slowly. Our contribution is complementary: we show that admission alone, retrained often, captures most of the benefit during bursts at a fraction of the per-request cost.',
    ),
    p(
      L,
      'Consistent hashing schemes that spread objects across cache nodes, such as bounded-load rings, are orthogonal to admission; we use one for the multi-node experiments in the artifact. Measurement studies of edge hit ratios motivated our choice of the byte hit ratio as the primary metric.',
    ),
  ]),
  section('lat-s7', '7', 'Conclusion', 9, [
    p(
      L,
      'Lattice shows that a small learned model, retrained every ten minutes, can make better admission decisions than tuned heuristics when demand is bursty, at a cost of a few microseconds per miss. The benefit depends on how bursty the workload is: on steady mixed web traffic we found no gain. We see two directions for future work: combining admission with a learned eviction policy under one budget, and testing the approach on production logs from more than one operator.',
    ),
  ]),
];

// ---------------------------------------------------------------- documents: bounded-load rings

const H = 'hr';
const hashringPieces: Piece[] = [
  section('hr-abs', '', 'Abstract', 1, [
    p(
      H,
      'Consistent hashing spreads objects across cache nodes so that adding or removing a node moves only a small fraction of keys. Its weakness is load imbalance: with realistic popularity skew, the busiest node in a cluster of 32 can receive more than twice the average request rate. We describe bounded-load rings, a variant that assigns each key to the first node on the ring whose current load is below a capacity bound of (1 + ε) times the average. On cluster traces, a bound of ε = 0.25 cuts the peak-to-mean load ratio from 2.3 to 1.2 while moving at most 9 percent more keys on membership changes.',
    ),
  ]),
  section('hr-s1', '1', 'Introduction', 1, [
    p(
      H,
      'Large caches are built from many nodes, and a front end must decide which node holds each object. Consistent hashing places nodes and keys on a ring and maps each key to the next node clockwise. When a node joins or leaves, only the keys in one arc move, which keeps the cache warm during maintenance and failures.',
    ),
    p(
      H,
      'The balance of consistent hashing is good when keys are equally popular, but real request streams are skewed. A few hot objects can land on the same node and overload it while others sit idle. Operators respond by adding virtual nodes or by over-provisioning, both of which waste capacity or memory.',
    ),
    p(
      H,
      'Two families of fixes exist. Virtual nodes place each server at many points on the ring, which smooths the share of keys a server receives but does nothing about the popularity of individual keys. Load-aware schemes measure demand and move keys away from busy servers, which balances load but gives up the stability that made consistent hashing attractive in the first place.',
    ),
    p(
      H,
      'We ask how much balance can be bought by allowing a key to skip a full node, and what that costs in movement when the cluster changes. Our answer is a simple rule with a single parameter that operators can reason about.',
    ),
  ]),
  section('hr-s2', '2', 'Design', 2, [
    p(
      H,
      'Each node has a capacity equal to a fixed multiple of the average load. A key is hashed onto the ring and walks clockwise until it reaches a node whose current load is below its capacity. Loads are counted in active requests, not in stored keys, so that the rule reacts to popularity.',
    ),
    p(
      H,
      'Lookups remain cheap. In the common case the first node on the ring has spare capacity and the walk ends immediately; only keys that hash next to an overloaded node take more than one step. Because capacity is a multiple of the average, at least one node always has room, so every walk terminates.',
    ),
    eq(
      H,
      '(1)',
      [
        { t: 'mi', v: 'c' },
        { t: 'mo', v: '=' },
        { t: 'mo', v: '⌈' },
        { t: 'mo', v: '(' },
        { t: 'mn', v: '1' },
        { t: 'mo', v: '+' },
        { t: 'mi', v: 'ε' },
        { t: 'mo', v: ')' },
        { t: 'frac', num: 'm', den: 'n' },
        { t: 'mo', v: '⌉' },
      ],
      'c = ⌈(1 + ε) m / n⌉ (1)',
    ),
    p(
      H,
      'In Equation 1, m is the number of active requests and n the number of nodes. With ε close to zero every node is filled to the average, which gives perfect balance but moves many keys whenever the load changes. With large ε the rule behaves like plain consistent hashing.',
    ),
    p(
      H,
      'When a node joins, the keys it now precedes on the ring move to it as in plain consistent hashing. In addition, a key that previously skipped a full node may return to its first choice once load falls. These second-order moves are what the bound on movement must account for, and they are the reason that very small values of ε are expensive.',
    ),
    p(
      H,
      'We assume that the front end has an accurate view of every node\u2019s current load. In a single front end this is exact; with several front ends we gossip load counts every 100 milliseconds, and our evaluation measures the error this introduces.',
    ),
  ]),
  figurePiece('hr-f1', 'Figure 1', 'Peak-to-mean load against the balance parameter', 3, [
    fig(H, 'Figure 1: Peak-to-mean load ratio for a 32-node cluster as the balance parameter ε varies. Plain consistent hashing corresponds to an unbounded ε.', {
      type: 'bar',
      yLabel: 'Peak-to-mean load',
      groups: [
        { label: 'ε = 0.1', values: [{ name: 'Bounded-load ring', v: 1.1 }] },
        { label: 'ε = 0.25', values: [{ name: 'Bounded-load ring', v: 1.2 }] },
        { label: 'ε = 0.5', values: [{ name: 'Bounded-load ring', v: 1.5 }] },
        { label: 'Unbounded', values: [{ name: 'Bounded-load ring', v: 2.3 }] },
      ],
    }),
  ]),
  section('hr-s3', '3', 'Evaluation', 4, [
    p(
      H,
      'We replayed a synthetic one-day trace with Zipf-distributed popularity against a simulated 32-node cluster. With plain consistent hashing and 100 virtual nodes per server, the busiest node received 2.3 times the mean load. With a bound of ε = 0.25 the ratio fell to 1.2.',
    ),
    p(
      H,
      'Balance has a price in movement. When one node was removed, plain consistent hashing moved 3.1 percent of keys and the bounded-load ring moved 3.4 percent, an increase of 9 percent relative to the baseline. Smaller values of ε moved more keys, reaching 7.8 percent at ε = 0.1.',
    ),
    p(
      H,
      'Gossiped load counts with a period of 100 milliseconds raised the peak-to-mean ratio from 1.2 to 1.27 with four front ends. The cache hit ratio was unchanged within measurement noise because hot keys still land on a small set of nodes.',
    ),
    p(
      H,
      'Lookup cost grew only slightly. The mean number of nodes visited per lookup was 1.04 at ε = 0.25 and 1.31 at ε = 0.1, and no lookup visited more than nine nodes in any run. In a deployment the extra steps are local computations on the front end and add no network round trips.',
    ),
  ]),
  section('hr-s4', '4', 'Limitations', 5, [
    p(
      H,
      'Our traces are synthetic and use a stationary Zipf distribution. Bursty traffic changes which keys are hot within seconds, and the rule may then move keys more often than our measurements suggest. We also assume nodes of equal capacity; heterogeneous clusters need weighted capacities, which we leave for future work.',
    ),
  ]),
  section('hr-s5', '5', 'Conclusion', 5, [
    p(
      H,
      'Bounded-load rings keep the simplicity of consistent hashing and add one parameter that trades balance against movement. For cache clusters with skewed demand, a small bound removes most of the overload at the busiest node at a modest cost in keys moved.',
    ),
  ]),
];

// ---------------------------------------------------------------- documents: route origin validation

const R = 'rov';
const rovPieces: Piece[] = [
  section('rov-abs', '', 'Abstract', 1, [
    p(
      R,
      'Route origin validation lets networks discard BGP announcements whose origin contradicts signed records, but how many networks actually do so remains uncertain. Control-plane studies infer enforcement from which routes propagate, and they cannot tell filtering from ordinary path selection. We measure enforcement from the data plane using paired prefixes, one valid and one deliberately invalid, announced from the same origin. Probing 1,240 transit networks from 310 vantage points, we find that 31 percent of probed transit networks drop invalid routes, up from an estimated 12 percent in earlier control-plane studies.',
    ),
  ]),
  section('rov-s1', '1', 'Introduction', 1, [
    p(
      R,
      'The routing system trusts announcements by default. A network that announces address space it does not hold can attract traffic intended for someone else, either by mistake or on purpose. The resource public key infrastructure allows holders to sign which networks may originate their prefixes, and route origin validation uses those records to reject announcements with the wrong origin.',
    ),
    p(
      R,
      'Signing is easy to observe because the records are public. Enforcement is not: a network that validates routes but still prefers an invalid route for policy reasons looks the same in routing tables as one that ignores validation entirely. This uncertainty matters for operators deciding whether signing their prefixes will actually protect them.',
    ),
    p(
      R,
      'Earlier work has estimated enforcement from collector data by checking which networks propagate invalid announcements. That approach sees only the routes a network chooses to export, and it attributes the absence of a route to filtering even when ordinary policy explains it. A measurement that observes forwarding directly avoids this ambiguity, at the cost of needing control over announcements.',
    ),
    p(
      R,
      'Our research question is how many transit networks drop invalid routes in practice, measured by whether traffic can still reach an invalid prefix through them.',
    ),
  ]),
  section('rov-s2', '2', 'Method', 2, [
    p(
      R,
      'We announce two prefixes from the same origin network. The control prefix is covered by a valid signed record, and the test prefix by a record that names a different origin, which makes our announcement invalid. A network that enforces validation drops the test route but keeps the control route.',
    ),
    p(
      R,
      'From each vantage point we send probes to addresses in both prefixes and record the forward path with traceroute. If the control probe crosses a transit network and the test probe does not, and the test probe reaches the origin by another path or not at all, we attribute the difference to that network. We assume that the two prefixes are treated identically by every network except for validation, which holds when both are announced with the same attributes and the same communities.',
    ),
    p(
      R,
      'To reduce false attribution we repeat each measurement four times over two weeks and require consistent results in at least three of them. Networks that appear on fewer than five vantage point paths are excluded from the per-network estimate.',
    ),
    p(
      R,
      'Our vantage points are hosts in a volunteer measurement platform and in cloud regions of three providers. For each vantage point we record the full forward path to both prefixes, map each hop to a network using public registry data, and discard paths with unresponsive hops in the transit portion. This leaves 310 vantage points with usable paths in every round.',
    ),
  ]),
  figurePiece('rov-f1', 'Figure 1', 'Share of probed networks dropping invalid routes over time', 3, [
    fig(R, 'Figure 1: Share of probed transit networks that drop invalid routes, by measurement month. The share rises steadily during the study period.', {
      type: 'line',
      xLabel: 'Month of study',
      yLabel: 'Networks dropping invalid routes (%)',
      series: [
        { name: 'Data-plane estimate', points: [[1, 24], [2, 25], [3, 27], [4, 28], [5, 30], [6, 31]] },
        { name: 'Earlier control-plane estimate', dashed: true, points: [[1, 12], [6, 12]] },
      ],
    }),
  ]),
  section('rov-s3', '3', 'Results', 4, [
    p(
      R,
      'Of 1,240 transit networks that met our inclusion criteria, 384 consistently dropped the invalid test route while forwarding the control route. Large transit providers were more likely to enforce validation than regional networks: 58 percent of networks with more than 500 customer networks dropped invalid routes, against 22 percent of those with fewer than 50.',
    ),
    table(
      R,
      'Table 1: Enforcement by network size (customer networks).',
      ['Customer networks', 'Networks probed', 'Dropping invalid routes', 'Share (%)'],
      [
        ['More than 500', '96', '56', '58'],
        ['50 to 500', '412', '168', '41'],
        ['Fewer than 50', '732', '160', '22'],
      ],
    ),
    p(
      R,
      'Even partial enforcement protects many destinations. For 47 percent of our vantage points, every path to the test prefix crossed at least one enforcing network, so the invalid route was unreachable from them.',
    ),
    p(
      R,
      'Enforcement grew during the study. Over six months, the share of enforcing networks rose from 24 to 31 percent, as Figure 1 shows. Most of the increase came from medium-sized networks; among the largest providers the share was already high at the start and changed little.',
    ),
    p(
      R,
      'Some results were inconsistent. For 61 networks the test route was dropped in some rounds and kept in others. Manual inspection suggests that several of these networks validate on only some of their routers, which means that enforcement depends on where traffic enters them.',
    ),
  ]),
  section('rov-s4', '4', 'Limitations', 5, [
    p(
      R,
      'Traceroute reveals the forward path only, and asymmetric routing can hide where a route was dropped. Our vantage points are concentrated in well-connected regions, which may overstate enforcement for the Internet as a whole. Finally, a network might drop our test route for reasons unrelated to validation, such as a stale prefix filter.',
    ),
  ]),
  section('rov-s5', '5', 'Conclusion', 5, [
    p(
      R,
      'Measuring from the data plane gives a more direct estimate of route origin validation than inferring it from routing tables. Enforcement is more common than earlier estimates suggested, but it remains concentrated in large networks, so signing protects a holder only partially.',
    ),
  ]),
];

// ---------------------------------------------------------------- documents: CDN hit ratio measurement

const C = 'cdn';
const cdnPieces: Piece[] = [
  section('cdn-abs', '', 'Abstract', 1, [
    p(
      C,
      'Operators report cache hit ratios as single numbers, but the share of traffic served from the edge varies with region, content type and time. We report byte and object hit ratios observed by synthetic clients in five regions of a content delivery network over eight weeks. Hit ratios differ by up to 23 points between regions, and most of the difference is explained by the share of long-tail objects in each region\u2019s demand.',
    ),
  ]),
  section('cdn-s1', '1', 'Introduction', 1, [
    p(
      C,
      'Edge caches are evaluated by their hit ratio, yet the published figures rarely say which ratio is meant or how it was measured. A byte hit ratio of 90 percent and an object hit ratio of 60 percent can describe the same cache when large video segments are popular and small images are not.',
    ),
    p(
      C,
      'Previous measurement studies have relied on logs provided by operators, which are detailed but cannot be compared across providers or reproduced by others. Client-side measurement is coarser, but anyone can repeat it, and it observes the service from the perspective that matters to users.',
    ),
    p(
      C,
      'We set out to measure both ratios from outside the network, using only what a client can observe, and to explain why they differ between regions of the same provider.',
    ),
  ]),
  section('cdn-s2', '2', 'Methodology', 2, [
    p(
      C,
      'Synthetic clients in five regions requested a fixed catalogue of 20,000 objects whose popularity followed demand sampled from public download statistics. Each response carries a cache status header, which we use to classify hits and misses. We assume that the header reports the status of the edge cache that served the request and not of an intermediate tier.',
    ),
    p(
      C,
      'Clients issued requests continuously for eight weeks at a combined rate of 40 requests per second. We computed byte and object hit ratios per region and per hour, and we recorded object sizes from the content length of each response.',
    ),
    p(
      C,
      'Each region hosted four synthetic clients on different access networks so that a single client’s local cache or routing could not dominate the results. Requests for the same object from different clients were spaced so that the first client’s request could warm the cache for the others, which mirrors how real demand reaches an edge site.',
    ),
    p(
      C,
      'We discarded responses with error status codes and those with a missing or unrecognised cache status, which together made up 1.8 percent of responses. Hit ratios were computed over the remaining responses with each object weighted by its size for the byte hit ratio and equally for the object hit ratio.',
    ),
  ]),
  figurePiece('cdn-f1', 'Figure 1', 'Hit ratios by region', 3, [
    fig(C, 'Figure 1: Byte and object hit ratios by region over the eight-week study. Region E serves the largest share of long-tail objects.', {
      type: 'bar',
      yLabel: 'Hit ratio (%)',
      groups: [
        { label: 'Region A', values: [{ name: 'Byte', v: 88 }, { name: 'Object', v: 71 }] },
        { label: 'Region B', values: [{ name: 'Byte', v: 84 }, { name: 'Object', v: 69 }] },
        { label: 'Region C', values: [{ name: 'Byte', v: 79 }, { name: 'Object', v: 63 }] },
        { label: 'Region D', values: [{ name: 'Byte', v: 74 }, { name: 'Object', v: 58 }] },
        { label: 'Region E', values: [{ name: 'Byte', v: 65 }, { name: 'Object', v: 52 }] },
      ],
    }),
  ]),
  section('cdn-s3', '3', 'Findings', 3, [
    p(
      C,
      'The byte hit ratio ranged from 65 percent in region E to 88 percent in region A, a difference of 23 points. Object hit ratios were lower everywhere, between 52 and 71 percent, because small objects are requested less often per byte and are evicted sooner.',
    ),
    p(
      C,
      'The share of long-tail objects, those requested fewer than ten times a day, explained most of the variation: across regions it correlated with the byte hit ratio at r = −0.91. Time of day mattered less, with hourly hit ratios varying by at most six points within a region.',
    ),
    p(
      C,
      'Hit ratios dropped sharply during demand spikes. On the four days with the largest spikes, the byte hit ratio in region C fell by up to 14 points for one to two hours before recovering, which suggests that newly popular objects were not admitted quickly enough.',
    ),
    p(
      C,
      'The two ratios moved together over time but diverged across content types. For video segments the byte hit ratio exceeded 90 percent in every region, while for small images it rarely exceeded 70 percent. Regions with more video demand therefore reported higher byte hit ratios even when their caches treated each content type in the same way.',
    ),
  ]),
  section('cdn-s4', '4', 'Threats to Validity', 4, [
    p(
      C,
      'Our catalogue is synthetic and smaller than a real provider\u2019s, so absolute hit ratios are higher than those a production cache would see. Cache status headers are not standardised, and a provider may report a hit from a regional tier as an edge hit. We measured one provider, and our conclusions about regional differences may not transfer to others.',
    ),
  ]),
  section('cdn-s5', '5', 'Conclusion', 4, [
    p(
      C,
      'Edge hit ratios are not a single number. Reporting both the byte and the object hit ratio, per region, and explaining the long-tail share would make comparisons between caches far more meaningful.',
    ),
  ]),
];

export const DOCUMENTS: PaperDocument[] = [
  { workId: 'w-lattice', versionId: 'v-lattice-2', pieces: latticePieces },
  { workId: 'wp-lattice', versionId: 'vp-lattice-1', pieces: latticePieces },
  { workId: 'w-hashring', versionId: 'v-hashring-1', pieces: hashringPieces },
  { workId: 'w-rov', versionId: 'v-rov-1', pieces: rovPieces },
  { workId: 'w-cdnmeasure', versionId: 'v-cdnmeasure-1', pieces: cdnPieces },
];

// ---------------------------------------------------------------- simulated AI seed

export type SeedCategory = 'question' | 'claim' | 'evidence' | 'assumption';
export type LadderRung = 'problem' | 'why-hard' | 'key-idea' | 'evidence' | 'assumptions';

export interface AiSeed {
  highlights: { pieceId: string; category: SeedCategory; quote: string }[];
  background: {
    id: string;
    term: string;
    definition: string;
    pointer: string;
    pointerKind: 'definition' | 'tutorial' | 'code' | 'dataset' | 'talk';
    neededBeforePass2: boolean;
  }[];
  fiveCs: Record<'category' | 'context' | 'correctness' | 'contributions' | 'clarity', string>;
  plan: string[];
  ladder: Record<string, { question: string; rung: LadderRung; expected: string[]; supportQuote: string }[]>;
  nuggets: { kind: 'claim' | 'method' | 'idea'; text: string; quote: string; pieceId: string }[];
  openProblems: { title: string; why: string; nuggetIndex: number }[];
  rebuildChecklist: { leftOut: string[]; notChallenged: string[] };
  critical: {
    strengths: { text: string; quote: string; pieceId: string }[];
    weaknesses: { text: string; quote: string; pieceId: string }[];
    questions: string[];
  };
  misleadingSummary: { summary: string; unsupportedSentenceIndex: number; reason: string };
}

const LATTICE_SEED: AiSeed = {
  highlights: [
    {
      pieceId: 'lat-s1',
      category: 'question',
      quote:
        'This paper asks whether a cache can learn, from its own recent request history and within a strict per-request time budget, an admission policy that outperforms tuned heuristics during bursts without degrading performance on steady traffic.',
    },
    {
      pieceId: 'lat-s1',
      category: 'claim',
      quote:
        'First, we design Lattice, an admission controller that predicts the reuse probability of a missed object from eleven cheap features and admits it only when the expected benefit per byte exceeds an adaptive threshold.',
    },
    {
      pieceId: 'lat-s1',
      category: 'claim',
      quote: 'Second, we show that the model can be retrained every ten minutes on a single core without interrupting the request path.',
    },
    {
      pieceId: 'lat-abs',
      category: 'claim',
      quote: 'Lattice raises the byte hit ratio by 4.2 to 9.7 percentage points on three of the four traces relative to the best tuned heuristic',
    },
    {
      pieceId: 'lat-s2',
      category: 'assumption',
      quote: 'they typically assume that a model trained offline remains valid for hours or days.',
    },
    {
      pieceId: 'lat-s3',
      category: 'assumption',
      quote:
        'We assume that request popularity is approximately stationary over windows of ten minutes, so that a model trained on the previous window remains useful for the next one.',
    },
    {
      pieceId: 'lat-s3',
      category: 'assumption',
      quote: 'We also assume that the size of an object is known at admission time, which holds for HTTP responses that carry a content length header.',
    },
    {
      pieceId: 'lat-s3',
      category: 'evidence',
      quote: 'Feature extraction and scoring together take a median of 3.1 microseconds and a 99th percentile of 9.8 microseconds per miss on the evaluation hardware.',
    },
    {
      pieceId: 'lat-s4',
      category: 'evidence',
      quote:
        'Lattice achieves the highest byte hit ratio on the video, download and news traces, improving on the tuned size-aware filter by 8.5, 4.2 and 9.7 percentage points respectively.',
    },
    {
      pieceId: 'lat-s4',
      category: 'evidence',
      quote:
        'During the twenty busiest hours of the news trace, Lattice serves 61 percent of bytes from the cache against 42 percent for the tuned filter, as Figure 2 shows.',
    },
    {
      pieceId: 'lat-s4',
      category: 'evidence',
      quote: 'When we retrain every hour instead of every ten minutes, the gain on the news trace falls from 9.7 to 3.9 points',
    },
    {
      pieceId: 'lat-f2',
      category: 'evidence',
      quote: 'Lattice keeps the hit ratio high during bursts while the tuned filter drops.',
    },
    {
      pieceId: 'lat-s5',
      category: 'claim',
      quote: 'The results therefore show that Lattice can help under realistic conditions, not that it will help at every edge site.',
    },
  ],
  background: [
    {
      id: 'bg-lat-admission',
      term: 'Cache admission versus eviction',
      definition: 'Admission decides whether a missed object is stored at all; eviction decides which stored object to remove.',
      pointer: 'Definition: course glossary, section on cache policies (synthetic pointer)',
      pointerKind: 'definition',
      neededBeforePass2: true,
    },
    {
      id: 'bg-lat-bhr',
      term: 'Byte hit ratio',
      definition: 'The fraction of requested bytes served from the cache rather than fetched from the origin.',
      pointer: 'Paper in your library: Byte or Object Hit Ratio? (natarajan2019metric)',
      pointerKind: 'definition',
      neededBeforePass2: true,
    },
    {
      id: 'bg-lat-cms',
      term: 'Count-min sketch',
      definition: 'A compact probabilistic counter that may overestimate frequencies but never underestimates them.',
      pointer: 'Tutorial: probabilistic counting for request streams, week 3 notes (synthetic pointer)',
      pointerKind: 'tutorial',
      neededBeforePass2: true,
    },
    {
      id: 'bg-lat-gbt',
      term: 'Gradient-boosted trees',
      definition: 'An ensemble of shallow decision trees, each fitted to the errors of the ones before it.',
      pointer: 'Code: minimal gradient boosting notebook in the group repository (synthetic pointer)',
      pointerKind: 'code',
      neededBeforePass2: false,
    },
    {
      id: 'bg-lat-lru',
      term: 'LRU eviction',
      definition: 'Evict the object that was used least recently.',
      pointer: 'Definition: course glossary, LRU (synthetic pointer)',
      pointerKind: 'definition',
      neededBeforePass2: false,
    },
    {
      id: 'bg-lat-traces',
      term: 'Synthetic workload traces',
      definition: 'Request logs generated to match aggregate statistics of real services when raw logs cannot be shared.',
      pointer: 'Dataset: TraceForge generator (asante2025traceforge)',
      pointerKind: 'dataset',
      neededBeforePass2: false,
    },
  ],
  fiveCs: {
    category: 'Systems design paper with a measurement-style evaluation: a new cache admission controller, evaluated on synthetic traces.',
    context:
      'Builds on frequency-sketch and size-aware admission filters and on learned eviction work; related in your library to brandt2020sizeaware, adeyemi2017secondhit and haddad2022imitating.',
    correctness:
      'Rests on two stated assumptions: popularity is roughly stationary over ten-minute windows, and object sizes are known at admission. Both are plausible for most traffic but break for flash crowds and responses without a length header.',
    contributions:
      'An admission controller with an adaptive benefit-per-byte threshold; evidence that frequent retraining is feasible on one core; an evaluation that reports where the approach does not help.',
    clarity: 'Clearly written. Table 1 and Figure 2 carry the main result; the retraining sensitivity in Figure 3 is easy to miss.',
  },
  plan: [
    'Check how the eviction horizon used for labels is estimated (Section 3).',
    'Verify the per-trace gains in Table 1 against the abstract.',
    'Look up count-min sketch before reading Section 2 closely.',
    'Ask: what happens in the first minutes of a flash crowd?',
  ],
  ladder: {
    'lat-abs': [
      {
        question: 'In one sentence, what problem does Lattice address?',
        rung: 'problem',
        expected: ['admission', 'bursty', 'heuristics'],
        supportQuote:
          'Edge caches serve a growing share of web and video traffic, yet their admission decisions are still made by fixed heuristics tuned for stationary workloads.',
      },
    ],
    'lat-s1': [
      {
        question: 'Why does admission matter more during bursts than in steady traffic?',
        rung: 'why-hard',
        expected: ['one-hit', 'pollutes', 'steady demand'],
        supportQuote: 'Admitting all of them pollutes the cache and pushes out objects with steady long-term demand.',
      },
      {
        question: 'What exactly is the research question?',
        rung: 'problem',
        expected: ['learn', 'time budget', 'outperform', 'steady traffic'],
        supportQuote:
          'This paper asks whether a cache can learn, from its own recent request history and within a strict per-request time budget, an admission policy that outperforms tuned heuristics during bursts without degrading performance on steady traffic.',
      },
    ],
    'lat-s2': [
      {
        question: 'Why do models trained offline fail on these workloads?',
        rung: 'why-hard',
        expected: ['40 percent', 'hour', 'changes'],
        supportQuote:
          'In our traces, the set of the thousand most requested objects changes by more than 40 percent within an hour during the busiest periods',
      },
    ],
    'lat-f1': [
      {
        question: 'Which component is on the request path, and which runs in the background?',
        rung: 'key-idea',
        expected: ['admission model', 'trainer', 'background'],
        supportQuote:
          'Missed requests are scored by the admission model; a background trainer refreshes the model every ten minutes from the request log.',
      },
    ],
    'lat-s3': [
      {
        question: 'What is the key idea of the admission rule?',
        rung: 'key-idea',
        expected: ['benefit per byte', 'threshold', 'probability'],
        supportQuote: 'Lattice admits the object when the expected benefit per byte exceeds a threshold, as shown in Equation 1, where s(o) is the size of the object.',
      },
      {
        question: 'What does the design assume about the workload?',
        rung: 'assumptions',
        expected: ['stationary', 'ten minutes', 'size known'],
        supportQuote:
          'We assume that request popularity is approximately stationary over windows of ten minutes, so that a model trained on the previous window remains useful for the next one.',
      },
    ],
    'lat-s4': [
      {
        question: 'What is the evidence that Lattice improves on tuned heuristics, and on which traces?',
        rung: 'evidence',
        expected: ['video', 'download', 'news', 'not web'],
        supportQuote:
          'On the mixed web trace the difference of 0.2 points is within the variation we observe between runs with different random seeds.',
      },
    ],
    'lat-f2': [
      {
        question: 'What does Figure 2 show happens during the busiest hours?',
        rung: 'evidence',
        expected: ['bursts', 'drops', 'high'],
        supportQuote: 'Shaded hours mark the twenty busiest hours',
      },
    ],
    'lat-f3': [
      {
        question: 'What does the frozen model tell you about the design?',
        rung: 'assumptions',
        expected: ['retraining', 'frozen', 'advantage'],
        supportQuote: 'A model frozen after the first day loses its advantage.',
      },
    ],
    'lat-s5': [
      {
        question: 'Which assumption breaks for flash crowds, and what does Lattice do then?',
        rung: 'assumptions',
        expected: ['stationarity', 'fallback', 'frequency filter'],
        supportQuote: 'The stationarity assumption breaks for flash crowds that rise within seconds.',
      },
    ],
    'lat-s6': [
      {
        question: 'How does Lattice differ from learned eviction work?',
        rung: 'key-idea',
        expected: ['admission', 'retrained often', 'cost'],
        supportQuote:
          'Our contribution is complementary: we show that admission alone, retrained often, captures most of the benefit during bursts at a fraction of the per-request cost.',
      },
    ],
    'lat-s7': [
      {
        question: 'On which kind of traffic did the authors find no gain?',
        rung: 'evidence',
        expected: ['steady', 'mixed web'],
        supportQuote: 'The benefit depends on how bursty the workload is: on steady mixed web traffic we found no gain.',
      },
    ],
  },
  nuggets: [
    {
      kind: 'method',
      text: 'Admit an object only when predicted reuse probability per byte beats an adaptive threshold tied to what was recently evicted.',
      quote: 'Lattice tracks the benefit of the objects it evicts and moves the threshold towards those values, so that a new object must be expected to be worth more than what it would displace.',
      pieceId: 'lat-s3',
    },
    {
      kind: 'claim',
      text: 'Frequent retraining, not model complexity, carries most of the gain during bursts.',
      quote: 'When we retrain every hour instead of every ten minutes, the gain on the news trace falls from 9.7 to 3.9 points',
      pieceId: 'lat-s4',
    },
    {
      kind: 'claim',
      text: 'On steady mixed traffic the learned policy gives no measurable benefit over a tuned heuristic.',
      quote: 'On the mixed web trace the difference of 0.2 points is within the variation we observe between runs with different random seeds.',
      pieceId: 'lat-s4',
    },
    {
      kind: 'method',
      text: 'Fall back to a well-tuned frequency filter when the model is missing or the object size is unknown, bounding the worst case.',
      quote: 'When no model is available, for example after a restart or when training fails, Lattice falls back to the frequency sketch filter that it uses as a feature.',
      pieceId: 'lat-s3',
    },
    {
      kind: 'idea',
      text: 'Combine admission and eviction under a single learned budget.',
      quote: 'We see two directions for future work: combining admission with a learned eviction policy under one budget, and testing the approach on production logs from more than one operator.',
      pieceId: 'lat-s7',
    },
  ],
  openProblems: [
    {
      title: 'Admission during the first minutes of a flash crowd',
      why: 'The model has no examples of new objects exactly when admission matters most; a cheaper online update could close the gap.',
      nuggetIndex: 1,
    },
    {
      title: 'Robustness of learned admission to adversarial request shaping',
      why: 'A client that learns the features could pollute the cache through the model; the paper does not study it.',
      nuggetIndex: 0,
    },
    {
      title: 'Joint admission and eviction under one budget',
      why: 'Both decisions compete for the same per-request time and the same cache space; optimising them separately may leave gains unused.',
      nuggetIndex: 4,
    },
  ],
  rebuildChecklist: {
    leftOut: [
      'The fallback to the frequency filter when no model or size is available.',
      'How labels are derived from the eviction horizon.',
      'The cost of compiling the ensemble into flat comparisons.',
    ],
    notChallenged: [
      'Stationarity of popularity over ten-minute windows.',
      'Synthetic traces reproducing the correlations that matter.',
      'Object sizes known at admission time.',
    ],
  },
  critical: {
    strengths: [
      {
        text: 'Reports a negative result honestly: no gain on steady traffic.',
        quote: 'The benefit depends on how bursty the workload is: on steady mixed web traffic we found no gain.',
        pieceId: 'lat-s7',
      },
      {
        text: 'Per-request overhead is measured, not estimated.',
        quote: 'Feature extraction and scoring together take a median of 3.1 microseconds and a 99th percentile of 9.8 microseconds per miss on the evaluation hardware.',
        pieceId: 'lat-s3',
      },
    ],
    weaknesses: [
      {
        text: 'Evaluation relies on synthetic traces generated from aggregate statistics.',
        quote: 'Our evaluation uses synthetic traces that reproduce published aggregate statistics, not raw production logs.',
        pieceId: 'lat-s5',
      },
      {
        text: 'Adversarial behaviour is not evaluated.',
        quote: 'Finally, we have not studied adversarial clients that might shape their requests to pollute the cache through the model.',
        pieceId: 'lat-s5',
      },
    ],
    questions: [
      'How sensitive are the results to the cache size, given that only 1 percent of the working set is reported?',
      'Would the gains survive eviction policies other than LRU?',
      'How were the trace generator parameters validated against real logs?',
    ],
  },
  misleadingSummary: {
    summary:
      'Lattice learns cache admission policies from recent request history. It improves the byte hit ratio on every trace it was tested on. Its overhead is a few microseconds per miss.',
    unsupportedSentenceIndex: 1,
    reason: 'The paper reports gains on three of four traces; on the mixed web trace the difference is within run-to-run variation.',
  },
};

const HASHRING_SEED: AiSeed = {
  highlights: [
    {
      pieceId: 'hr-s1',
      category: 'question',
      quote: 'We ask how much balance can be bought by allowing a key to skip a full node, and what that costs in movement when the cluster changes.',
    },
    {
      pieceId: 'hr-abs',
      category: 'claim',
      quote: 'On cluster traces, a bound of ε = 0.25 cuts the peak-to-mean load ratio from 2.3 to 1.2 while moving at most 9 percent more keys on membership changes.',
    },
    {
      pieceId: 'hr-s2',
      category: 'assumption',
      quote: 'We assume that the front end has an accurate view of every node\u2019s current load.',
    },
    {
      pieceId: 'hr-s3',
      category: 'evidence',
      quote: 'With plain consistent hashing and 100 virtual nodes per server, the busiest node received 2.3 times the mean load.',
    },
    {
      pieceId: 'hr-s3',
      category: 'evidence',
      quote: 'When one node was removed, plain consistent hashing moved 3.1 percent of keys and the bounded-load ring moved 3.4 percent, an increase of 9 percent relative to the baseline.',
    },
  ],
  background: [
    {
      id: 'bg-hr-ch',
      term: 'Consistent hashing',
      definition: 'Map nodes and keys onto a ring; each key belongs to the next node clockwise.',
      pointer: 'Paper in your library: A Gentle Introduction to Consistent Hashing (oyelaran2017gentle)',
      pointerKind: 'tutorial',
      neededBeforePass2: true,
    },
    {
      id: 'bg-hr-vnodes',
      term: 'Virtual nodes',
      definition: 'Placing each server at several ring positions to smooth the share of keys it receives.',
      pointer: 'Definition: course glossary, virtual nodes (synthetic pointer)',
      pointerKind: 'definition',
      neededBeforePass2: false,
    },
    {
      id: 'bg-hr-zipf',
      term: 'Zipf popularity',
      definition: 'A distribution in which the k-th most popular item is requested in proportion to 1/k^s.',
      pointer: 'Talk: workload modelling basics, lecture 2 (synthetic pointer)',
      pointerKind: 'talk',
      neededBeforePass2: false,
    },
  ],
  fiveCs: {
    category: 'Algorithm design with simulation-based evaluation.',
    context: 'Extends consistent hashing; related to muller2021multiprobe.',
    correctness: 'Assumes accurate load views; gossip delay is measured but heterogeneous nodes are not.',
    contributions: 'A one-parameter capacity rule for hash rings and its balance-versus-movement trade-off.',
    clarity: 'Short and clear; the movement cost is reported in relative and absolute terms.',
  },
  plan: ['Check how load is counted (requests, not keys).', 'Compare the movement numbers with the abstract.'],
  ladder: {
    'hr-s1': [
      {
        question: 'Why is plain consistent hashing unbalanced under real workloads?',
        rung: 'why-hard',
        expected: ['skewed', 'hot objects', 'same node'],
        supportQuote: 'The balance of consistent hashing is good when keys are equally popular, but real request streams are skewed.',
      },
    ],
    'hr-s2': [
      {
        question: 'What is the key idea of the rule?',
        rung: 'key-idea',
        expected: ['capacity', 'walks clockwise', 'below'],
        supportQuote: 'A key is hashed onto the ring and walks clockwise until it reaches a node whose current load is below its capacity.',
      },
    ],
    'hr-s3': [
      {
        question: 'What does balance cost?',
        rung: 'evidence',
        expected: ['movement', '3.4 percent', '9 percent'],
        supportQuote: 'Balance has a price in movement.',
      },
    ],
    'hr-f1': [
      {
        question: 'What does the unbounded bar correspond to?',
        rung: 'evidence',
        expected: ['plain consistent hashing'],
        supportQuote: 'Plain consistent hashing corresponds to an unbounded ε.',
      },
    ],
  },
  nuggets: [
    {
      kind: 'method',
      text: 'Cap each node at (1 + ε) times average load and let keys skip full nodes.',
      quote: 'Each node has a capacity equal to a fixed multiple of the average load.',
      pieceId: 'hr-s2',
    },
  ],
  openProblems: [{ title: 'Bounded-load rings under bursty demand', why: 'Hot keys change within seconds, which may increase movement.', nuggetIndex: 0 }],
  rebuildChecklist: { leftOut: ['Gossip of load counts between front ends.'], notChallenged: ['Equal node capacities.'] },
  critical: {
    strengths: [
      {
        text: 'Quantifies the movement cost of balance.',
        quote: 'Smaller values of ε moved more keys, reaching 7.8 percent at ε = 0.1.',
        pieceId: 'hr-s3',
      },
    ],
    weaknesses: [
      {
        text: 'Stationary synthetic popularity only.',
        quote: 'Our traces are synthetic and use a stationary Zipf distribution.',
        pieceId: 'hr-s4',
      },
    ],
    questions: ['How does the rule behave with heterogeneous node capacities?'],
  },
  misleadingSummary: {
    summary: 'Bounded-load rings balance load. They move no more keys than plain consistent hashing.',
    unsupportedSentenceIndex: 1,
    reason: 'The paper reports 9 percent more keys moved at ε = 0.25, and more for smaller ε.',
  },
};

const ROV_SEED: AiSeed = {
  highlights: [
    {
      pieceId: 'rov-s1',
      category: 'question',
      quote:
        'Our research question is how many transit networks drop invalid routes in practice, measured by whether traffic can still reach an invalid prefix through them.',
    },
    {
      pieceId: 'rov-abs',
      category: 'claim',
      quote: 'we find that 31 percent of probed transit networks drop invalid routes, up from an estimated 12 percent in earlier control-plane studies.',
    },
    {
      pieceId: 'rov-s2',
      category: 'assumption',
      quote:
        'We assume that the two prefixes are treated identically by every network except for validation, which holds when both are announced with the same attributes and the same communities.',
    },
    {
      pieceId: 'rov-s3',
      category: 'evidence',
      quote: 'Of 1,240 transit networks that met our inclusion criteria, 384 consistently dropped the invalid test route while forwarding the control route.',
    },
    {
      pieceId: 'rov-s3',
      category: 'evidence',
      quote: 'For 47 percent of our vantage points, every path to the test prefix crossed at least one enforcing network, so the invalid route was unreachable from them.',
    },
  ],
  background: [
    {
      id: 'bg-rov-rpki',
      term: 'Resource public key infrastructure',
      definition: 'Signed records stating which networks may originate which address prefixes.',
      pointer: 'Paper in your library: Operating the RPKI (solberg2020operating)',
      pointerKind: 'definition',
      neededBeforePass2: true,
    },
    {
      id: 'bg-rov-rov',
      term: 'Route origin validation',
      definition: 'Rejecting route announcements whose origin contradicts the signed records.',
      pointer: 'Tutorial: routing security primer, part 2 (synthetic pointer)',
      pointerKind: 'tutorial',
      neededBeforePass2: true,
    },
    {
      id: 'bg-rov-traceroute',
      term: 'Traceroute',
      definition: 'A tool that reveals the forward path of packets hop by hop.',
      pointer: 'Definition: measurement glossary (synthetic pointer)',
      pointerKind: 'definition',
      neededBeforePass2: false,
    },
  ],
  fiveCs: {
    category: 'Internet measurement study.',
    context: 'Builds on control-plane studies of route validation; related to solberg2020operating and kostopoulou2024simulating.',
    correctness: 'Relies on paired prefixes being treated identically apart from validation.',
    contributions: 'A data-plane method for attributing enforcement to transit networks and a new estimate of deployment.',
    clarity: 'Clear; Table 1 summarises the main breakdown.',
  },
  plan: ['Check how attribution handles asymmetric paths.', 'Compare 31 percent with the per-size table.'],
  ladder: {
    'rov-s1': [
      {
        question: 'Why is enforcement hard to observe from routing tables?',
        rung: 'why-hard',
        expected: ['policy', 'looks the same', 'ignores'],
        supportQuote:
          'Enforcement is not: a network that validates routes but still prefers an invalid route for policy reasons looks the same in routing tables as one that ignores validation entirely.',
      },
    ],
    'rov-s2': [
      {
        question: 'What is the key idea of the method?',
        rung: 'key-idea',
        expected: ['two prefixes', 'valid', 'invalid', 'same origin'],
        supportQuote: 'We announce two prefixes from the same origin network.',
      },
    ],
    'rov-s3': [
      {
        question: 'Which networks are most likely to enforce validation?',
        rung: 'evidence',
        expected: ['large', '58 percent'],
        supportQuote: 'Large transit providers were more likely to enforce validation than regional networks',
      },
    ],
  },
  nuggets: [
    {
      kind: 'method',
      text: 'Attribute filtering to a network by comparing paths to a valid and an invalid prefix from the same origin.',
      quote: 'A network that enforces validation drops the test route but keeps the control route.',
      pieceId: 'rov-s2',
    },
  ],
  openProblems: [{ title: 'Enforcement outside well-connected regions', why: 'Vantage points are concentrated, which may overstate deployment.', nuggetIndex: 0 }],
  rebuildChecklist: { leftOut: ['The four-repetition consistency rule.'], notChallenged: ['Identical treatment of the two prefixes.'] },
  critical: {
    strengths: [
      {
        text: 'Consistency requirement reduces false attribution.',
        quote: 'To reduce false attribution we repeat each measurement four times over two weeks and require consistent results in at least three of them.',
        pieceId: 'rov-s2',
      },
    ],
    weaknesses: [
      {
        text: 'Forward-path only.',
        quote: 'Traceroute reveals the forward path only, and asymmetric routing can hide where a route was dropped.',
        pieceId: 'rov-s4',
      },
    ],
    questions: ['How many networks were excluded by the five-path rule?'],
  },
  misleadingSummary: {
    summary: 'Most transit networks now enforce route origin validation. Large providers enforce it more often.',
    unsupportedSentenceIndex: 0,
    reason: 'The paper reports 31 percent of probed transit networks, not most.',
  },
};

const CDN_SEED: AiSeed = {
  highlights: [
    {
      pieceId: 'cdn-s1',
      category: 'question',
      quote: 'We set out to measure both ratios from outside the network, using only what a client can observe, and to explain why they differ between regions of the same provider.',
    },
    {
      pieceId: 'cdn-abs',
      category: 'claim',
      quote: 'Hit ratios differ by up to 23 points between regions, and most of the difference is explained by the share of long-tail objects in each region\u2019s demand.',
    },
    {
      pieceId: 'cdn-s2',
      category: 'assumption',
      quote: 'We assume that the header reports the status of the edge cache that served the request and not of an intermediate tier.',
    },
    {
      pieceId: 'cdn-s3',
      category: 'evidence',
      quote: 'The byte hit ratio ranged from 65 percent in region E to 88 percent in region A, a difference of 23 points.',
    },
    {
      pieceId: 'cdn-s3',
      category: 'evidence',
      quote: 'On the four days with the largest spikes, the byte hit ratio in region C fell by up to 14 points for one to two hours before recovering',
    },
  ],
  background: [
    {
      id: 'bg-cdn-bhr',
      term: 'Byte versus object hit ratio',
      definition: 'Share of bytes versus share of requests served from the cache.',
      pointer: 'Paper in your library: Byte or Object Hit Ratio? (natarajan2019metric)',
      pointerKind: 'definition',
      neededBeforePass2: true,
    },
    {
      id: 'bg-cdn-longtail',
      term: 'Long-tail objects',
      definition: 'Objects requested rarely, which together make up much of a catalogue.',
      pointer: 'Talk: workload modelling basics, lecture 1 (synthetic pointer)',
      pointerKind: 'talk',
      neededBeforePass2: false,
    },
    {
      id: 'bg-cdn-status',
      term: 'Cache status headers',
      definition: 'Response headers in which a CDN reports whether a request was a hit or a miss.',
      pointer: 'Definition: HTTP caching glossary (synthetic pointer)',
      pointerKind: 'definition',
      neededBeforePass2: false,
    },
  ],
  fiveCs: {
    category: 'Measurement study.',
    context: 'Motivates admission work such as varga2025lattice; related to natarajan2019metric.',
    correctness: 'Depends on cache status headers reporting the edge tier.',
    contributions: 'Regional hit ratios over eight weeks and the long-tail explanation of their differences.',
    clarity: 'Clear and short.',
  },
  plan: ['Check the correlation claim against Figure 1.'],
  ladder: {
    'cdn-s1': [
      {
        question: 'Why can two hit ratios describe the same cache so differently?',
        rung: 'problem',
        expected: ['byte', 'object', 'video', 'small images'],
        supportQuote:
          'A byte hit ratio of 90 percent and an object hit ratio of 60 percent can describe the same cache when large video segments are popular and small images are not.',
      },
    ],
    'cdn-s2': [
      {
        question: 'How are hits classified?',
        rung: 'key-idea',
        expected: ['cache status header'],
        supportQuote: 'Each response carries a cache status header, which we use to classify hits and misses.',
      },
    ],
    'cdn-s3': [
      {
        question: 'What explains most of the regional variation?',
        rung: 'evidence',
        expected: ['long-tail', 'correlated', '-0.91'],
        supportQuote: 'The share of long-tail objects, those requested fewer than ten times a day, explained most of the variation',
      },
    ],
  },
  nuggets: [
    {
      kind: 'claim',
      text: 'Hit ratios drop during demand spikes, suggesting slow admission of newly popular objects.',
      quote: 'which suggests that newly popular objects were not admitted quickly enough.',
      pieceId: 'cdn-s3',
    },
  ],
  openProblems: [{ title: 'Admission speed during spikes', why: 'Spikes cost up to 14 points of byte hit ratio for hours.', nuggetIndex: 0 }],
  rebuildChecklist: { leftOut: ['Hourly variation within regions.'], notChallenged: ['Header semantics.'] },
  critical: {
    strengths: [
      {
        text: 'Reports both metrics per region.',
        quote: 'Object hit ratios were lower everywhere, between 52 and 71 percent',
        pieceId: 'cdn-s3',
      },
    ],
    weaknesses: [
      {
        text: 'One provider only.',
        quote: 'We measured one provider, and our conclusions about regional differences may not transfer to others.',
        pieceId: 'cdn-s4',
      },
    ],
    questions: ['Would a larger catalogue change the regional ordering?'],
  },
  misleadingSummary: {
    summary: 'Hit ratios differ between regions. Time of day is the main cause.',
    unsupportedSentenceIndex: 1,
    reason: 'The paper attributes most variation to the long-tail share; time of day mattered less.',
  },
};

export const AI_SEED: Record<string, AiSeed> = {
  'w-lattice': LATTICE_SEED,
  'wp-lattice': LATTICE_SEED,
  'w-hashring': HASHRING_SEED,
  'w-rov': ROV_SEED,
  'w-cdnmeasure': CDN_SEED,
};

// ---------------------------------------------------------------- citation graph

type EdgeInput = Omit<CitationEdge, 'id'>;
const cites = (from: string, to: string): EdgeInput => ({ from, to, kind: 'cites', source: 'local references', evidence: 'reference-matched' });
const asserted = (from: string, to: string): EdgeInput => ({ from, to, kind: 'cites', source: 'OpenAlex (simulated)', evidence: 'provider-asserted' });

const EDGE_INPUTS: EdgeInput[] = [
  // Lattice references
  cites('w-lattice', 'w-hashring'),
  cites('w-lattice', 'w-cdnmeasure'),
  cites('w-lattice', 'w-burstmodel'),
  cites('w-lattice', 'w-secondhit'),
  cites('w-lattice', 'w-sizeaware'),
  cites('w-lattice', 'w-learnedevict'),
  cites('w-lattice', 'w-sketch'),
  cites('w-lattice', 'w-flash'),
  cites('w-lattice', 'w-hitmetrics'),
  // Others
  cites('w-cdnmeasure', 'w-hitmetrics'),
  cites('w-cdnmeasure', 'w-secondhit'),
  cites('w-cdnmeasure', 'w-flash'),
  cites('w-burstmodel', 'w-flash'),
  cites('w-burstmodel', 'w-queue'),
  cites('w-burstmodel', 'w-cdnmeasure'),
  cites('w-sizeaware', 'w-secondhit'),
  cites('w-sizeaware', 'w-sketch'),
  cites('w-learnedevict', 'w-sizeaware'),
  cites('w-learnedevict', 'w-cdnmeasure'),
  cites('w-ringmulti', 'w-hashring'),
  cites('w-hashring', 'w-queue'),
  cites('w-rov', 'w-rpkiops'),
  cites('w-rov', 'w-bgpleak'),
  cites('w-rovsim', 'w-rov'),
  cites('w-rovsim', 'w-rpkiops'),
  cites('w-quic', 'w-cdnmeasure'),
  cites('w-quic', 'w-anycast'),
  cites('w-fairness', 'w-lattice'),
  cites('w-fairness', 'w-sizeaware'),
  cites('w-draft', 'w-lattice'),
  cites('w-draft', 'w-learnedevict'),
  cites('w-thesis', 'w-secondhit'),
  cites('w-thesis', 'w-sketch'),
  cites('w-tracegen', 'w-burstmodel'),
  cites('w-tracegen', 'w-cdnmeasure'),
  cites('w-nokey', 'w-burstmodel'),
  cites('w-cdnsurvey', 'w-cdnmeasure'),
  // Provider assertions not yet matched to local reference lists
  asserted('w-rpkiops', 'w-bgpleak'),
  asserted('w-flash', 'w-queue'),
  asserted('w-anycast', 'w-hitmetrics'),
  asserted('w-lattice', 'w-tracegen'),
  // Computed similarity (never drawn as citations)
  { from: 'w-lattice', to: 'w-sizeaware', kind: 'similar', source: 'local text similarity', evidence: 'computed', score: 0.82 },
  { from: 'w-rov', to: 'w-rovsim', kind: 'similar', source: 'local text similarity', evidence: 'computed', score: 0.88 },
  { from: 'w-hashring', to: 'w-ringmulti', kind: 'similar', source: 'local text similarity', evidence: 'computed', score: 0.79 },
  { from: 'w-burstmodel', to: 'w-flash', kind: 'similar', source: 'local text similarity', evidence: 'computed', score: 0.64 },
  // Researcher-made links
  { from: 'w-lattice', to: 'w-secondhit', kind: 'researcher', source: 'm-ada', evidence: 'human', label: 'extends' },
  { from: 'w-learnedevict', to: 'w-lattice', kind: 'researcher', source: 'm-ada', evidence: 'human', label: 'contradicts' },
  // Pending AI suggestions
  { from: 'w-nokey', to: 'w-lattice', kind: 'ai-suggested', source: 'Simulated AI', evidence: 'pending', label: 'motivates' },
  { from: 'w-fairness', to: 'w-cdnsurvey', kind: 'ai-suggested', source: 'Simulated AI', evidence: 'pending', label: 'uses data from' },
  // Personal workspace
  cites('wp-proposal', 'wp-lattice'),
  cites('wp-proposal', 'wp-online'),
  cites('wp-proposal', 'wp-hashing'),
];

export const EDGES: CitationEdge[] = EDGE_INPUTS.map((e, i) => ({ id: `e-${String(i + 1).padStart(3, '0')}`, ...e }));

// ---------------------------------------------------------------- discovery results (session-only)

type ExtInput = Omit<ExternalWork, 'id'> & { key: string };
const ext = (e: ExtInput): ExternalWork => {
  const { key, ...rest } = e;
  return { id: `x-${key}`, ...rest };
};

export const EXTERNAL: ExternalWork[] = [
  ext({ key: 'adaptadm', title: 'Adaptive Admission Thresholds for Hybrid DRAM-Flash Caches', authors: [A('Mateo', 'Ricci'), A('Sun-mi', 'Choi')], year: 2023, venue: 'Journal of Distributed Caching', doi: '10.5555/rb.2023.0301', citationCount: 46, openAccess: 'open', reason: 'Cited by both Lattice and Size-Aware Frequency Filters', relation: 'shared-reference', connectsTo: ['w-lattice', 'w-sizeaware'], duplicateOf: null, score: 0.91, topics: ['caching'] }),
  ext({ key: 'ghostcache', title: 'Ghost Entries: Remembering Evicted Objects Cheaply', authors: [A('Harriet', 'Lowe'), A('Yusuf', 'Demir')], year: 2016, venue: 'Workshop on Storage for Networked Services', doi: '10.5555/rb.2016.0077', citationCount: 210, openAccess: 'closed', reason: 'Referenced by Lattice; not in your library', relation: 'reference', connectsTo: ['w-lattice'], duplicateOf: null, score: 0.84, topics: ['caching'] }),
  ext({ key: 'burstwin', title: 'Window Sizes for Online Popularity Estimation', authors: [A('Anouk', 'de Vries'), A('Kenji', 'Morimoto')], year: 2021, venue: 'Performance Modelling Letters', doi: '10.5555/rb.2021.0420', citationCount: 33, openAccess: 'open', reason: 'Referenced by Lattice and Modelling Request Bursts', relation: 'shared-reference', connectsTo: ['w-lattice', 'w-burstmodel'], duplicateOf: null, score: 0.86, topics: ['workload-modeling'] }),
  ext({ key: 'latticeft', title: 'Fine-Tuning Learned Admission for Multi-Tenant Edges', authors: [A('Ines', 'Varga'), A('Omar', 'Saleh')], year: 2026, venue: 'arXiv preprint', arxiv: '2609.01877', citationCount: 2, openAccess: 'open', reason: 'Cites Lattice; same first author', relation: 'citing', connectsTo: ['w-lattice'], duplicateOf: null, score: 0.88, topics: ['caching', 'learned-policies'] }),
  ext({ key: 'admitbench', title: 'AdmitBench: A Benchmark for Cache Admission Policies', authors: [A('Gabriel', 'Fontaine'), A('Nkechi', 'Obi')], year: 2026, venue: 'Workshop on Storage for Networked Services', doi: '10.5555/rb.2026.0019', citationCount: 5, openAccess: 'open', reason: 'Cites Lattice and Second-Hit Admission', relation: 'citing', connectsTo: ['w-lattice', 'w-secondhit'], duplicateOf: null, score: 0.83, topics: ['caching', 'measurement'] }),
  ext({ key: 'varga22', title: 'Request Features That Predict Reuse in Edge Caches', authors: [A('Ines', 'Varga'), A('Ruth', 'Abernathy')], year: 2022, venue: 'Workshop on Internet Measurement Methods (WIMM)', doi: '10.5555/rb.2022.0391', citationCount: 18, openAccess: 'unknown', reason: 'Same authors as Lattice', relation: 'same-author', connectsTo: ['w-lattice'], duplicateOf: null, score: 0.79, topics: ['caching', 'learned-policies'] }),
  ext({ key: 'asante24', title: 'Calibrating Synthetic Traces against Operator Summaries', authors: [A('Kwame', 'Asante')], year: 2024, venue: 'Journal of Internet Workloads', doi: '10.5555/rb.2024.0412', citationCount: 9, openAccess: 'open', reason: 'Same author as Lattice and TraceForge', relation: 'same-author', connectsTo: ['w-lattice', 'w-tracegen'], duplicateOf: null, score: 0.74, topics: ['workload-modeling'] }),
  ext({ key: 'edgeml26', title: 'Learned Caching in Production: Two Years of Lessons', authors: [A('Rosa', 'Lindgren'), A('Ibrahim', 'Toure')], year: 2026, venue: 'Proceedings of the Symposium on Networked Systems Practice (SNSP)', doi: '10.5555/rb.2026.0105', citationCount: 3, openAccess: 'closed', reason: 'Recent work on learned caching', relation: 'recent', connectsTo: ['w-lattice', 'w-learnedevict'], duplicateOf: null, score: 0.81, topics: ['caching', 'learned-policies'] }),
  ext({ key: 'rov26', title: 'Route Origin Validation Two Years On: A Data-Plane Follow-Up', authors: [A('Mariana', 'Teixeira'), A('Ola', 'Nordmann')], year: 2026, venue: 'Workshop on Internet Measurement Methods (WIMM)', doi: '10.5555/rb.2026.0144', citationCount: 1, openAccess: 'open', reason: 'Cites Who Drops Invalid Routes?; same first author', relation: 'citing', connectsTo: ['w-rov'], duplicateOf: null, score: 0.85, topics: ['rpki', 'routing', 'measurement'] }),
  ext({ key: 'aspa', title: 'Path Plausibility Checks Beyond Origin Validation', authors: [A('Viktor', 'Hollis'), A('Amara', 'Nwosu')], year: 2025, venue: 'Journal of Network Operations', doi: '10.5555/rb.2025.0233', citationCount: 14, openAccess: 'unknown', reason: 'Recent work citing RPKI operations', relation: 'recent', connectsTo: ['w-rpkiops', 'w-rov'], duplicateOf: null, score: 0.72, topics: ['rpki', 'bgp', 'security'] }),
  ext({ key: 'sketchdup', title: 'Compact Frequency Sketches for High-Rate Request Streams', authors: [A('Agnieszka', 'Wójcik'), A('Thomas', 'Ferreira')], year: 2015, venue: 'Journal of Stream Algorithms', doi: '10.5555/rb.2015.0060', citationCount: 402, openAccess: 'closed', reason: 'Referenced by Size-Aware Frequency Filters', relation: 'reference', connectsTo: ['w-sizeaware'], duplicateOf: 'w-sketch', score: 0.7, topics: ['caching'] }),
  ext({ key: 'flashdup', title: 'Anatomy of a Flash Crowd: Request Dynamics in the First Ten Minutes', authors: [A('Lucia', 'Ferrante'), A('Hamid', 'Jafari')], year: 2018, venue: 'Journal of Internet Workloads', doi: '10.5555/rb.2018.0025', citationCount: 167, openAccess: 'open', reason: 'Referenced by Modelling Request Bursts', relation: 'reference', connectsTo: ['w-burstmodel'], duplicateOf: 'w-flash', score: 0.68, topics: ['workload-modeling'] }),
  // Outside the reader's interests (well cited, far topics): cannot be silently hidden.
  ext({ key: 'lsm', title: 'Write Amplification in Log-Structured Merge Stores', authors: [A('Petra', 'Novak'), A('Jamal', 'Whitaker')], year: 2019, venue: 'Journal of Data Systems', doi: '10.5555/rb.2019.0512', citationCount: 640, openAccess: 'open', reason: 'Well cited, outside your interests: storage engines', relation: 'outside-interests', connectsTo: ['w-secondhit'], duplicateOf: null, score: 0.41, topics: ['databases'] }),
  ext({ key: 'servingml', title: 'Batching Strategies for Low-Latency Model Serving', authors: [A('Chiara', 'Bellini'), A('Rohan', 'Kapoor')], year: 2022, venue: 'Conference on Machine Learning Systems (fictional)', doi: '10.5555/rb.2022.0611', citationCount: 520, openAccess: 'open', reason: 'Well cited, outside your interests: ML systems', relation: 'outside-interests', connectsTo: ['w-lattice'], duplicateOf: null, score: 0.38, topics: ['ml-systems'] }),
  ext({ key: 'hcitrust', title: 'How Operators Decide to Trust Automated Policies', authors: [A('Ewa', 'Lindahl'), A('Marcus', 'Obeng')], year: 2021, venue: 'Symposium on Human Factors in Computing (fictional)', doi: '10.5555/rb.2021.0700', citationCount: 380, openAccess: 'closed', reason: 'Well cited, outside your interests: human factors', relation: 'outside-interests', connectsTo: ['w-learnedevict'], duplicateOf: null, score: 0.35, topics: ['hci'] }),
  ext({ key: 'energy', title: 'Energy Proportionality of Storage Servers', authors: [A('Bruno', 'Carvalho'), A('Lena', 'Hoffmann')], year: 2018, venue: 'Journal of Data Systems', doi: '10.5555/rb.2018.0450', citationCount: 455, openAccess: 'unknown', reason: 'Well cited, outside your interests: energy efficiency', relation: 'outside-interests', connectsTo: ['w-cdnmeasure'], duplicateOf: null, score: 0.33, topics: ['energy'] }),
  ext({ key: 'privacy', title: 'Privacy Leakage through Shared Caches', authors: [A('Noor', 'Al-Sayed'), A('Patrick', 'Ng')], year: 2020, venue: 'Journal of Network Operations', doi: '10.5555/rb.2020.0590', citationCount: 505, openAccess: 'open', reason: 'Well cited, outside your interests: privacy', relation: 'outside-interests', connectsTo: ['w-fairness'], duplicateOf: null, score: 0.36, topics: ['privacy'] }),
  // Random sample from below the ranking cut.
  ext({ key: 'rand1', title: 'Cache Warm-Up after Node Replacement', authors: [A('Ivo', 'Petrov')], year: 2020, venue: 'Workshop on Storage for Networked Services', doi: '10.5555/rb.2020.0801', citationCount: 11, openAccess: 'open', reason: 'Random sample below the cut (rank 47)', relation: 'random-below-cut', connectsTo: ['w-hashring'], duplicateOf: null, score: 0.22, topics: ['caching'] }),
  ext({ key: 'rand2', title: 'Measuring Prefix Hijack Duration', authors: [A('Selin', 'Aydın'), A('Jorge', 'Paredes')], year: 2019, venue: 'Workshop on Internet Measurement Methods (WIMM)', doi: '10.5555/rb.2019.0820', citationCount: 25, openAccess: 'unknown', reason: 'Random sample below the cut (rank 62)', relation: 'random-below-cut', connectsTo: ['w-bgpleak'], duplicateOf: null, score: 0.19, topics: ['bgp', 'security'] }),
  ext({ key: 'rand3', title: 'TTL Choices in Edge Caches', authors: [A('Mia', 'Schulz')], year: 2017, venue: 'Journal of Internet Workloads', doi: '10.5555/rb.2017.0830', citationCount: 8, openAccess: 'closed', reason: 'Random sample below the cut (rank 71)', relation: 'random-below-cut', connectsTo: ['w-cdnmeasure'], duplicateOf: null, score: 0.17, topics: ['cdn'] }),
  ext({ key: 'rand4', title: 'A Note on Hash Function Quality for Rings', authors: [A('Arash', 'Karimi')], year: 2018, venue: 'Journal of Distributed Caching', doi: '10.5555/rb.2018.0840', citationCount: 5, openAccess: 'open', reason: 'Random sample below the cut (rank 88)', relation: 'random-below-cut', connectsTo: ['w-hashring'], duplicateOf: null, score: 0.14, topics: ['consistent-hashing'] }),
  ext({ key: 'rand5', title: 'Queue Length Signals for Overload Detection', authors: [A('Zanele', 'Dlamini'), A('Tim', 'Becker')], year: 2021, venue: 'Performance Modelling Letters', doi: '10.5555/rb.2021.0850', citationCount: 13, openAccess: 'open', reason: 'Random sample below the cut (rank 93)', relation: 'random-below-cut', connectsTo: ['w-queue'], duplicateOf: null, score: 0.12, topics: ['queueing'] }),
];

// ---------------------------------------------------------------- simulated Zotero library

export interface ZoteroCollectionNode {
  key: string;
  name: string;
  children: ZoteroCollectionNode[];
  itemKeys: string[];
}

export interface ZoteroItem {
  key: string;
  title: string;
  authors: Author[];
  year: number;
  venue: string;
  doi?: string;
  citationKey: string;
  keySource: 'zotero-native' | 'better-bibtex' | 'extra-field';
  /** Set when Better BibTeX exports a different key than Zotero's native field. */
  bbtKey?: string;
  hasPdf: boolean;
  notes: number;
  annotations: number;
  tags: string[];
  duplicateOfWorkId: string | null;
  entryType: Work['entryType'];
}

const zi = (
  key: string,
  title: string,
  authors: Author[],
  year: number,
  venue: string,
  citationKey: string,
  extra: Partial<ZoteroItem> = {},
): ZoteroItem => ({
  key,
  title,
  authors,
  year,
  venue,
  doi: `10.5555/rb.${year}.9${key.slice(-3)}`,
  citationKey,
  keySource: 'zotero-native',
  hasPdf: true,
  notes: 0,
  annotations: 0,
  tags: [],
  duplicateOfWorkId: null,
  entryType: 'article',
  ...extra,
});

export const ZOTERO_FIXTURE: {
  libraries: { id: string; name: string; kind: 'personal' | 'group'; collections: ZoteroCollectionNode[] }[];
  items: ZoteroItem[];
} = {
  libraries: [
    {
      id: 'zl-personal',
      name: 'My Library',
      kind: 'personal',
      collections: [
        {
          key: 'ZC1',
          name: 'Thesis',
          itemKeys: ['ZI001', 'ZI002'],
          children: [
            {
              key: 'ZC2',
              name: 'Admission policies',
              itemKeys: ['ZI003', 'ZI004', 'ZI005'],
              children: [{ key: 'ZC3', name: 'Learned policies', itemKeys: ['ZI006', 'ZI007', 'ZI008'], children: [] }],
            },
            {
              key: 'ZC4',
              name: 'Measurement',
              itemKeys: ['ZI009', 'ZI010', 'ZI011', 'ZI006'],
              children: [{ key: 'ZC5', name: 'Hit ratio studies', itemKeys: ['ZI012', 'ZI013'], children: [] }],
            },
          ],
        },
        { key: 'ZC6', name: 'Teaching', itemKeys: ['ZI014', 'ZI015'], children: [] },
        { key: 'ZC7', name: 'To read', itemKeys: ['ZI016'], children: [] },
      ],
    },
    {
      id: 'zl-group',
      name: 'Systems Reading Club (Zotero group)',
      kind: 'group',
      collections: [
        { key: 'ZG1', name: 'Autumn term', itemKeys: ['ZI017', 'ZI018'], children: [] },
        { key: 'ZG2', name: 'Routing security', itemKeys: ['ZI019', 'ZI020'], children: [] },
      ],
    },
  ],
  items: [
    zi('ZI001', 'Learned Admission at the Edge: Open Questions', [A('Ada', 'Vance')], 2026, 'Personal notes', 'vance2026questions', { entryType: 'misc', notes: 3 }),
    zi('ZI002', 'A Survey of Cache Admission Control', [A('Rebecca', 'Holm'), A('Yaw', 'Darko')], 2022, 'Journal of Distributed Caching', 'holm2022survey', { notes: 1, annotations: 12, tags: ['survey'] }),
    zi('ZI003', 'Revisiting Second-Hit Admission for Flash-Backed Web Caches', [A('Olumide', 'Adeyemi'), A('Grace', 'Whitfield')], 2017, 'Workshop on Storage for Networked Services', 'adeyemi2017secondhit', {
      doi: '10.5555/rb.2017.0044',
      duplicateOfWorkId: 'w-secondhit',
      entryType: 'inproceedings',
      annotations: 4,
    }),
    zi('ZI004', 'Probabilistic Admission with Bloom Filters', [A('Elias', 'Varga'), A('Nora', 'Quinn')], 2018, 'Performance Modelling Letters', 'varga2018bloom', {
      keySource: 'better-bibtex',
      bbtKey: 'varga2018probabilistic',
      annotations: 2,
    }),
    zi('ZI005', 'Size Matters: Admission for Large Objects', [A('Ken', 'Abara')], 2019, 'Workshop on Storage for Networked Services', 'abara2019size', { entryType: 'inproceedings', hasPdf: false, tags: ['no-pdf'] }),
    zi('ZI006', 'Online Reuse Prediction for Web Objects', [A('Sara', 'Lindholm'), A('Akira', 'Fujita')], 2024, 'Journal of Internet Workloads', 'lindholm2024reuse', { notes: 2, annotations: 7, tags: ['key-paper'] }),
    zi('ZI007', 'Gradient Boosting on a Budget', [A('Paulo', 'Mendes')], 2021, 'Journal of Efficient Learning (fictional)', 'mendes2021budget', { keySource: 'extra-field' }),
    zi('ZI008', 'Policy Distillation for Caches', [A('Yuki', 'Hara'), A('Daniel', 'Brook')], 2023, 'arXiv preprint', 'hara2023distillation', { entryType: 'misc' }),
    zi('ZI009', 'Anycast Catchments and Cache Placement', [A('Helga', 'Sigurdardottir'), A('Moses', 'Kiprono')], 2022, 'Workshop on Internet Measurement Methods (WIMM)', 'sigurdardottir2022anycast', {
      doi: '10.5555/rb.2022.0188',
      duplicateOfWorkId: 'w-anycast',
      entryType: 'inproceedings',
    }),
    zi('ZI010', 'Passive Measurement of Edge Latency', [A('Fiona', 'MacLeod')], 2020, 'Journal of Network Operations', 'macleod2020passive'),
    zi('ZI011', 'Sampling Bias in CDN Vantage Points', [A('Diego', 'Arroyo'), A('Leah', 'Stein')], 2022, 'Workshop on Internet Measurement Methods (WIMM)', 'arroyo2022sampling', { entryType: 'inproceedings', notes: 1 }),
    zi('ZI012', 'Hit Ratios in Mobile Edge Networks', [A('Wanjiru', 'Kamau')], 2023, 'Journal of Internet Workloads', 'kamau2023mobile', { annotations: 3 }),
    zi('ZI013', 'Long-Tail Demand and Cache Efficiency', [A('Oskar', 'Lund'), A('Maya', 'Chen')], 2019, 'Performance Modelling Letters', 'lund2019longtail'),
    zi('ZI014', 'Teaching Caching with Simulators', [A('Grace', 'Okeke')], 2020, 'Workshop on Systems Education (fictional)', 'okeke2020teaching', { entryType: 'inproceedings' }),
    zi('ZI015', 'Exercises in Queueing Theory', [A('Henrik', 'Dahl')], 2015, 'Course notes', 'dahl2015exercises', { entryType: 'misc' }),
    zi('ZI016', 'Admission under Memory Pressure', [A('Leila', 'Haddad'), A('Owen', 'Burke')], 2025, 'Journal of Distributed Caching', 'haddad2025pressure', { tags: ['to-read'] }),
    zi('ZI017', 'Cooperative Caching among Edge Sites', [A('Jun', 'Watanabe'), A('Ama', 'Boateng')], 2021, 'Journal of Distributed Caching', 'watanabe2021cooperative', { notes: 4 }),
    zi('ZI018', 'Discussion Notes: Eviction versus Admission', [{ given: '', family: 'Systems Reading Club', corporate: true }], 2026, 'Reading club notes', 'club2026notes', { entryType: 'misc', notes: 6 }),
    zi('ZI019', 'Signed Route Records in Practice', [A('Ilse', 'Janssen')], 2021, 'Journal of Network Operations', 'janssen2021signed'),
    zi('ZI020', 'Detecting Forged Origins with Machine Learning', [A('Amir', 'Rostami'), A('Kate', 'Fisher')], 2024, 'Workshop on Internet Measurement Methods (WIMM)', 'rostami2024forged', { entryType: 'inproceedings', hasPdf: false }),
  ],
};
