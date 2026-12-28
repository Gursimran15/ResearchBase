import type { GroupLibraryView, GroupPaper, PaperKeep } from '@researchbase/domain/groupLibrary';
import type { Id } from '@researchbase/domain/types';
import { RESIDENCY_LABEL as LABELS } from '../format';

/** As the choices are named: what is kept nowhere here was excluded. */
const RESIDENCY_LABEL: Record<PaperKeep['residency'], string> = { ...LABELS, 'not-synced': 'Excluded' };

/**
 * Why a group's paper or place is, or is not, on this computer (REQ-SYNC-15, TC-SYN-08; Run 5 M5): the setting that
 * holds, the rule it comes from, the project's limits, the paper's other places, the kinds of content kept, and the
 * files that are here now. Said from what the core worked out (ADR 0024); nothing here decides anything.
 */
export interface Why {
  /** Whether the paper is listed on this computer at all. */
  here: boolean;
  title: string;
  lines: string[];
}

/** The choices there are, in the owner's words (Run 5 F): where a setting is made, and what it keeps (review R5-5-09). */
export const KEEP_CHOICES =
  'What is kept can be set for everything (all groups, in Sync and storage) as Always available offline, On demand, Metadata only or Online only, and for this group, a project, a folder or a paper also as Excluded. ' +
  'A paper in several places gets the one that keeps most; a setting for the paper itself comes first; a project kept online only limits everything in it.';

const MEANS: Record<PaperKeep['residency'], string> = {
  offline: 'its files are fetched by themselves and open without the server, with what is said about it',
  'on-demand': 'what is said about it is here, and a file is kept once you have opened it',
  'online-only': 'its details are here; its files and what is said about it are shown while the server answers, and not kept',
  metadata: 'only its details are here; files and what is said about it are fetched when you ask, and not kept',
  'not-synced': 'nothing of it is kept here, and it is not listed',
};
const PLACE_MEANS: Record<PaperKeep['residency'], string> = {
  offline: 'their files are fetched by themselves and open without the server, with what is said about them',
  'on-demand': 'what is said about them is here, and a file is kept once you have opened it',
  'online-only': 'their details are here; their files and what is said about them are shown while the server answers, and not kept',
  metadata: 'only their details are here; files and what is said about them are fetched when you ask, and not kept',
  'not-synced': 'nothing of them is kept here, and they are not listed',
};
const keepsCopies = (r: PaperKeep['residency']) => r === 'offline' || r === 'on-demand';
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function placeName(view: GroupLibraryView, at: { projectId: Id; folderId: Id | null }): string {
  const project = view.directory?.projects.find((p) => p.id === at.projectId)?.name ?? 'a project you cannot open';
  const folder = at.folderId ? view.folders.find((f) => f.id === at.folderId)?.name : undefined;
  return folder ? `${project} › ${folder}` : project;
}
function placeKeep(view: GroupLibraryView, at: { projectId: Id; folderId: Id | null }): PaperKeep | undefined {
  return (at.folderId ? view.keeping?.folders[at.folderId] : undefined) ?? view.keeping?.projects[at.projectId];
}
function limits(view: GroupLibraryView, places: readonly { projectId: Id }[]): string[] {
  const names = [...new Set(places.map((p) => p.projectId))].flatMap((id) => view.directory?.projects.find((p) => p.id === id && p.onlineOnly)?.name ?? []);
  return names.map((n) => `The project “${n}” is kept online only, by its administrators: no computer keeps its files or what is said in it after use, whatever is set here.`);
}

