import { isConfirmed, isPublic, paperMode, strictest, strictness } from '../ai/privacy';
import { isProvisionalKey } from '../biblio/bibtex';
import type { AiPrivacyMode, IsoDate, Work } from '../types';

/**
 * Two records of one paper become one (U-01, U-36). Each field is taken on its own: an empty one is filled from the
 * other record, and checked details are preferred to details nobody has checked. The stricter publication status and
 * the stricter AI rule stay, unless the person chooses otherwise. Pure: the core moves files, notes and places.
 */
export const MERGE_FIELDS = ['title', 'authors', 'year', 'venue', 'entryType', 'volume', 'number', 'pages', 'publisher', 'series', 'editors', 'doi', 'arxiv', 'url', 'abstract'] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];
export type MergeSide = 'keep' | 'other';
/** What the person chose in the dialog; a field that is not named follows the rules here. */
export type MergeChoices = Partial<Record<MergeField | 'status' | 'citationKey', MergeSide>>;

export interface MergedWork {
  work: Work;
  /** Where each value came from. */
  from: Record<MergeField | 'status' | 'citationKey', MergeSide>;
}

const isEmpty = (w: Work, f: MergeField): boolean => {
  const v = w[f];
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (f === 'entryType' && v === 'misc') || (f === 'title' && !String(v).trim());
};

/** The record whose status stays: the stricter one, then the one a person confirmed, then the one with checked details. */
export function stricterStatus(keep: Work, other: Work): MergeSide {
  const by = [
    strictness(keep.status) - strictness(other.status),
    Number(isConfirmed(keep)) - Number(isConfirmed(other)),
    Number(!keep.metadataReview) - Number(!other.metadataReview),
  ].find((d) => d !== 0) ?? 0;
  return by < 0 ? 'other' : 'keep';
}

export function mergeWorks(keep: Work, other: Work, choices: MergeChoices, now: IsoDate): MergedWork {
  const sides: Record<MergeSide, Work> = { keep, other };
  const from = {} as MergedWork['from'];
  const work: Work = { ...keep };
  for (const f of MERGE_FIELDS) {
    const better = !!keep.metadataReview && !other.metadataReview && !isEmpty(other, f);
    const side = choices[f] ?? (isEmpty(keep, f) && !isEmpty(other, f) ? 'other' : better ? 'other' : 'keep');
    from[f] = side;
    const v = sides[side][f];
    if (v === undefined) delete (work as unknown as Record<string, unknown>)[f];
    else (work as unknown as Record<string, unknown>)[f] = Array.isArray(v) ? v.map((a) => ({ ...a })) : v;
  }

  // Each value keeps where it came from (Run 4 W1).
  const fieldSources: NonNullable<Work['fieldSources']> = {};
  for (const f of MERGE_FIELDS) { const s = sides[from[f]].fieldSources?.[f]; if (s) fieldSources[f] = s; }
  if (Object.keys(fieldSources).length) work.fieldSources = fieldSources; else delete work.fieldSources;

  // What OpenAlex calls it belongs to the title.
  const known = sides[from.title].openalex ?? keep.openalex ?? other.openalex;
  if (known) work.openalex = known; else delete work.openalex;

  // Details stay marked while the title or the authors are still what nobody has checked.
  const open = (['title', 'authors'] as const).map((f) => sides[from[f]].metadataReview).find(Boolean);
  if (open) work.metadataReview = open;
  else delete work.metadataReview;

  const stricter = stricterStatus(keep, other);
  from.status = choices.status ?? stricter;
  const said = sides[from.status];
  work.status = said.status;
  // To take the less strict status is to say that the paper has it; otherwise the confirmation goes with the status.
  const opened = from.status !== stricter && strictness(said.status) < strictness(sides[stricter].status) && said.status !== 'unknown';
  if (opened) work.statusConfirmed = { status: said.status, at: now };
  else if (isConfirmed(said)) work.statusConfirmed = { ...said.statusConfirmed! };
  else delete work.statusConfirmed;

  // A record without a rule of its own has the one that the status of the merged paper gives.
  const rules = [keep.aiPolicy, other.aiPolicy];
  delete work.aiPolicy;
  if (rules.some((r) => r !== undefined)) {
    const usual: AiPrivacyMode = paperMode(work);
    work.aiPolicy = strictest(rules.map((r) => r ?? usual));
  }

  const realKey = (w: Work) => !!w.citationKey && !isProvisionalKey(w.citationKey, w.authors);
  from.citationKey = choices.citationKey ?? ((realKey(other) && !realKey(keep)) || (!keep.citationKey && other.citationKey) ? 'other' : 'keep');
  work.citationKey = sides[from.citationKey].citationKey;
  work.keySource = sides[from.citationKey].keySource;
  // Every key either record had goes on meaning this paper.
  work.keyAliases = [...new Set([...keep.keyAliases, keep.citationKey, other.citationKey, ...other.keyAliases])].filter((k) => k && k !== work.citationKey);
  work.tags = [...new Set([...keep.tags, ...other.tags])];
  work.citationCount = keep.citationCount ?? other.citationCount;
  work.topics = keep.topics.length ? keep.topics : other.topics;
  return { work, from };
}

/** Whether a merge would let more leave this computer than one of the two records allowed: the dialog says so. */
export function mergeOpens(keep: Work, other: Work, merged: Work): boolean {
  return isPublic(merged) && !(isPublic(keep) && isPublic(other));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The kept record as it was before the merge, with what was changed since: a field that still has the value the merge
 * gave it goes back, any other is the person's own and stays.
 */
export function unmergeWork(now: Work, before: Work, after: Work): Work {
  const out = { ...now } as Record<string, unknown>;
  const [was, gave] = [before, after] as unknown as Record<string, unknown>[];
  // The status and the person's word on it are one thing: both go back, or both stay (M51-10).
  const said = same([now.status, now.statusConfirmed], [after.status, after.statusConfirmed]);
  for (const k of new Set([...Object.keys(was!), ...Object.keys(gave!)])) {
    if (k === 'tags' || k === 'keyAliases' || (k === 'status' || k === 'statusConfirmed' ? !said : !same(out[k], gave![k]))) continue;
    if (was![k] === undefined) delete out[k];
    else out[k] = was![k];
  }
  // Lists: what the merge added goes, what was added since stays.
  for (const k of ['tags', 'keyAliases'] as const) {
    const added = new Set(after[k].filter((x) => !before[k].includes(x)));
    out[k] = now[k].filter((x) => !added.has(x));
  }
  return out as unknown as Work;
}
