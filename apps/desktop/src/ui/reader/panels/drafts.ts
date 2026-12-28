/**
 * Text typed into the reading guides while a paper is open. Kept in memory only, never in the renderer's storage
 * (ADR 0008 keeps content out of it; review M1-18): it lasts while ResearchBase runs. What a reader wants to keep
 * goes into notes, nuggets or the wiki, which the core stores.
 */
const drafts = new Map<string, string>();

export const getDraft = (key: string): string => drafts.get(key) ?? '';
export const setDraft = (key: string, value: string): void => { if (value) drafts.set(key, value.slice(0, 20_000)); else drafts.delete(key); };
export const clearDraft = (key: string): void => { drafts.delete(key); };