/** For a paper listed in the group's library. */
export function whyPaper(paper: GroupPaper, view: GroupLibraryView): Why {
  const k = paper.keep;
  const title = `Why is “${paper.title || 'Untitled paper'}” here?`;
  if (!k) return { here: true, title, lines: ['What this computer keeps is not known until the group’s server has said what there is.'] };
  // Listed although nothing of it is to be kept: something of it waits here (review R5-5-04).
  if (k.residency === 'not-synced') {
    return {
      here: true, title, lines: [
        `Set to Excluded on this computer. Why: ${lower(k.because)}.`,
        paper.unsent
          ? 'It is still listed because it has changes of yours that were not sent. It goes once they have reached the group.'
          : 'It is still listed because something of it waits here: a change not yet sent, a decision of yours, or a place of it that cannot be used now, so that nothing is concluded. It goes once that is settled.',
      ],
    };
  }
  const lines = [`On this computer: ${RESIDENCY_LABEL[k.residency]}. That is, ${MEANS[k.residency]}.`, `Why: ${lower(k.because)}.`];
  const capped = limits(view, paper.places);
  if (paper.places.length > 1) {
    const each = paper.places.map((at) => { const p = placeKeep(view, at); return `${placeName(view, at)} (${p ? RESIDENCY_LABEL[p.residency] : 'not known'})`; });
    // The cap is named only where it binds (review R5-5b-07): the core says so of the paper.
    const rule = k.own !== null ? 'The setting for the paper itself comes first.' : k.capped ? 'The one that keeps most would count, but a project kept online only limits it.' : 'The one that keeps most counts.';
    lines.push(`It is in ${paper.places.length} places: ${each.join('; ')}. ${rule}`);
  }
  lines.push(...capped);
  const f = k.files;
  if (f && !f.asked) lines.push('Its files have not been asked for on this computer yet: they are listed when you open Files… or read the paper.');
  else if (f && !f.listed) lines.push('It has no file you can open in the group, as last listed here.');
  else if (f) {
    const not = keepsCopies(k.residency) ? [!f.pdfs && 'PDFs', !f.supplements && 'supplements'].filter(Boolean) : [];
    if (not.length) lines.push(`Of what this setting keeps, ${not.join(' and ')} are not kept for any group on this computer (Sync and storage › Kinds of content to keep here).`);
    lines.push(f.listed === 1 ? `Its file is ${f.here ? '' : 'not '}on this computer now.` : `${f.here} of its ${f.listed} files are on this computer now.`);
  }
  if (keepsCopies(k.residency) && !k.words) lines.push('Of what this setting keeps, what is said about it (shared notes, discussions, pages, reading sessions) is not kept here: Sync and storage › Kinds of content to keep here.');
  return { here: true, title, lines };
}

type Excluded = { id: Id; places: { projectId: Id; folderId: Id | null }[]; own: boolean };
const whyOut = (x: Excluded, view: GroupLibraryView): string => {
  if (x.own) return 'it was excluded by itself';
  const by = x.places.flatMap((at) => { const p = placeKeep(view, at); return p?.residency === 'not-synced' ? [`${placeName(view, at)}: ${lower(p.because)}`] : []; });
  return `every place it is in is excluded here${by.length ? ` (${by.join('; ')})` : ''}`;
};

/** For papers excluded here, which are therefore not listed; their titles are not here either. */
export function whyNotPaper(xs: Excluded | readonly Excluded[], view: GroupLibraryView): Why {
  const all = Array.isArray(xs) ? xs : [xs as Excluded];
  const lines = [`Not on this computer: Excluded. Nothing of ${all.length === 1 ? 'it' : 'them'} is kept here, and ${all.length === 1 ? 'it is' : 'they are'} not listed, so not even ${all.length === 1 ? 'its title is' : 'their titles are'} here. Other members and your other computers are not affected.`];
  if (all.length === 1) lines.push(`Why: ${whyOut(all[0]!, view)}.`);
  else {
    // Equal reasons once, with how many papers have each: excluding a project excludes all of its papers alike
    // (review R5-5b-03). Said of the papers as "it", one at a time.
    const count = new Map<string, number>();
    for (const x of all) { const w = whyOut(x, view); count.set(w, (count.get(w) ?? 0) + 1); }
    for (const [w, n] of count) lines.push(`${n === 1 ? '1 paper' : `${n} papers`}: ${n === 1 ? w : w.replace(/^it was/, 'each was').replace(/^every place it is in/, 'every place each is in')}.`);
  }
  const own = all.filter((x) => x.own).length;
  // The button as the bar names it: it includes again every paper excluded by itself (GroupLibrary).
  if (own) lines.push(`${own === all.length ? (all.length === 1 ? 'It is' : 'They are') : own === 1 ? '1 of them is' : `${own} of them are`} included again with the button “Include ${own === 1 ? 'one paper' : `${own} papers`} again”, beside the count of excluded papers.`);
  if (own < all.length) lines.push('For one excluded with its place, choose another setting for that project or folder.');
  return { here: false, title: all.length === 1 ? 'Why is this paper not here?' : `Why are ${all.length} papers not here?`, lines };
}

/** For a project or folder: what a paper filed there gets, if it has no other place and no setting of its own. */
export function whyPlace(keep: PaperKeep, about: string, view: GroupLibraryView, projectId: Id | null): Why {
  const lines = [
    `Papers filed in ${about}: ${RESIDENCY_LABEL[keep.residency]}. That is, ${PLACE_MEANS[keep.residency]}.`,
    `Why: ${lower(keep.because)}.`,
    'A paper that is also filed elsewhere, or has a setting of its own, may be kept differently: select it and choose Why is it here?',
  ];
  if (projectId) lines.push(...limits(view, [{ projectId }]));
  if (keepsCopies(keep.residency) && !keep.words) lines.push('What is said in it is not kept here: Sync and storage › Kinds of content to keep here.');
  return { here: keep.residency !== 'not-synced', title: `Why is ${about} kept as it is?`, lines };
}
