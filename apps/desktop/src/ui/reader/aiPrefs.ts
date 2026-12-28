/**
 * Where the reader chose not to see each request before it is sent (REQ-AI-02), by place. Only a preference of the
 * window: where a rule asks for confirmation the question is asked all the same.
 */
export type Place = 'local' | 'lab' | 'cloud';
export const PLACES: readonly Place[] = ['local', 'lab', 'cloud'];
const name = (p: Place) => `researchbase.ai-unshown.${p}`;

export const isUnshown = (p: Place): boolean => localStorage.getItem(name(p)) === 'yes';
export const setUnshown = (p: Place, on = true): void => (on ? localStorage.setItem(name(p), 'yes') : localStorage.removeItem(name(p)));
/** Whether what the reader wrote about related papers goes along to a model on this computer unless they untick it; elsewhere it never does unasked. */
const NOTES = 'researchbase.ai-notes-here';
export const notesGoAlong = (): boolean => localStorage.getItem(NOTES) !== 'no';
export const setNotesGoAlong = (on: boolean): void => (on ? localStorage.removeItem(NOTES) : localStorage.setItem(NOTES, 'no'));
export const unshownPlaces = (): Place[] => PLACES.filter(isUnshown);
