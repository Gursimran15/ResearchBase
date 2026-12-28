import { ARXIV_PATTERN, DOI_PATTERN } from '../biblio/authors';
import type { WorkPatch } from '../client';
import { normTitle } from '../biblio/zoteroPlan';
import { canonical } from '../sync/merge';
import { OPTIONAL_TEXT, type OptionalText } from '../biblio/fields';
import type { Author, Work } from '../types';

/** The details a person edits, and what a paper needs to take them. */
export type EditableWork = Pick<Work, 'title' | 'authors' | 'citationKey' | 'venue' | 'year' | 'status' | 'statusConfirmed' | 'entryType' | 'keyAliases' | 'keySource' | 'editors' | OptionalText> & { abstract?: string; openalex?: string };

type Field = keyof WorkPatch;
/** A detail as a form shows it, so that one never given and an empty one are the same. */
const shown = (w: Readonly<WorkPatch>, f: Field): unknown => w[f] ?? (f === 'authors' || f === 'editors' ? [] : f === 'year' ? null : f === 'status' ? 'unknown' : f === 'entryType' ? 'misc' : '');
const same = (a: Readonly<WorkPatch>, b: Readonly<WorkPatch>, f: Field) => canonical(shown(a, f)) === canonical(shown(b, f));

/** Of what a form holds, only what the person changed since it opened: the rest may be older than the paper is now. */
export function changedDetails(opened: WorkPatch, now: WorkPatch): WorkPatch {
  return Object.fromEntries((Object.keys(now) as Field[]).filter((f) => !same(opened, now, f)).map((f) => [f, now[f]])) as WorkPatch;
}

/** The details a person changes that are not as they saw them any more, and not what they want them to be either. */
export function changedMeanwhile(w: EditableWork, patch: WorkPatch, seen: WorkPatch): Field[] {
  return (Object.keys(patch) as Field[]).filter((f) => !same(w, seen, f) && !same(w, patch, f));
}

/**
 * A paper with edited details checked and tidied, or why they cannot be saved. The same for every library. A status in it
 * is the word of the person who saves it, also where it is the one the paper had (U-24).
 */
export function applyWorkPatch<W extends EditableWork>(w: W, patch: WorkPatch, at: string = new Date().toISOString()): { ok: true; work: W } | { ok: false; problem: string } {
  const no = (problem: string) => ({ ok: false as const, problem });
  const next: W = { ...w, ...patch };
  if (patch.status === 'unknown') delete next.statusConfirmed;
  else if (patch.status !== undefined) next.statusConfirmed = { status: patch.status, at };
  if (patch.title !== undefined) next.title = patch.title.trim().slice(0, 1000) || w.title;
  const names = (as: readonly Author[]) => as.map((a) => ({ given: a.given.trim(), family: a.family.trim(), ...(a.corporate ? { corporate: true } : {}) })).filter((a) => a.family);
  if (patch.authors !== undefined) next.authors = names(patch.authors);
  if (patch.editors !== undefined) next.editors = names(patch.editors);
  if (!next.editors?.length) delete next.editors;
  for (const k of OPTIONAL_TEXT) if (k !== 'doi' && k !== 'arxiv' && patch[k] !== undefined) next[k] = patch[k].replace(/\s+/g, ' ').trim();
  if (patch.url !== undefined && next.url && !/^https?:\/\/\S+$/i.test(next.url)) return no('A link starts with http:// or https:// and has no spaces.');
  if (patch.venue !== undefined) next.venue = patch.venue.trim();
  if (patch.doi !== undefined) {
    const doi = patch.doi.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/i, '');
    if (doi && !DOI_PATTERN.test(doi)) return no('A DOI starts with 10. followed by a registrant code and a slash.');
    next.doi = doi;
  }
  if (patch.arxiv !== undefined) {
    const ax = patch.arxiv.trim().replace(/^arxiv:/i, '').replace(/v\d+$/, '');
    if (ax && !ARXIV_PATTERN.test(ax)) return no('An arXiv identifier looks like 2507.01234 or math.GT/0309136.');
    next.arxiv = ax;
  }
  if (patch.abstract !== undefined) next.abstract = patch.abstract.trim().slice(0, 20_000);
  if (patch.openalex !== undefined && patch.openalex && !/^W\d{1,15}$/.test(patch.openalex)) return no('An identifier of OpenAlex looks like W2741809807.');
  // It was found by the title: under another title it may be another paper's.
  if (!next.openalex || (patch.openalex === undefined && normTitle(next.title) !== normTitle(w.title))) delete next.openalex;
  if (patch.citationKey !== undefined) {
    const key = patch.citationKey.trim();
    if (!/^[A-Za-z0-9_:.\-]+$/.test(key)) return no('A citation key may contain letters, digits and _ : . - only.');
    next.citationKey = key;
    if (key !== w.citationKey) {
      next.keyAliases = [...new Set([...w.keyAliases, w.citationKey])].filter((k) => k && k !== key);
      next.keySource = 'user';
    }
  }
  if (patch.year !== undefined && patch.year !== null && (!Number.isInteger(patch.year) || patch.year < 1000 || patch.year > 2200)) return no('The year must be a whole number such as 2024.');
  for (const k of OPTIONAL_TEXT) if (!next[k]) delete next[k];
  return { ok: true, work: next };
}
