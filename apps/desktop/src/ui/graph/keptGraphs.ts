/**
 * Which project folders show only their own papers in the graph (review R4-2-02). A graph kept from chosen papers
 * shows them alone when it is opened again, as it was kept (ADR 0049 point 4). A preference of this computer only:
 * on another, the folder's graph starts with its neighbours, and the switch beside it says so.
 */
const name = (folder: string) => `researchbase.graph-only.${folder}`;
export const onlyThese = (folder: string): boolean => localStorage.getItem(name(folder)) === 'yes';
export const setOnlyThese = (folder: string, on: boolean): void => (on ? localStorage.setItem(name(folder), 'yes') : localStorage.removeItem(name(folder)));
