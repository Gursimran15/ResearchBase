// Adding a paper by DOI or arXiv identifier in the core (REQ-LIB-02): the answer of the metadata service, already
// parsed and checked by the domain (biblio/identifiers, checkRecord), planned like a one-record bibliography file so
// that duplicates are found the same way (REQ-LIB-04) and the user decides on them the same way.
import { planFileImport, type FilePlan, type MatchableWork } from '@researchbase/domain/biblio/fileImport';
import type { Identifier, LookupResult } from '@researchbase/domain/biblio/identifiers';
import type { IdentifierLookupView } from '@researchbase/domain/client';
import type { Id, Work } from '@researchbase/domain/types';

export interface StoredLookup {
  label: string;
  importedFrom: Work['importedFrom'];
  plan: FilePlan;
  view: IdentifierLookupView;
}

const SERVICE = { doi: { name: 'Crossref', host: 'api.crossref.org' }, arxiv: { name: 'arXiv', host: 'export.arxiv.org' } } as const;

/** Where an identifier is sent and what is sent, in words for the dialog before anything is sent. */
export function lookupDestination(id: Identifier): { service: string; host: string; also?: string } {
  const s = SERVICE[id.kind];
  // A DOI that Crossref does not know is asked of doi.org, to tell an unregistered one from a wrong one (Run 4 W1.7).
  return { service: s.name, host: s.host, ...(id.kind === 'doi' ? { also: 'doi.org, only if Crossref does not know the DOI' } : {}) };
}

export function planLookup(planId: Id, result: LookupResult & { identifier: Identifier }, works: readonly MatchableWork[], titleOf: (workId: Id) => string): StoredLookup {
  const record = result.record!;
  const plan = planFileImport([record], works);
  const it = plan.items[0]!;
  const id = result.identifier;
  const view: IdentifierLookupView = {
    planId,
    identifier: id,
    service: SERVICE[id.kind].name,
    record: {
      title: record.title, authors: record.authors.map((a) => (a.given ? `${a.given} ${a.family}` : a.family)), year: record.year, venue: record.venue,
      entryType: record.entryType, status: record.status, doi: record.doi ?? null, arxiv: record.arxiv ?? null, abstract: record.abstract.slice(0, 2000),
    },
    warnings: result.warnings.slice(0, 50),
    kind: it.kind === 'repeated' ? 'new' : it.kind,
    matches: it.kind === 'candidate' ? it.matches.map((m) => ({ ...m, title: titleOf(m.workId) })) : [],
  };
  return { label: `${id.kind === 'doi' ? 'DOI' : 'arXiv'} ${id.value}`, importedFrom: id.kind, plan, view };
}
