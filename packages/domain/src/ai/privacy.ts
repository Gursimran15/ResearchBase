import type { AiPrivacyMode, IsoDate, PublicationStatus } from '../types';

/** Where an answer is computed. `local` is this computer, `lab` a server the reader's institution runs. */
export type AiPlace = 'local' | 'lab' | 'cloud';

/** From the strictest to the widest. */
export const AI_MODES: readonly AiPrivacyMode[] = ['disabled', 'local-only', 'lab-only', 'cloud-confirm', 'cloud-allowed'];

export const isAiMode = (v: unknown): v is AiPrivacyMode => (AI_MODES as readonly unknown[]).includes(v);

/** The strictest rule wins: the reader's own, the paper's, and that of every project it is in (REQ-AI-03). */
export function strictest(modes: readonly AiPrivacyMode[]): AiPrivacyMode {
  return AI_MODES[Math.min(...modes.map((m) => Math.max(0, AI_MODES.indexOf(m))))] ?? 'disabled';
}

/** The parts of a paper that say whether it is public. */
export interface PublicState {
  status: PublicationStatus;
  /**
   * That a person said so themselves, and which status they meant: it counts only for that one. A record can get its
   * status from one computer and this from another, or a new status from a version that does not know this field.
   */
  statusConfirmed?: { status: PublicationStatus; at: IsoDate };
}

/** Whether a person said that the paper has the status it has now. */
export const isConfirmed = (work: PublicState): boolean => work.status !== 'unknown' && work.statusConfirmed?.status === work.status;

/** A paper is public only where a person confirmed a status that says so. A guess never opens a gate. */
export function isPublic(work: PublicState): boolean {
  return isConfirmed(work) && (work.status === 'published' || work.status === 'accepted' || work.status === 'preprint');
}

/** Whether only the person's word on its status is missing: it has no rule of its own, and nothing says that it is not public. */
export const awaitsStatus = (work: PublicState & { aiPolicy?: unknown }): boolean =>
  !work.aiPolicy && work.status !== 'unpublished' && work.status !== 'under-review' && !isPublic(work);

/** Why a paper's content stays on this computer, in words for the screen; null where its state does not keep it here. */
export function keptByState(work: PublicState): string | null {
  if (work.status === 'unpublished' || work.status === 'under-review') return 'it is not public';
  return isPublic(work) ? null : 'nobody has confirmed that it is public';
}

/**
 * Why a paper's title and details stay out of searches that go to services outside, whoever asks (M51-01); null where
 * they may go. Without the person's word on its status only their own rule for a cloud model lets them.
 */
export function keptFromSearches(work: PublicState & { aiPolicy?: AiPrivacyMode }): string | null {
  const why = keptByState(work);
  return why && work.status !== 'unpublished' && work.status !== 'under-review' && (work.aiPolicy === 'cloud-allowed' || work.aiPolicy === 'cloud-confirm') ? null : why;
}

/** A paper's own rule: the one set for it, else that of its state. What is not known to be public stays here (REQ-AI-04). */
export function paperMode(work: PublicState & { aiPolicy?: AiPrivacyMode }): AiPrivacyMode {
  return work.aiPolicy ?? (isPublic(work) ? 'cloud-allowed' : 'local-only');
}

/** Whether content under a rule may go to a place: not at all, after the reader confirmed this very text, or so. */
export function maySend(mode: AiPrivacyMode, place: AiPlace): 'no' | 'ask' | 'yes' {
  const reach: Record<AiPrivacyMode, Record<AiPlace, 'no' | 'ask' | 'yes'>> = {
    disabled: { local: 'no', lab: 'no', cloud: 'no' },
    'local-only': { local: 'yes', lab: 'no', cloud: 'no' },
    'lab-only': { local: 'yes', lab: 'yes', cloud: 'no' },
    'cloud-confirm': { local: 'yes', lab: 'yes', cloud: 'ask' },
    'cloud-allowed': { local: 'yes', lab: 'yes', cloud: 'yes' },
  };
  return reach[mode]?.[place] ?? 'no';
}

/**
 * The place of a provider. The address decides what is on this computer, not what was chosen in the settings; and a
 * model that a program here only passes on (Ollama names these "…-cloud" or "…:cloud") is not on this computer.
 */
export function placeOf(p: { loopback: boolean; declared: AiPlace; model: string }): AiPlace {
  if (/[-:]cloud$/i.test(p.model.trim())) return 'cloud';
  if (p.loopback) return 'local';
  return p.declared === 'lab' ? 'lab' : 'cloud';
}

/** 2: known not to be public. 1: nobody knows. 0: said to be public. */
export const strictness = (s: PublicationStatus): number => (s === 'unpublished' || s === 'under-review' ? 2 : s === 'unknown' ? 1 : 0);

/**
 * The status a paper has after a file, Zotero or a service named one. What a person said stays, and a source never makes
 * a status less strict, but for one nobody knew: that is then a suggestion, which opens nothing until it is confirmed.
 */
export function statusFromSource(now: PublicState, source: PublicationStatus): PublicationStatus {
  if (isConfirmed(now) || source === 'unknown') return now.status;
  return now.status === 'unknown' || strictness(source) >= strictness(now.status) ? source : now.status;
}

/** Writes it into the record. A new status is a suggestion, also where an old confirmation named the same one (M51-10). */
export function takeStatus(work: PublicState, source: PublicationStatus): void {
  const status = statusFromSource(work, source);
  if (status === work.status) return;
  work.status = status;
  delete work.statusConfirmed;
}
