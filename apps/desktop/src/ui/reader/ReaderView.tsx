import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type RefObject, type Dispatch, type SetStateAction } from 'react';
import { ArrowLeft, ArrowLeftRight, BookOpenText, Columns2, FileDown, Highlighter, Maximize2, Minimize2, Minus, Plus, Search, X } from 'lucide-react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import type { ContextualAction, WorkView } from '@researchbase/domain/client';
import type { Piece } from '@researchbase/domain/document';
import { pieceText } from '@researchbase/domain/document';
import { pageBlockId } from '@researchbase/domain/pdfdocument';
import { embedPart, type PaperPart } from '@researchbase/domain/wiki/portable';
import { anchorFromRange, pagePieceId, placeNote, type Place, type Relocation } from '@researchbase/domain/pdftext';
import type { AnnotationAudience, HighlightCategory, Id, MarkPart, OwnKind, ReadingMode } from '@researchbase/domain/types';
import { colourOf, FIRST_KIND, isOfKind, KINDS, kindNameOf, PART_NAME, PARTS, stepMark, type KindFilter } from '@researchbase/domain/library/marks';
import { aiRequestAllowed } from '@researchbase/domain/policy/aiVisibility';
import type { MarkPatch, NewMark } from '@researchbase/domain/client';
import type { Annotation } from '@researchbase/domain/types';
import { addedStep, addMarksIn, changedStep, madeFrom, recordStep, removedStep, restoredStep, step as stepHistory } from './history';
import { PopupMenu, type MenuItem } from '../components/Menu';
import { MarkCard, type CardPlace } from './MarkCard';
import { MarkToolbar } from './MarkToolbar';
import { useHistory } from './history';
import { allKinds, AREA_SAID, kindFrom, KindMark, KindPicker, kindValue, marksUnder, nameOfKind, type Kind, type MarkTool } from './marking';
import { useCore, useIsDemo, useSnap } from '../core';
import { useNav } from '../nav';
import { wasCited } from '../shell/FirstSteps';
import { Dialog } from '../components/Dialog';
import { SidePanel } from '../components/Splitter';
import { CategoryMark, Empty, Pill } from '../components/bits';
import { memberName, CATEGORY_LABEL, PIECE_LABEL, RESIDENCY_LABEL, ResidencyIcon, authorsShort, openablePaper, yearLabel } from '../format';
import { ExportDialog } from '../dialogs/ExportDialog';
import { withKeys } from '../dialogs/common';
import { DocumentView, type RegionDraft } from './DocumentView';
import type { RegionMark } from './RegionOverlay';
import { piecesOf, readingPieces } from '@researchbase/domain/ai/pieces';
import { AI_MODES, paperMode, strictest } from '@researchbase/domain/ai/privacy';
import { answerable } from '@researchbase/domain/ai/request';
import { setOpenVersion } from './openVersion';
import { useAiSender } from './SendDialog';
import type { AiRequest } from '@researchbase/domain/client';
import { MODE_LABEL, ReaderProvider, defaultReader, isVisible, pieceName, useReader, type ReaderCtxValue, type RightTab, unitOn, unitsOf, type Unit, withNeighboursNow } from './context';
import { blockOffsets, findAll, locateInPiece, markableText, type MarkSpec } from './highlight';
import { sentenceAround } from '@researchbase/domain/sentence';
import { CONTEXTUAL, SelectionToolbar } from './SelectionToolbar';
import { readerDefaults } from './layout';
import { holdsWords, SELECTION_MADE, useDocSelection } from './useSelection';
import { AddPdf } from '../dialogs/AddPdf';
import { READER_SHORTCUTS, isTyping, shortcutOf, type ReaderShortcut } from '../shell/shortcuts';
import { cleanForPrint, MOST_PRINTED_PAGES, paperPrintHtml, printRefused, textPrintHtml } from './print';
import { desktopBridge } from '../../remote/bridge';
import { isRemote } from '../../remote/remoteCore';
import { AiReach } from './AiReach';
import { usePdfPaper } from './pdf/usePdfPaper';
import { regionPicture } from './pdf/regionPicture';
import { fitScale, PDF_ZOOM_STEPS, stepZoom, typicalPageWidth } from './pdf/fit';
// PDF.js is loaded only when a PDF is shown, never in the demonstration.
const PdfDocumentView = lazy(() => import('./pdf/PdfPages').then((m) => ({ default: m.PdfDocumentView })));
/** CSS pixels per PDF unit at zoom 100 % (PdfPages.BASE_SCALE, repeated so PDF.js is not loaded with the reader). */
const BASE_SCALE = 96 / 72;
import { useGenerate } from './useGenerate';
import { Pass1Guide } from './panels/Pass1Guide';
import { Pass2Guide } from './panels/Pass2Guide';
import { Pass3Guide } from './panels/Pass3Guide';
import { CriticalGuide, StandardGuide } from './panels/OtherGuides';
import { AskPanel } from './panels/AskPanel';
import { noteOrder, NotesPanel } from './panels/NotesPanel';
import { DiscussionPanel } from './panels/DiscussionPanel';
import { SourcesPanel } from './panels/SourcesPanel';
import { AiItem, GenerateSaid } from './panels/AiItem';
import { modeLabel } from '../shell/StatusBar';
import './reader.css';
import { keys as keyLabel } from '../platformKeys';

const MODES: ReadingMode[] = ['standard', 'pass1', 'pass2', 'pass3', 'critical'];

/** Focus mode per reader tab, kept while the application runs so changing tabs does not lose it (review M12-13). */
const focusByTab = new Map<string, boolean>();
/** The categories of the keys 1 to 4; a note has the key N. */
const KEY_CATEGORIES: readonly HighlightCategory[] = ['question', 'claim', 'evidence', 'assumption'];
const LAST_CATEGORY = 'researchbase.reader.lastCategory';
/** What was done, in words: the action first, then the kind where it is not the plain highlight (Run 4 W6). */
export function markSaid(k: Kind, note: boolean, underline: boolean): string {
  const named = k.own || k.category !== 'highlight' ? ` (${nameOfKind(k)})` : '';
  if (note) return k.own || k.category !== 'note' ? `Note saved${named}.` : 'Note saved.';
  return `${underline ? 'Underlined' : 'Highlighted'}${named}.`;
}

/**
 * The window's width, followed as it changes (review M12-06), at most once per frame: a drag of the window's edge
 * sends many resize events per frame, and each would render the reader again (review M13-09).
 */
function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    let frame = 0;
    const on = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setW(window.innerWidth);
      });
    };
    window.addEventListener('resize', on);
    return () => {
      window.removeEventListener('resize', on);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return w;
}

/** The width a page can take inside a scroll area, followed as the area changes; measured again when `when` does. */
function useWidthWithin(ref: RefObject<HTMLElement | null>, when: unknown): number {
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    // The width always leaves room for a vertical scrollbar, shown or not, so its appearing does not narrow the
    // pages, which would shorten them, hide it again and widen them, over and over (review M15-02).
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll';
    document.body.appendChild(probe);
    const scrollbar = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    const measure = () => {
      frame = 0;
      const cs = getComputedStyle(el);
      const outer = el.offsetWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
      const w = Math.floor(outer - scrollbar - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
      setAvailable((old) => (old === w ? old : w));
    };
    const ro = new ResizeObserver(() => { if (!frame) frame = requestAnimationFrame(measure); });
    ro.observe(el);
    measure();
    return () => { ro.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [ref, when]);
  return available;
}

const NO_KINDS: readonly OwnKind[] = [];
const LAST_TOOL = 'researchbase.reader.tool';
interface OpenCard { id: Id; at: CardPlace; focus: boolean }
/** Where a mark is drawn now; where it is not, the top of the paper. */
function placeOfMark(id: Id): CardPlace {
  const root = document.querySelector('.reader .doc-scroll');
  const el = [...(root?.querySelectorAll<HTMLElement>('[data-mark-id], [data-mark-ids], [data-region-id]') ?? [])].find((e) => e.dataset.markId === id || e.dataset.regionId === id || e.dataset.markIds?.split(' ').includes(id));
  const b = (el ?? root)?.getBoundingClientRect();
  if (!b) return { left: 100, right: 100, top: 100, bottom: 100 };
  return el ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : { left: b.left, right: b.right, top: b.top + 60, bottom: b.top + 60 };
}

export function ReaderView({ tabKey, workId, pieceId, splitWorkId, at }: { tabKey: string; workId: Id; pieceId?: Id; splitWorkId?: Id; at?: PaperPart }) {
  const core = useCore();
  const snap = useSnap();
  const nav = useNav();
  const wv = openablePaper(snap, workId);
  const [versionId, setVersionId] = useState<Id | null>(null);
  const [currentPiece, setCurrentPieceState] = useState<Id | null>(pieceId ?? wv?.reader?.lastPiece ?? null);
  const [rightTab, setRightTabState] = useState<RightTab>('guide');
  // Focus mode: the paper alone, every panel and the sidebar hidden (walkthrough W-I01).
  const [focusMode, setFocusModeState] = useState(() => focusByTab.get(tabKey) ?? false);
  // A closed tab's focus mode is forgotten (review M13-09).
  const openTabs = nav.tabs.map((t) => t.key).join('\n');
  useEffect(() => {
    const open = new Set(openTabs.split('\n'));
    for (const k of focusByTab.keys()) if (!open.has(k) && k !== tabKey) focusByTab.delete(k);
  }, [openTabs, tabKey]);
  const setFocusMode = useCallback(
    (on: boolean) => {
      focusByTab.set(tabKey, on);
      setFocusModeState(on);
    },
    [tabKey],
  );
  // An action that shows something in the side panel leaves focus mode, so its result is seen (review M12-07).
  // It also opens a side panel the person collapsed.
  const [sideOpenRequest, setSideOpenRequest] = useState(0);
  /** Both side panels put away with Ctrl+\\; each comes back as it was (U-17). */
  const [panelsHidden, setPanelsHidden] = useState(false);
  const setRightTab = useCallback(
    (tab: RightTab) => {
      setFocusMode(false);
      setPanelsHidden(false);
      setRightTabState(tab);
      setSideOpenRequest((n) => n + 1);
    },
    [setFocusMode],
  );
  const [hidePaper, setHidePaper] = useState(false);
  // The card of a mark, and the mark deleted last, which can be brought back for a while (U-25).
  const [card, setCard] = useState<OpenCard | null>(null);
  const openMark = useCallback((id: Id, at?: CardPlace) => setCard({ id, at: at ?? placeOfMark(id), focus: !at }), []);
  // What became of the last change of marks, said in the reader's status line; `n` says it again when the words repeat.
  const [marksNews, setMarksNews] = useState<{ text: string; n: number } | null>(null);
  const say = useCallback((text: string) => setMarksNews((s) => ({ text, n: (s?.n ?? 0) + 1 })), []);
  // Every change of one's own private marks goes through these, and so into the paper's history (REQ-RDR-13, Run 5 M2):
  // undo and redo for this paper, in this tab, whichever pane or card the change came from.
  const me = snap.me.id;
  const kinds = snap.settings.markKinds ?? NO_KINDS;
  const ownPrivate = (a: Annotation) => a.authorId === me && a.audience.kind === 'private';
  const addMark = useCallback(async (input: NewMark) => {
    const id = await core.addAnnotation(input);
    if (input.audience.kind === 'private') { const a = madeFrom(input, id, me); recordStep(a.workId, addedStep(a, markWords(a, kinds))); }
    return id;
  }, [core, me, kinds]);
  /**
   * Marks made at once, as the parts of a selection across pages (ADR 0060 §4): one undo step. Those made before one
   * fails stay, and are in the step; the failure is thrown after.
   */
  const addMarks = useCallback((inputs: readonly NewMark[]) => addMarksIn(core, inputs, me, (mine) => (mine.length === 1 ? markWords(mine[0]!, kinds) : `${mine.length} marks on pages ${mine[0]!.anchor.page} to ${mine.at(-1)!.anchor.page}`)), [core, me, kinds]);
  const changeMark = useCallback(async (a: Annotation, patch: MarkPatch) => {
    await core.updateAnnotation(a.id, patch);
    if (ownPrivate(a) && !patch.audience) recordStep(a.workId, changedStep(a, patch, `${changeWords(patch)} the ${markWords(a, kinds)}`));
  }, [core, me, kinds]);
  /** Several marks at once, as one stroke of the eraser: one step. Marks of others are left as they are. */
  const removeMarks = useCallback(async (ids: readonly Id[], erased = false, also = '') => {
    const all = core.getSnapshot().annotations;
    const marks = ids.map((id) => all.find((a) => a.id === id)).filter((a): a is Annotation => !!a && a.authorId === me);
    const gone: Annotation[] = [];
    try {
      for (const a of marks) { await core.deleteAnnotation(a.id); gone.push(a); }
    } catch (e) {
      say(e instanceof Error ? e.message : 'The mark could not be deleted.');
    }
    const kept = gone.filter(ownPrivate);
    if (kept.length) recordStep(kept[0]!.workId, removedStep(kept, erased ? (kept.length === 1 ? `erasing the ${markWords(kept[0]!, kinds)}` : `erasing ${kept.length} marks`) : `deleting the ${markWords(kept[0]!, kinds)}`));
    if (gone.length === marks.length && kept.length) say(`${erased ? 'Erased' : 'Deleted'}: ${kept.length === 1 ? `the ${markWords(kept[0]!, kinds)}` : `${kept.length} marks`}. Undo (${keyLabel('Ctrl+Z')}) brings ${kept.length === 1 ? 'it' : 'them'} back.${also}`);
    return gone.length;
  }, [core, me, kinds, say]);
  const removeMark = useCallback(async (id: Id) => { await removeMarks([id]); }, [removeMarks]);
  const bringBack = useCallback(async (a: Annotation) => {
    await core.restoreAnnotation(a.id);
    // Only one's own private marks have steps (ADR 0059 §4, review R5-2b-02).
    if (!ownPrivate(a)) return `Brought back: the ${markWords(a, kinds)}.`;
    recordStep(a.workId, restoredStep(a, `bringing back the ${markWords(a, kinds)}`));
    return `Brought back: the ${markWords(a, kinds)}. Undo (${keyLabel('Ctrl+Z')}) deletes it again.`;
  }, [core, kinds, me]);
  const undoMark = useCallback(async (dir: -1 | 1) => { const said = await stepHistory(core, workId, dir); say(said ?? (dir < 0 ? 'Nothing to undo in this paper.' : 'Nothing to redo in this paper.')); }, [core, workId, say]);
  const [jump, setJump] = useState<Jump | null>(pieceId || wv?.reader?.lastPiece ? { pieceId: (pieceId ?? wv?.reader?.lastPiece)!, n: 0 } : null);

  // In the application the PDF itself is shown, from its file and its text map (D-24); the demonstration's papers
  // are authored documents. openDocument is evaluated per snapshot revision (online state and downloads change it).
  const remote = isRemote(core) ? core : null;
  // `pdfReader` is reported by the core only when its text reader (the extractor) runs (review M7-08).
  const pdfPaper = usePdfPaper(remote, wv, versionId, snap.capabilities?.pdfReader !== false);
  const demoOpened = useMemo(() => (!remote && wv ? core.openDocument(workId, versionId ?? undefined) : null), [core, remote, workId, versionId, snap.rev, wv]);
  const opened = remote ? pdfPaper.opened : demoOpened;
  const doc = opened && 'doc' in opened ? opened.doc : null;
  const openedVersion = opened && 'doc' in opened ? opened.versionId : null;
  // The assistant asks about the text on screen (review R4-M7-04).
  useEffect(() => { setOpenVersion(workId, openedVersion); }, [workId, openedVersion]);
  // A closed reader shows nothing any more (review R4-M7b-09).
  useEffect(() => () => setOpenVersion(workId, null), [workId]);

  const setCurrentPiece = useCallback(
    (id: Id) => {
      setCurrentPieceState((prev) => {
        if (prev !== id) core.setLastPiece(workId, id);
        return id;
      });
    },
    [core, workId],
  );
  const jumpTo = useCallback((pid: Id, quote?: string, annotationId?: Id) => setJump((j) => ({ pieceId: pid, quote, annotationId, n: (j?.n ?? 0) + 1 })), []);
  const showPart = useCallback((part: NonNullable<Jump['part']>) => setJump((j) => ({ pieceId: pagePieceId(part.page), part, n: (j?.n ?? 0) + 1 })), []);
  // A link on a wiki page names a page of the paper, or a part of one in its version (REQ-WIKI-04). It is shown once
  // that version is open, and then forgotten, so that the paper opens where one stopped the next time.
  const { update } = nav;
  const there = at?.versionId && wv?.versions.some((v) => v.version.id === at.versionId && v.version.kind === 'pdf') ? at.versionId : null;
  useEffect(() => {
    if (!at) return;
    if (there && versionId !== there) setVersionId(there);
    else if (openedVersion && (!there || openedVersion === there)) {
      if (at.rect && there) showPart({ page: at.page, rect: at.rect });
      else jumpTo(pagePieceId(at.page));
      update(tabKey, { kind: 'paper', workId, ...(splitWorkId ? { split: splitWorkId } : {}) });
    }
  }, [at, there, versionId, openedVersion, showPart, jumpTo, update, tabKey, workId, splitWorkId]);
  const showPlace = useCallback((at: Place) => setJump((j) => ({ pieceId: pagePieceId(at.page), at, n: (j?.n ?? 0) + 1 })), []);

  // Where each text note is in the open PDF version, by the text map's rule (P1-6). Recomputed only when the notes'
  // anchors, the map or the version change: not on scrolling, tab changes or other snapshot changes (review M8-02).
  const pdfMap = pdfPaper.pdf?.map ?? null;
  const anchorsKey = useMemo(
    () => (pdfMap ? JSON.stringify(snap.annotations.filter((a) => a.workId === workId && !('rect' in a.anchor)).map((a) => [a.id, a.anchor, a.confirmedAnchors ?? null])) : ''),
    [pdfMap, snap.annotations, workId],
  );
  const placements = useMemo(() => {
    const out = new Map<Id, Relocation>();
    if (!pdfMap || !openedVersion) return out;
    for (const a of snap.annotations) {
      if (a.workId !== workId || 'rect' in a.anchor) continue;
      // Where the reader confirmed it in this version, if they did (B-43); else found again by its quotation.
      out.set(a.id, placeNote({ anchor: a.anchor, ...(a.confirmedAnchors ? { confirmedAnchors: a.confirmedAnchors } : {}) }, pdfMap, openedVersion));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorsKey, pdfMap, openedVersion]);

  // What is read and marked: a PDF's sections, found in its text; the authored papers bring their own (ADR 0025).
  const sections = useMemo(() => (pdfMap && openedVersion ? readingPieces(pdfMap, openedVersion) : null), [pdfMap, openedVersion]);
  const units = useMemo<readonly Unit[]>(() => (sections ? unitsOf(sections) : (doc?.pieces ?? [])), [sections, doc]);
  const [chosenUnit, setChosenUnit] = useState<Id | null>(null);
  const goToUnit = useCallback((id: Id) => {
    setChosenUnit(id);
    const at = sections ? units.find((u) => u.id === id)?.at : undefined;
    if (at) showPlace(at);
    else jumpTo(id);
  }, [sections, units, showPlace, jumpTo]);
  const unitsAt = useCallback((sel: { pieceId: Id; page?: number; start: number; end: number }) => (sections ? piecesOf(sections, { page: sel.page ?? 1, start: sel.start, end: sel.end }).map((p) => p.id) : [sel.pieceId]), [sections]);
  const sender = useAiSender(remote, workId, openedVersion);
  const send = useCallback((request: AiRequest) => (remote ? sender.send(request) : core.generateAi(workId, request)), [remote, sender.send, core, workId]);

  if (!wv) {
    return (
      <div className="page">
        <Empty title="Not found or not shared with you" icon={<BookOpenText size={28} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('library')}>Go to Library</button>}>
          This paper is not in your library or in a project you can see. If it was shared with you, ask the project owner to check your access.
        </Empty>
      </div>
    );
  }

  const reader = withNeighboursNow(wv.reader ?? defaultReader(snap.me.id, workId), snap.mergedPapers);
  const policies = wv.projectIds.map((pid) => snap.projects.find((p) => p.id === pid)).filter((p) => !!p);
  const disabledBy = policies.find((p) => p.aiPolicy === 'disabled');
  const own = paperMode(wv.work);
  const aiOffReason = remote && !snap.capabilities?.ai ? 'AI is not available on this computer.'
    : !snap.settings.aiEnabled || snap.settings.aiMode === 'disabled' ? 'AI is turned off in Settings.'
    : wv.group && (wv.group.ai?.mode ?? 'disabled') === 'disabled' ? `AI is turned off by ${wv.group.ai?.because ?? 'the group'}.`
    : disabledBy ? `AI is disabled for the project “${disabledBy.name}”.`
    : own === 'disabled' ? 'AI is turned off for this paper, in its Details.' : null;
  const aiOn = aiOffReason === null;
  const personalWs = snap.workspaces.find((w) => w.kind === 'personal')?.id;
  // Only projects that contain this paper and where this member may share annotations (P1-5).
  const groupProjects = snap.projects.filter((p) => p.workspaceId !== personalWs && wv.projectIds.includes(p.id) && core.can('share-annotation', { kind: 'project', id: p.id }));

  const value: ReaderCtxValue = {
    kinds: snap.settings.markKinds ?? NO_KINDS,
    removeMark,
    removeMarks,
    addMark,
    addMarks,
    bringBack,
    changeMark,
    undoMark,
    openMark,
    core,
    snap,
    wv,
    doc,
    versionId: openedVersion,
    reader,
    aiCtx: { aiEnabled: aiOn, mode: reader.mode, pieces: reader.pieces, showAiHighlights: reader.showAiHighlights },
    aiOn,
    canAsk: (request) => aiOn && (!remote || answerable(request as AiRequest)),
    aiOffReason,
    groupProjects,
    units,
    currentUnit: sections ? unitOn(sections, Number(/^page-(\d+)$/.exec(currentPiece ?? '')?.[1] ?? 1), chosenUnit) : (currentPiece ?? doc?.pieces[0]?.id ?? null),
    goToUnit,
    unitsAt,
    send,
    currentPiece: currentPiece ?? doc?.pieces[0]?.id ?? null,
    setCurrentPiece,
    jumpTo,
    showPlace,
    showPart,
    placements,
    setRightTab,
    hidePaper,
    setHidePaper,
    pdf: pdfPaper.pdf,
  };
  return (
    <ReaderProvider value={value}>
      <ReaderLayout
        tabKey={tabKey}
        error={opened && 'error' in opened ? opened.error : null}
        opening={!!remote && opened === null}
        rightTab={rightTab}
        jump={jump}
        splitWorkId={splitWorkId}
        onOpenVersion={setVersionId}
        focusMode={focusMode}
        setFocusMode={setFocusMode}
        panelsHidden={panelsHidden}
        setPanelsHidden={setPanelsHidden}
        sideOpenRequest={sideOpenRequest}
        card={card}
        setCard={setCard}
        marksNews={marksNews}
        policyLabel={(() => {
          // The strictest of the reader's setting, the paper's own rule and every project holding the paper applies.
          const all = [snap.settings.aiMode, ...policies.map((p) => p.aiPolicy), ...(wv.group?.ai ? [wv.group.ai.mode] : []), ...(own === AI_MODES.at(-1) ? [] : [own])];
          const rule = strictest(all);
          return all.length > 1 ? `${modeLabel(rule)} (strictest of ${all.length} rules)` : modeLabel(rule);
        })()}
      />
      {sender.shown}
    </ReaderProvider>
  );
}

/** A requested move of the view: to a piece, to a quotation in it, or to a note's passage. */
interface Jump {
  pieceId: Id;
  quote?: string;
  annotationId?: Id;
  /** A place of the open PDF version to show (B-43). */
  at?: Place;
  /** A marked part of a page of the open PDF version (review M35-03). */
  part?: { page: number; rect: RegionMark['rect'] };
  n: number;
}

/** The passage flashed after a jump: by its quotation, or, on a PDF, at the place the text map gives. */
type Flash = { pieceId: Id; quote: string; at?: { blockId: Id; start: number; end: number }; shown?: boolean };

const SHOWN_PART = 'shown-part';

interface LayoutProps {
  tabKey: string;
  error: string | null;
  /** The PDF is being read from the library. */
  opening?: boolean;
  rightTab: RightTab;
  jump: Jump | null;
  splitWorkId?: Id;
  onOpenVersion: (id: Id) => void;
  policyLabel: string;
  focusMode: boolean;
  setFocusMode: (on: boolean) => void;
  panelsHidden: boolean;
  setPanelsHidden: Dispatch<SetStateAction<boolean>>;
  sideOpenRequest: number;
  card: OpenCard | null;
  setCard: (c: OpenCard | null) => void;
  marksNews: { text: string; n: number } | null;
}

function ReaderLayout({ tabKey, error, opening, rightTab, jump, splitWorkId, onOpenVersion, policyLabel, focusMode, setFocusMode, panelsHidden, setPanelsHidden, sideOpenRequest, card, setCard, marksNews }: LayoutProps) {
  const r = useReader();
  const demo = useIsDemo();
  const nav = useNav();
  const g = useGenerate();
  const scrollRef = useRef<HTMLDivElement>(null);
  const { sel, clear, hint: selectionHint, select } = useDocSelection(scrollRef);
  useEffect(() => {
    if (selectionHint) setStatus(selectionHint.text);
  }, [selectionHint]);
  const jumpingUntil = useRef(0);
  // The marking tool in hand. Select is the one to come back to: Escape leaves every other.
  // The last of the tools that make marks is in hand again when a paper opens (Run 5 M2); the region tool and the
  // eraser are put down, so that a paper never opens ready to erase.
  const [tool, setTool] = useState<MarkTool>(() => { const kept = localStorage.getItem(LAST_TOOL); return kept === 'highlight' || kept === 'underline' || kept === 'note' ? kept : 'select'; });
  useEffect(() => { localStorage.setItem(LAST_TOOL, tool === 'region' || tool === 'erase' ? 'select' : tool); }, [tool]);
  const regionMode = tool === 'region';
  const [barShown, setBarShown] = useState(() => localStorage.getItem('researchbase.reader.marks') !== '0');
  const showBar = (on: boolean) => { localStorage.setItem('researchbase.reader.marks', on ? '1' : '0'); setBarShown(on); };
  const [kindKey, setKindKeyState] = useState(() => localStorage.getItem(LAST_CATEGORY) ?? FIRST_KIND);
  // After one mark, back to Select: for those who want a tool to act once (Run 4 W6). Off, a tool stays in hand.
  const [oneMark, setOneMarkState] = useState(() => localStorage.getItem('researchbase.reader.oneMark') === '1');
  const setOneMark = (on: boolean) => { localStorage.setItem('researchbase.reader.oneMark', on ? '1' : '0'); setOneMarkState(on); };
  const setKindKey = (k: KindFilter) => { localStorage.setItem(LAST_CATEGORY, k); setKindKeyState(k); };
  const kind = useMemo<Kind>(() => kindFrom(kindKey, r.kinds) ?? { category: FIRST_KIND }, [kindKey, r.kinds]);
  const [filter, setFilter] = useState<KindFilter>('all');
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; label: string } | null>(null);
  const pointer = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [region, setRegion] = useState<RegionDraft | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [findIdx, setFindIdx] = useState(0);
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem('researchbase.reader.zoom') ?? 15));
  const [focusNote, setFocusNote] = useState<Id | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [splitPick, setSplitPick] = useState(false);
  const [noteRequest, setNoteRequest] = useState(0);
  /** What the keys for a selection do now: set on each rendering, so that the listener never holds an old selection. */
  const keys = useRef<{ use: (t: MarkTool) => void; as: (k: Kind) => void; step: (dir: 1 | -1) => void; edit: () => boolean; undo: () => boolean; redo: () => boolean; remove: () => boolean }>({ use: () => undefined, as: () => undefined, step: () => undefined, edit: () => false, undo: () => false, redo: () => false, remove: () => false });
  // The eraser (Run 5 M2): the mark it would take, outlined and named; a stroke gathers every own mark it crosses.
  const [eraseAt, setEraseAt] = useState<Id | null>(null);
  const stroke = useRef<{ mine: Set<Id>; others: Set<Id> } | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const doc = r.doc;
  const work = r.wv.work;
  const history = useHistory(work.id);

  useEffect(() => localStorage.setItem('researchbase.reader.zoom', String(zoom)), [zoom]);
  // Fit width (B-46): a PDF's pages take the reader's width, following the window and the panels, until the person
  // zooms; the choice is kept like the zoom. Text documents keep their reading column.
  const [fit, setFit] = useState(() => localStorage.getItem('researchbase.reader.fit') !== '0');
  useEffect(() => localStorage.setItem('researchbase.reader.fit', fit ? '1' : '0'), [fit]);
  const available = useWidthWithin(scrollRef, r.pdf);
  const pageWidth = useMemo(() => (r.pdf ? typicalPageWidth(r.pdf.map) : 612), [r.pdf]);
  const fitting = !!r.pdf && fit && available > 0;
  // A PDF has its own zoom, in percent, over the range fit width can reach (review M15-02); text keeps its sizes.
  const [pdfZoom, setPdfZoom] = useState(() => {
    const v = Number(localStorage.getItem('researchbase.reader.pdfZoom'));
    return PDF_ZOOM_STEPS.includes(v as never) ? v : 100;
  });
  useEffect(() => localStorage.setItem('researchbase.reader.pdfZoom', String(pdfZoom)), [pdfZoom]);
  const pdfScale = fitting ? fitScale(available, pageWidth, BASE_SCALE) : (BASE_SCALE * pdfZoom) / 100;
  const percent = r.pdf ? Math.round((pdfScale / BASE_SCALE) * 100) : Math.round((zoom / 15) * 100);
  /** Zooming leaves fit width, starting from the size shown. */
  const zoomBy = (step: 1 | -1) => {
    if (r.pdf) {
      setFit(false);
      setPdfZoom(stepZoom((pdfScale / BASE_SCALE) * 100, step));
    } else setZoom((z) => Math.min(22, Math.max(12, z + step)));
  };
  // Ctrl+Plus, Ctrl+Minus and Ctrl+0 zoom the pages here, not the window (Run 4 W7).
  const zoomKeys = useRef<(dir: 1 | -1 | 0) => void>(() => undefined);
  zoomKeys.current = (dir) => {
    if (dir) zoomBy(dir);
    else if (r.pdf) { setFit(false); setPdfZoom(100); }
    else setZoom(15);
  };
  // Ctrl+P prints the paper: its pages drawn by PDF.js, or its text as shown (Run 4 W7).
  const printing = useRef(false);
  const print = useRef<() => Promise<void>>(async () => undefined);
  print.current = async () => {
    const bridge = desktopBridge();
    if (!bridge?.printHtml) { setStatus('Printing needs the desktop application.'); return; }
    // A group's paper is printed only from a file known not to be for internal reading alone: the print dialog can
    // save a PDF, and such a file is read in ResearchBase only (R7-2-01, ADR 0063 §3).
    const refused = printRefused(r.wv, r.pdf ?? null);
    if (refused) { setStatus(refused); return; }
    if (printing.current) return;
    printing.current = true;
    try {
      let html: string;
      if (r.pdf) {
        if (r.pdf.proxy.numPages > MOST_PRINTED_PAGES) setStatus(`Only the first ${MOST_PRINTED_PAGES} pages are printed from here; open the PDF in another program for the rest.`);
        html = await paperPrintHtml(r.pdf.proxy, work.title || 'Paper', (n, total) => setStatus(`Preparing page ${n} of ${total} for printing…`));
      } else {
        const shown = scrollRef.current?.querySelector('.doc-body, article') ?? scrollRef.current;
        if (!shown) return;
        html = textPrintHtml(work.title || 'Paper', cleanForPrint(shown));
      }
      setStatus('The print dialog is open.');
      const ok = await bridge.printHtml(html);
      setStatus(ok ? 'Sent to the printer.' : 'Not printed.');
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'The paper could not be printed. Try again.');
    } finally {
      printing.current = false;
    }
  };
  useEffect(() => {
    const onZoom = (e: Event) => { if (!scrollRef.current?.isConnected) return; e.preventDefault(); zoomKeys.current((e as CustomEvent<{ dir: 1 | -1 | 0 }>).detail.dir); };
    const onPrint = (e: Event) => { if (!scrollRef.current?.isConnected) return; e.preventDefault(); void print.current(); };
    window.addEventListener('rb:zoom', onZoom);
    window.addEventListener('rb:print', onPrint);
    return () => { window.removeEventListener('rb:zoom', onZoom); window.removeEventListener('rb:print', onPrint); };
  }, []);
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 2600);
    return () => clearTimeout(t);
  }, [status]);

  // ---------------------------------------------------------------- marks
  const [part, setPart] = useState<Jump['part'] | null>(null);
  const { marksByBlock, regions, unplaced, findHits } = useMemo(() => {
    const marks = new Map<Id, MarkSpec[]>();
    const regions: RegionMark[] = [];
    let unplaced = 0;
    const add = (blockId: Id, m: MarkSpec) => marks.set(blockId, [...(marks.get(blockId) ?? []), m]);
    const findHits: { blockId: Id; pieceId: Id; start: number; end: number }[] = [];
    if (!doc) return { marksByBlock: marks, regions, unplaced, findHits };
    const pieceById = new Map(doc.pieces.map((p) => [p.id, p]));
    const pdfMap = r.pdf?.map ?? null;
    const keptFrom = new Set(r.snap.annotations.map((a) => a.fromAi?.id));
    for (const a of r.snap.annotations) {
      if (a.workId !== work.id) continue;
      const colour = colourOf(a, r.kinds);
      const called = kindNameOf(a, r.kinds);
      const who0 = a.authorId === r.snap.me.id ? 'You' : (r.snap.members.find((m) => m.id === a.authorId)?.name ?? 'A member');
      if (pdfMap && r.versionId && !('rect' in a.anchor)) {
        // A PDF: the note is placed by the text map's own rule (P1-6). Exact on the same version; found again by its
        // quotation and context elsewhere it is drawn as moved and unconfirmed; several or no places: not drawn,
        // listed as not placed. Nothing is moved silently (review M7-04).
        const rel = r.placements.get(a.id);
        if (!rel || (rel.status !== 'exact' && rel.status !== 'moved')) {
          unplaced++;
          continue;
        }
        const moved = rel.status === 'moved';
        add(pageBlockId(rel.page), {
          id: a.id, start: rel.start, end: rel.end, category: a.category, ...(colour ? { colour } : {}), ...(a.underline ? { underline: a.underline } : {}), kind: 'human', shared: a.audience.kind === 'project', author: who0 === 'You' ? undefined : who0, moved,
          title: `${moved ? 'Found again in this version, not confirmed · ' : rel.status === 'exact' && rel.confirmed ? 'Placed where you confirmed it in this version · ' : ''}${who0} · ${called}${a.body ? `: ${a.body}` : ''}`,
        });
        continue;
      }
      const piece = pieceById.get(a.anchor.pieceId);
      if (!piece) {
        unplaced++;
        continue;
      }
      // A part of a PDF page has no words to be found again by: it is shown on the version it was made on only.
      if (pdfMap && a.anchor.versionId !== r.versionId) {
        unplaced++;
        continue;
      }
      const who = a.authorId === r.snap.me.id ? 'You' : (r.snap.members.find((m) => m.id === a.authorId)?.name ?? 'A member');
      if ('rect' in a.anchor) {
        regions.push({ id: a.id, blockId: a.anchor.figureId, rect: a.anchor.rect, title: `${who}: ${a.anchor.area ? `${AREA_SAID} ` : ''}${a.part && a.part !== 'other' ? `${PART_NAME[a.part]}. ` : ''}${a.body || called}`, category: a.category, ...(colour ? { colour } : {}), ...(a.anchor.area && a.anchor.rects?.length ? { rects: a.anchor.rects } : {}) });
        continue;
      }
      const same = a.anchor.versionId === r.versionId;
      const loc = locateInPiece(piece, a.anchor.quote, same ? { start: a.anchor.start, end: a.anchor.end } : undefined);
      if (!loc) {
        unplaced++;
        continue;
      }
      add(loc.blockId, { id: a.id, start: loc.start, end: loc.end, category: a.category, ...(colour ? { colour } : {}), ...(a.underline ? { underline: a.underline } : {}), kind: 'human', shared: a.audience.kind === 'project', author: who === 'You' ? undefined : who, title: `${who} · ${called}${a.body ? `: ${a.body}` : ''}` });
    }
    for (const f of r.snap.aiFragments) {
      if (f.workId !== work.id || f.kind !== 'highlight' || f.decision === 'rejected' || !f.quote?.verified || !f.category) continue;
      if (!isVisible(r, f) || keptFrom.has(f.id)) continue;
      // On a PDF the core found the quotation and says where it is, in the version it was made on.
      if (pdfMap && (!f.quote.at || f.versionId !== r.versionId)) continue;
      const piece = pieceById.get(f.quote.pieceId);
      const loc = pdfMap ? { blockId: pageBlockId(f.quote.at!.page), start: f.quote.at!.start, end: f.quote.at!.end } : piece && locateInPiece(piece, f.quote.text);
      if (!loc) continue;
      add(loc.blockId, { id: f.id, start: loc.start, end: loc.end, category: f.category, kind: 'ai', title: `${__RB_DEMO__ ? 'Simulated AI proposal' : 'AI proposal'} · ${CATEGORY_LABEL[f.category]}${f.decision === 'accepted' ? ' · kept' : ''}` });
    }
    let n = 0;
    for (const piece of doc.pieces) {
      for (const b of piece.blocks) {
        const text = markableText(b);
        if (text === null) continue;
        for (const h of findAll(text, query)) {
          add(b.id, { id: `find-${n}`, start: h.start, end: h.end, category: 'note', kind: 'find', title: 'Search match', findIndex: n, current: n === findIdx });
          findHits.push({ blockId: b.id, pieceId: piece.id, start: h.start, end: h.end });
          n++;
        }
        if (flash && flash.pieceId === piece.id) {
          const loc = flash.at ?? locateInPiece(piece, flash.quote);
          if (loc && loc.blockId === b.id) add(b.id, { id: 'flash', start: loc.start, end: loc.end, category: 'note', kind: 'find', title: 'Linked passage', findIndex: -1 });
        }
      }
    }
    if (part) regions.push({ id: SHOWN_PART, blockId: pageBlockId(part.page), rect: part.rect, title: 'The marked part', category: 'question' });
    return { marksByBlock: marks, regions, unplaced, findHits };
  }, [doc, r, work.id, query, flash, part, findIdx]);

  // ---------------------------------------------------------------- navigation
  // Each jump is carried out once: a new document (another version opened) does not replay the last note's jump and
  // its message (review M9-07). The first jump still waits for the document.
  const handledJump = useRef(-1);
  // The jump's wait outlives a change of document (the demonstration rebuilds it on each snapshot, which the jump
  // itself changes): it ends with the next jump or when the reader closes.
  const jumpTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (jumpTimer.current) clearInterval(jumpTimer.current); }, []);
  useEffect(() => {
    if (!jump || !doc || handledJump.current === jump.n) return;
    handledJump.current = jump.n;
    let target = jump.pieceId;
    let wantsBox = !!jump.quote;
    // A note on a PDF goes where the text map places it, as its mark does; a note with no single place goes nowhere
    // and says why, instead of flashing the first occurrence on its old page (review M8-01).
    const rel = jump.annotationId ? r.placements.get(jump.annotationId) : undefined;
    const region = jump.annotationId && r.pdf ? r.snap.annotations.find((a) => a.id === jump.annotationId && 'rect' in a.anchor) : undefined;
    if (region && region.anchor.versionId !== r.versionId) {
      const made = r.wv.versions.find((v) => v.version.id === region.anchor.versionId)?.version.label;
      setStatus(`This note is on a part of a page of ${made ? `the version “${made}”` : 'another version'}. Open that version in Files to see it.`);
      return;
    }
    // Outlined until the reader goes elsewhere.
    setPart(jump.part ?? null);
    if (jump.part) wantsBox = true;
    else if (jump.at) {
      target = pagePieceId(jump.at.page);
      setFlash({ pieceId: target, quote: '', at: { blockId: pageBlockId(jump.at.page), start: jump.at.start, end: jump.at.end } });
      wantsBox = true;
    } else if (rel) {
      if (rel.status === 'exact' || rel.status === 'moved') {
        target = pagePieceId(rel.page);
        setFlash({ pieceId: target, quote: jump.quote ?? '', at: { blockId: pageBlockId(rel.page), start: rel.start, end: rel.end } });
        if (rel.status === 'moved') setStatus('Found again in this version, not confirmed: check that this is the passage the note was made on.');
      } else {
        setStatus(
          rel.status === 'ambiguous'
            ? `This note's passage occurs ${rel.count} times in this version, so it is not placed. Its original quotation is kept in the note.`
            : "This note's passage is not found in this version. Its original quotation is kept in the note.",
        );
        return;
      }
    } else if (jump.quote) {
      setFlash({ pieceId: jump.pieceId, quote: jump.quote });
    }
    r.setCurrentPiece(target);
    // While the jump scrolls, the scroll position must not change the current piece:
    // otherwise "Mark as read" could apply to a piece the reader passed on the way.
    jumpingUntil.current = Date.now() + 1200;
    // A PDF's pages appear once its file is opened and the page view is loaded, and a page's text boxes once it is
    // drawn: the jump first goes to the page, then, for a passage, to its box, waiting up to 5 s (100 tries of 50 ms;
    // reviews M7-08, M8-04 and M8-05).
    let tries = 0;
    let atPage = false;
    if (jumpTimer.current) clearInterval(jumpTimer.current);
    const t = setInterval(() => {
      const box = wantsBox ? scrollRef.current?.querySelector(jump.part ? `[data-region-id="${SHOWN_PART}"]` : '[data-find-index="-1"]') : null;
      if (box) {
        clearInterval(t);
        box.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        // The flash's time starts now that it is seen, and the view follows the reader's own scrolling again once
        // the smooth scroll ends (review M9-07).
        setFlash((f) => (f ? { ...f, shown: true } : f));
        jumpingUntil.current = Date.now() + 800;
        return;
      }
      const page = atPage ? null : document.getElementById(`piece-${target}`);
      if (page) {
        atPage = true;
        page.scrollIntoView?.({ block: 'start', behavior: wantsBox ? 'auto' : 'smooth' });
        if (!wantsBox) {
          clearInterval(t);
          return;
        }
        jumpingUntil.current = Date.now() + 5000;
      }
      if (++tries >= 100) {
        clearInterval(t);
        wantsBox = false;
        setFlash(null);
        jumpingUntil.current = 0;
      }
    }, 50);
    jumpTimer.current = t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.n, doc]);
  useEffect(() => {
    if (!flash?.shown) return;
    const t = setTimeout(() => setFlash(null), 2400);
    return () => clearTimeout(t);
  }, [flash]);

  const onScroll = () => {
    const c = scrollRef.current;
    if (!c || !doc || Date.now() < jumpingUntil.current) return;
    const top = c.getBoundingClientRect().top + 90;
    let cur: string | null = null;
    for (const el of c.querySelectorAll<HTMLElement>('.doc-piece[data-piece]')) {
      if (el.getBoundingClientRect().top <= top) cur = el.dataset.piece ?? cur;
      else break;
    }
    if (cur && cur !== r.currentPiece) r.setCurrentPiece(cur);
  };

  const stepPiece = useCallback(
    (dir: 1 | -1) => {
      const i = r.units.findIndex((p) => p.id === r.currentUnit);
      const n = r.units[Math.max(0, Math.min(r.units.length - 1, i + dir))];
      if (n) r.goToUnit(n.id);
    },
    [r],
  );

  /**
   * Brings match k into view. A PDF page far from the view is not drawn and has no boxes yet: the view first goes to
   * the match's page, then to its box once the page is drawn (review M7-03).
   */
  const revealTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const revealHit = useCallback(
    (k: number) => {
      if (revealTimer.current) clearInterval(revealTimer.current);
      revealTimer.current = null;
      const root = scrollRef.current;
      const box = () => root?.querySelector(`[data-find-index="${k}"]`);
      const now = box();
      if (now) { now.scrollIntoView?.({ block: 'center' }); return; }
      const hit = findHits[k];
      if (!root || !hit) return;
      document.getElementById(`piece-${hit.pieceId}`)?.scrollIntoView?.({ block: 'center' });
      let tries = 0;
      revealTimer.current = setInterval(() => {
        const el = box();
        if (el || ++tries > 50) {
          clearInterval(revealTimer.current!);
          revealTimer.current = null;
          el?.scrollIntoView?.({ block: 'center' });
        }
      }, 100);
    },
    [findHits],
  );
  useEffect(() => () => { if (revealTimer.current) clearInterval(revealTimer.current); }, []);
  // A new query shows its first match at or after the current piece once the matches are computed, as PDF viewers
  // search from the current page; the document's first match only when none follows (review M8-05).
  const revealRef = useRef(revealHit);
  revealRef.current = revealHit;
  const firstFromHere = useRef<() => number>(() => 0);
  firstFromHere.current = () => {
    if (!doc) return 0;
    const order = new Map(doc.pieces.map((p, i) => [p.id, i]));
    const here = order.get(r.currentPiece ?? '') ?? 0;
    const k = findHits.findIndex((h) => (order.get(h.pieceId) ?? 0) >= here);
    return k < 0 ? 0 : k;
  };
  useEffect(() => {
    if (query.trim().length < 2) return;
    const t = setTimeout(() => {
      const k = firstFromHere.current();
      setFindIdx(k);
      revealRef.current(k);
    }, 0);
    return () => clearTimeout(t);
  }, [query]);

  /**
   * Keyboard selection (B-42, K-60): the current match, or the sentence it is in, becomes the selection, with the
   * selection's toolbar and its first button focused, so a passage can be highlighted or noted without a pointer.
   */
  const [toolbarFocus, setToolbarFocus] = useState(0);
  // When a selection made from the keyboard ends (an action, or Escape), the focus goes back to the find box.
  const keyboardSel = useRef(false);
  useEffect(() => {
    if (sel?.reposition) keyboardSel.current = true;
    // A selection made with the mouse replaces a keyboard one: ending it leaves the focus alone (review M18-05).
    else if (sel) keyboardSel.current = false;
    else if (!sel && keyboardSel.current) {
      keyboardSel.current = false;
      findRef.current?.focus();
    }
  }, [sel]);
  const selectHit = useCallback(
    (k: number, sentence: boolean) => {
      const hit = findHits[k];
      if (!hit) {
        setStatus(query.trim().length < 2 ? 'Type at least 2 characters to find a passage to select.' : 'No match to select.');
        return;
      }
      const piece = doc?.pieces.find((p) => p.id === hit.pieceId);
      const index = piece ? piece.blocks.findIndex((b) => b.id === hit.blockId) : -1;
      const block = piece && index >= 0 ? piece.blocks[index]! : null;
      const text = block ? markableText(block) : null;
      if (!piece || !block || text === null) return;
      const range = sentence ? sentenceAround(text, hit.start, hit.end) : { start: hit.start, end: hit.end };
      if (range.end - range.start < 2) {
        setStatus('This match is too short to highlight: select a sentence instead.');
        return;
      }
      if (range.end - range.start > 5000) {
        setStatus('This sentence is longer than a highlight can hold (5,000 characters).');
        return;
      }
      // On a PDF a page's one block is the page's text, so these are page offsets; elsewhere, offsets in the piece.
      const base = r.pdf ? 0 : (blockOffsets(piece)[index] ?? 0);
      const box = () => scrollRef.current?.querySelector(`[data-find-index="${k}"]`)?.getBoundingClientRect() ?? null;
      const at = box();
      if (!at) {
        setStatus('Go to the match first: it is not on screen yet.');
        return;
      }
      select({
        pieceId: piece.id,
        blockId: block.id,
        start: base + range.start,
        end: base + range.end,
        quote: text.slice(range.start, range.end),
        page: piece.page ?? 1,
        rect: { left: at.left, top: at.top, bottom: at.bottom, right: at.right },
        reposition: () => {
          const b = box();
          return b ? { left: b.left, top: b.top, bottom: b.bottom, right: b.right } : null;
        },
      });
      // The selection is not drawn on the page, so its beginning and its end are said (review M18-05).
      const quoted = text.slice(range.start, range.end).replace(/\s+/g, ' ');
      const shown = quoted.length > 120 ? `${quoted.slice(0, 70)} … ${quoted.slice(-40)}` : quoted;
      setStatus(`Selected ${sentence ? 'the sentence' : 'the match'}: “${shown}”. Choose an action, or Escape.`);
      setToolbarFocus((n) => n + 1);
    },
    [findHits, doc, r.pdf, select, query],
  );

  const gotoHit = useCallback(
    (i: number) => {
      if (!findHits.length) return;
      const k = ((i % findHits.length) + findHits.length) % findHits.length;
      setFindIdx(k);
      setTimeout(() => revealHit(k), 0);
    },
    [findHits, revealHit],
  );

  useEffect(() => {
    // False: the key did nothing here and is left to others.
    const run: Record<ReaderShortcut, (e: KeyboardEvent) => boolean | void> = {
      // The page in view, not the whole document, whose text could not be marked at once (Run 4 W7).
      selectPage: () => {
        const box = scrollRef.current?.getBoundingClientRect();
        const pages = [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-pdf-page]') ?? [])];
        if (!box || !pages.length) return false;
        const seen = (p: HTMLElement) => { const b = p.getBoundingClientRect(); return Math.max(0, Math.min(b.bottom, box.bottom) - Math.max(b.top, box.top)); };
        const page = pages.reduce((a, b) => (seen(b) > seen(a) ? b : a));
        const layer = page.querySelector('.textLayer');
        if (!layer?.textContent?.trim()) { setStatus('This page has no text to select.'); return; }
        const range = document.createRange();
        range.selectNodeContents(layer);
        const s = window.getSelection();
        s?.removeAllRanges();
        s?.addRange(range);
        document.dispatchEvent(new Event(SELECTION_MADE));
        setStatus(`Selected the text of page ${page.dataset.pdfPage}. Choose an action, or Escape.`);
      },
      next: () => stepPiece(1),
      previous: () => stepPiece(-1),
      read: () => {
        if (r.reader.mode !== 'pass2' || !r.currentUnit || (r.reader.pieces[r.currentUnit] ?? 'unread') !== 'unread') return false;
        void r.core.setPieceState(work.id, r.currentUnit, 'read');
      },
      highlight: () => keys.current.use('highlight'),
      underline: () => keys.current.use('underline'),
      category: (e) => keys.current.as({ category: KEY_CATEGORIES[Number(e.key) - 1]! }),
      note: () => keys.current.use('note'),
      region: () => { if (!doc) return false; keys.current.use('region'); },
      erase: () => { if (!doc) return false; keys.current.use('erase'); },
      deleteMark: () => keys.current.remove(),
      nextMark: () => keys.current.step(1),
      previousMark: () => keys.current.step(-1),
      editMark: () => keys.current.edit(),
      undoMark: () => keys.current.undo(),
      redoMark: () => keys.current.redo(),
      panels: () => { if (focusMode) setFocusMode(false); else setPanelsHidden((h) => !h); },
      find: () => { setFindOpen(true); setTimeout(() => findRef.current?.focus(), 0); },
      leave: () => {
        // Escape closes what is open; with nothing open, it leaves focus mode (review M12-07).
        if (tool !== 'select' || findOpen) {
          setTool('select');
          setFindOpen(false);
        } else if (focusMode) setFocusMode(false);
        else return false;
      },
    };
    const onKey = (e: KeyboardEvent) => {
      if (!scrollRef.current?.isConnected) return;
      const id = shortcutOf(READER_SHORTCUTS, e);
      // A key already handled (Escape closing the selection toolbar, review M13-09) does nothing more here.
      if (!id || (e.defaultPrevented && id !== 'find')) return;
      if (id !== 'find' && (isTyping(e.target) || (e.target as HTMLElement).closest?.('[role="dialog"]') || document.querySelector('.dialog'))) return;
      if (run[id](e) !== false) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepPiece, r, work.id, doc, tool, findOpen, focusMode, setFocusMode, setPanelsHidden]);

  // ---------------------------------------------------------------- actions
  const highlight = async (k: Kind, note?: string, underline = false) => {
    if (!sel || !doc || !r.versionId) return;
    const versionId = r.versionId;
    // A selection across pages is one mark per page (ADR 0060 §4); a part whose text could not be matched is marked by
    // area (§3).
    const parts = [sel, ...(sel.more ?? [])];
    const anchors: Annotation['anchor'][] = [];
    for (const part of parts) {
      if (part.area) {
        const rs = part.area.rects;
        const [x0, y0] = [Math.min(...rs.map((q) => q.x)), Math.min(...rs.map((q) => q.y))];
        const [x1, y1] = [Math.max(...rs.map((q) => q.x + q.w)), Math.max(...rs.map((q) => q.y + q.h))];
        anchors.push({ versionId, pieceId: part.pieceId, figureId: part.blockId, page: part.page, rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, area: true, rects: rs });
        continue;
      }
      const piece = doc.pieces.find((p) => p.id === part.pieceId);
      const full = piece ? pieceText(piece) : '';
      try {
        // On a PDF the anchor is the text map's (page offsets, the same context `relocate` compares; review M7-04).
        anchors.push(r.pdf && part.page ? anchorFromRange(r.pdf.map, versionId, part.page, part.start, part.end) : { versionId, pieceId: part.pieceId, quote: part.quote, prefix: full.slice(Math.max(0, part.start - 24), part.start), suffix: full.slice(part.end, part.end + 24), start: part.start, end: part.end, page: part.page });
      } catch {
        setStatus('This selection cannot be highlighted: select the text again.');
        return;
      }
    }
    if (anchors.some((a) => 'quote' in a && a.quote.length > 5000)) {
      setStatus('A highlight can hold at most 5,000 characters: select less.');
      return;
    }
    let ids: Id[];
    try {
      ids = await r.addMarks(anchors.map((anchor) => ({ workId: work.id, anchor, category: k.category, ...(k.own ? { own: k.own } : {}), ...(underline && !('area' in anchor) ? { underline } : {}), body: note ?? '', audience: { kind: 'private' } })));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'The mark could not be saved.');
      return;
    }
    const id = ids[0]!;
    const made = ids;
    clear();
    if (note === undefined && (k.own || k.category !== 'note')) setKindKey(kindValue(k));
    const byArea = anchors.some((a) => 'area' in a);
    setStatus(`${made.length > 1 ? `${made.length} marks, one on each page.` : markSaid(k, note !== undefined, !!underline)}${byArea ? ` ${AREA_SAID}` : ''} Only you see it.`);
    if (oneMark && tool !== 'select' && tool !== 'region') setTool('select');
    setFocusNote(id);
    // With a tool in hand one goes on marking: the panel beside the paper stays as it is.
    if (note !== undefined || (k.category === 'note' && !k.own && tool === 'select')) r.setRightTab('notes');
  };
  /** A tool acts on the selection there is; without one it stays in hand for the next. Taken again, it is put down. */
  const takeTool = (t: MarkTool) => {
    if (sel && t === 'note') setNoteRequest((n) => n + 1);
    else if (sel && (t === 'highlight' || t === 'underline')) void highlight(kind, undefined, t === 'underline');
    else setTool(t === tool ? 'select' : t);
    if (t === 'region') clear();
  };
  const chooseKind = (k: Kind) => {
    setKindKey(kindValue(k));
    if (sel) void highlight(k);
  };
  // What is selected with a tool in hand is marked at once. A double click may be the beginning of a triple one.
  const act = useRef<() => void>(() => undefined);
  act.current = () => { if (tool === 'highlight' || tool === 'underline') void highlight(kind, undefined, tool === 'underline'); };
  useEffect(() => {
    if (!sel?.clicks) return;
    const t = setTimeout(() => act.current(), sel.clicks === 2 ? 350 : 0);
    return () => clearTimeout(t);
  }, [sel]);

  const passed = r.snap.annotations.filter((a) => a.workId === work.id && isOfKind(a, filter)).sort((a, b) => noteOrder(r, a) - noteOrder(r, b));
  const atMark = passed.findIndex((a) => a.id === focusNote);
  const step = (dir: 1 | -1) => {
    const id = stepMark(passed.map((a) => a.id), atMark < 0 ? null : focusNote, dir);
    const a = passed.find((x) => x.id === id);
    if (!a) { setStatus(filter === 'all' ? 'There are no marks in this paper yet.' : 'There are no marks of this kind.'); return; }
    setFocusNote(a.id);
    setStatus(`${passed.indexOf(a) + 1} of ${passed.length}: ${kindNameOf(a, r.kinds)}, page ${a.anchor.page}`);
    r.jumpTo(a.anchor.pieceId, 'quote' in a.anchor ? a.anchor.quote : undefined, a.id);
  };
  keys.current = {
    use: takeTool,
    as: (k) => { chooseKind(k); if (!sel) setTool('highlight'); },
    step,
    edit: () => { if (!focusNote || !r.snap.annotations.some((a) => a.id === focusNote)) return false; r.openMark(focusNote); return true; },
    undo: () => { void r.undoMark(-1); return true; },
    redo: () => { void r.undoMark(1); return true; },
    // Delete removes the present mark, when it is one's own.
    remove: () => {
      const a = r.snap.annotations.find((x) => x.id === focusNote);
      if (!a) return false;
      if (a.authorId !== r.snap.me.id) { setStatus(`${memberName(r.snap, a.authorId)}’s mark: only they can remove it.`); return true; }
      void r.removeMark(a.id);
      return true;
    },
  };
  useEffect(() => { if (marksNews) setStatus(marksNews.text); }, [marksNews]);
  const [erasing, setErasing] = useState<Id[]>([]);
  const hovered = useRef<Id | null>(null);
  /** The marks under the eraser: outlined, named, and gathered while the button is down. */
  const gather = (target: Element, x: number, y: number) => {
    const root = scrollRef.current;
    if (!root) return;
    const me = r.snap.me.id;
    const marks = marksUnder(root, target, x, y).map((id) => r.snap.annotations.find((a) => a.id === id)).filter((a): a is Annotation => !!a);
    const mine = marks.find((a) => a.authorId === me);
    const other = marks.find((a) => a.authorId !== me);
    const s = stroke.current;
    if (s) {
      let grew = false;
      for (const a of marks) { const into = a.authorId === me ? s.mine : s.others; if (!into.has(a.id)) { into.add(a.id); grew = true; } }
      if (grew) setErasing([...s.mine]);
    }
    const at = mine?.id ?? other?.id ?? null;
    if (at === hovered.current) return;
    hovered.current = at;
    setEraseAt(mine?.id ?? null);
    if (s) return;
    if (mine) setStatus(`Click to erase the ${markWords(mine, r.kinds)}${marks.length > 1 ? `, or drag across the ${marks.length} marks here` : ''}.`);
    // As Delete and the core say it: in the reader, only its author removes a mark (review R5-2-08).
    else if (other) setStatus(`${memberName(r.snap, other.authorId)}’s mark: only they can remove it.`);
  };
  const finishStroke = async (s: { mine: Set<Id>; others: Set<Id> }) => {
    const others = s.others.size ? ` ${s.others.size === 1 ? 'One mark of another member stays' : `${s.others.size} marks of other members stay`}: only they can remove ${s.others.size === 1 ? 'it' : 'them'}.` : '';
    if (s.mine.size) await r.removeMarks([...s.mine], true, others);
    else if (others) setStatus(others.trim());
    setErasing([]);
    setEraseAt(null);
    hovered.current = null;
  };
  // The eraser put down: nothing stays outlined.
  useEffect(() => { if (tool !== 'erase') { setEraseAt(null); setErasing([]); stroke.current = null; hovered.current = null; } }, [tool]);
  const pick = (id: Id) => {
    const { x, y } = pointer.current;
    if (r.snap.annotations.some((a) => a.id === id)) {
      setFocusNote(id);
      r.setRightTab('notes');
    } else r.setRightTab('guide');
    r.openMark(id, { left: x, right: x, top: y, bottom: y });
  };
  /** Without words of the reader the passage speaks for itself. */
  const keepNugget = async (text: string) => {
    if (!sel) return;
    try {
      await r.core.saveNugget({ workId: work.id, kind: 'claim', text: text.trim() || sel.quote, quote: sel.quote, pieceId: sel.pieceId, checked: true, ...(r.pdf && r.versionId && sel.page ? { versionId: r.versionId, at: { page: sel.page, start: sel.start, end: sel.end } } : {}) });
      setStatus('Kept as a nugget. You find it in Pass 3.');
      clear();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'The nugget could not be saved.');
    }
  };
  const contextual = async (action: ContextualAction) => {
    if (!sel) return;
    const asked = { kind: 'contextual' as const, action, pieceId: r.unitsAt(sel)[0] ?? sel.pieceId, selection: sel.quote, ...(r.pdf && sel.page ? { at: { page: sel.page, start: sel.start, end: sel.end } } : {}) };
    clear();
    const res = await g.run(asked);
    if (res.ok) r.setRightTab('ask');
    if (!res.ok || res.notice) setStatus(res.ok ? res.notice! : res.reason);
  };
  const copy = async (quote = sel?.quote, page = sel?.page) => {
    if (!quote) return;
    try {
      const [cited] = await withKeys(r.core, r.core.getSnapshot(), [work]);
      const text = `“${quote}” (${cited!.citationKey}, p. ${page})`;
      await navigator.clipboard?.writeText(text);
      setStatus('Copied with citation');
      wasCited(r.core);
    } catch {
      setStatus('Copy is not available here');
    }
    clear();
  };

  /** The right mouse button: on a selection what can be done with it, on a mark what can be changed (U-13). */
  const onContextMenu = (e: React.MouseEvent) => {
    if (!doc || regionMode) return;
    // The menu key has no place of its own.
    const [x, y] = e.clientX || e.clientY ? [e.clientX, e.clientY] : sel ? [sel.rect.left, sel.rect.bottom] : [0, 0];
    const heading = (label: string): MenuItem => ({ label, heading: true });
    if (sel) {
      // A selection by area or across pages has no words to keep, copy or ask about (review R5-2-03).
      const words = holdsWords(sel);
      const allowed = words && r.aiOn && aiRequestAllowed(r.unitsAt(sel), r.aiCtx, r.snap.me.id).visible;
      const asks = allowed ? CONTEXTUAL.filter((c) => r.canAsk({ kind: 'contextual', action: c.action })) : [];
      setMenu({ x, y, label: 'On the selection', items: [
        heading('Highlight as'),
        ...allKinds(r.kinds).map((k) => ({ label: nameOfKind(k), icon: <KindMark kind={k} withLabel={false} />, onSelect: () => void highlight(k) })),
        { label: '', separator: true },
        { label: 'Underline', shortcut: 'U', onSelect: () => void highlight(kind, undefined, true) },
        { label: 'Add a note…', shortcut: 'N', onSelect: () => setNoteRequest((n) => n + 1) },
        ...(words ? [{ label: 'Keep as a nugget', onSelect: () => void keepNugget('') }, { label: 'Copy with citation', onSelect: () => void copy() }] : []),
        ...(asks.length ? [{ label: '', separator: true }, heading(__RB_DEMO__ ? 'Simulated AI' : 'Ask a model'), ...asks.map((c) => ({ label: c.label, onSelect: () => void contextual(c.action) }))] : []),
      ] });
      e.preventDefault();
      return;
    }
    const under = marksUnder(scrollRef.current!, e.target as Element, x, y);
    const a = under.map((id) => r.snap.annotations.find((n) => n.id === id)).find((n) => !!n);
    const at = { left: x, right: x, top: y, bottom: y };
    if (!a) {
      const proposal = under.find((id) => r.snap.aiFragments.some((f) => f.id === id));
      if (!proposal) return;
      setMenu({ x, y, label: 'On the proposal', items: [{ label: 'Keep or set aside…', onSelect: () => r.openMark(proposal, at) }] });
      e.preventDefault();
      return;
    }
    setFocusNote(a.id);
    const mine = a.authorId === r.snap.me.id;
    const quote = 'quote' in a.anchor ? a.anchor.quote : null;
    const change = (patch: MarkPatch) => void r.changeMark(a, patch).catch((x: unknown) => setStatus(x instanceof Error ? x.message : 'This could not be saved.'));
    setMenu({ x, y, label: 'On the mark', items: [
      { label: mine ? 'Colour, note and more…' : 'Show…', shortcut: 'E', onSelect: () => r.openMark(a.id, at) },
      ...(mine ? [heading('Make it'), ...allKinds(r.kinds).filter((k) => kindValue(k) !== kindValue(a)).map((k) => ({ label: nameOfKind(k), icon: <KindMark kind={k} withLabel={false} />, onSelect: () => change(k.own ? { own: k.own } : { category: k.category }) })), { label: '', separator: true }] : []),
      ...(mine && quote !== null ? [{ label: a.underline ? 'Highlight instead of underlining' : 'Underline instead of highlighting', onSelect: () => change({ underline: !a.underline }) }] : []),
      ...(quote !== null ? [{ label: 'Copy with citation', onSelect: () => void copy(quote, a.anchor.page) }] : []),
      { label: 'Show in Notes', onSelect: () => r.setRightTab('notes') },
      ...(mine ? [{ label: 'Delete', danger: true, onSelect: () => void r.removeMark(a.id) }] : []),
    ] });
    e.preventDefault();
  };

  const pieces = doc?.pieces ?? [];
  const lockedPieces = new Set(r.reader.mode === 'pass2' ? pieces.filter((p) => (r.reader.pieces[p.id] ?? 'unread') === 'unread').map((p) => p.id) : []);
  const cur = pieces.find((p) => p.id === r.currentPiece);
  const unit = r.units.find((u) => u.id === r.currentUnit);
  const otherVersions = r.wv.versions.filter((v) => v.version.kind === 'pdf').length;
  const latest = [...r.wv.versions].reverse().find((v) => v.version.kind === 'pdf')?.version.id;
  const shownFile = r.wv.versions.find((v) => v.version.id === r.versionId)?.version;
  const notesCount = r.snap.annotations.filter((a) => a.workId === work.id).length;
  // The paper's share of the window (walkthrough W-I01; measured in tests/electron/layout.spec.ts): standard reading
  // hides the outline and keeps a narrow side panel (75 to 81 % from 1024 to 1920 px); guided reading shows both
  // (60 to 70 %), without the outline below 1280 px. Each layout keeps the person's own sizes and choices.
  const layout = r.reader.mode === 'standard' ? 'standard' : 'guided';
  const width = useWindowWidth();
  const { outlineWidth, rightWidth, narrow, outlineMax, rightMax } = readerDefaults(layout, width);
  const discCount = r.snap.discussions.filter((d) => d.workId === work.id).length;

  return (
    <div className={`reader ${focusMode ? 'is-focus' : ''}`} data-mode={r.reader.mode}>
      <header className="reader-header">
        <button type="button" className="icon-btn" aria-label="Back to Library" title="Back to Library" onClick={() => nav.goArea('library')}>
          <ArrowLeft size={16} />
        </button>
        <div className="reader-title">
          <h1 className="truncate" title={work.title}>
            {work.title}
          </h1>
          <div className="small muted truncate">
            {r.wv.group && <strong>Shared in {r.wv.group.name} · your highlights, notes and progress are private and stay on this computer · </strong>}
            {authorsShort(namesOf(work))} · {work.venue} {yearLabel(work.year)} · <span className="mono">{work.citationKey}</span>
          </div>
        </div>
        <span className="spacer" />
        <label className="sr-only" htmlFor={`mode-${tabKey}`}>
          Reading mode
        </label>
        <select id={`mode-${tabKey}`} className="select select-sm mode-select" value={r.reader.mode} onChange={(e) => void r.core.setMode(work.id, e.target.value as ReadingMode)}>
          {MODES.map((m) => (
            <option key={m} value={m}>
              {MODE_LABEL[m]}
            </option>
          ))}
        </select>
        {r.aiOn ? (
          <Pill tone="ai" title={`${__RB_DEMO__ ? 'Simulated AI: no model and no network' : 'AI'}. Effective privacy rule: ${policyLabel}`}>
            {__RB_DEMO__ ? 'Simulated AI' : 'AI'}
            <span className="pill-detail"> · {policyLabel}</span>
          </Pill>
        ) : (
          <Pill tone="muted" title={r.aiOffReason ?? ''}>
            AI off
          </Pill>
        )}
        <div className="toolbar" role="toolbar" aria-label="Reader tools">
          <button type="button" className={`icon-btn ${findOpen ? 'is-on' : ''}`} aria-label={keyLabel('Find in paper (Ctrl+F)')} title={keyLabel('Find in paper (Ctrl+F)')} onClick={() => { setFindOpen(!findOpen); setTimeout(() => findRef.current?.focus(), 0); }}>
            <Search size={15} />
          </button>
          <button type="button" className={`icon-btn ${barShown ? 'is-on' : ''}`} aria-pressed={barShown} aria-label="Marking tools" title="Show or hide the marking tools" onClick={() => showBar(!barShown)}>
            <Highlighter size={15} />
          </button>
          {r.pdf && (
            <button type="button" className={`icon-btn ${fitting ? 'is-on' : ''}`} aria-pressed={fit} aria-label="Fit to width" title="Fit the pages to the reader’s width" onClick={() => setFit(!fit)}>
              <ArrowLeftRight size={15} />
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Smaller text" title="Smaller text" onClick={() => zoomBy(-1)}>
            <Minus size={15} />
          </button>
          <span className="small muted" aria-live="polite" style={{ minWidth: 34, textAlign: 'center' }}>
            {percent}%
          </span>
          <button type="button" className="icon-btn" aria-label="Larger text" title="Larger text" onClick={() => zoomBy(1)}>
            <Plus size={15} />
          </button>
          <button type="button" className={`icon-btn ${splitWorkId ? 'is-on' : ''}`} aria-pressed={!!splitWorkId} aria-label="Compare side by side" title="Compare side by side" onClick={() => (splitWorkId ? nav.update(tabKey, { kind: 'paper', workId: work.id }) : setSplitPick(true))}>
            <Columns2 size={15} />
          </button>
          {!r.wv.group && (
            <button type="button" className="icon-btn" aria-label="Export citation" title="Export BibTeX or LaTeX" onClick={() => setExporting(true)}>
              <FileDown size={15} />
            </button>
          )}
          <button type="button" className={`icon-btn ${focusMode ? 'is-on' : ''}`} aria-pressed={focusMode} aria-label="Focus mode: the paper alone" title="Focus mode: hide the panels and the sidebar" onClick={() => setFocusMode(!focusMode)}>
            {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </header>
      {barShown && (
        <MarkToolbar tool={tool} onTool={takeTool} kind={kind} kinds={r.kinds} colours={r.snap.settings.highlightColors} onKind={chooseKind} onManage={() => nav.goArea('settings')} filter={filter} onFilter={setFilter} count={passed.length} at={atMark + 1} onStep={step} onHide={() => { setTool('select'); showBar(false); }} disabled={!doc} oneMark={oneMark} onOneMark={setOneMark} undo={history.undo} redo={history.redo} onUndo={(d) => void r.undoMark(d)} />
      )}
      {findOpen && (
        <div className="find-bar" role="search">
          <Search size={14} aria-hidden />
          <input
            ref={findRef}
            className="input input-sm"
            aria-label="Find in paper"
            placeholder="Find in paper"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFindIdx(0);
              // A selection made from the previous query's match no longer belongs to the toolbar's place (review M18-05).
              if (keyboardSel.current) {
                keyboardSel.current = false;
                clear();
              }
            }}
            onKeyDown={(e) => {
              // Ctrl+Enter selects the match, Ctrl+Shift+Enter its sentence (B-42); Enter goes to the next match.
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                selectHit(findIdx, e.shiftKey);
              } else if (e.key === 'Enter') gotoHit(findIdx + (e.shiftKey ? -1 : 1));
              if (e.key === 'Escape') setFindOpen(false);
            }}
          />
          <span className="small muted" aria-live="polite">
            {query.trim().length < 2 ? 'Type at least 2 characters' : findHits.length ? `${findIdx + 1} of ${findHits.length}` : 'No matches'}
          </span>
          <button type="button" className="btn btn-sm btn-ghost" disabled={!findHits.length} onClick={() => gotoHit(findIdx - 1)}>
            Previous
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={!findHits.length} onClick={() => gotoHit(findIdx + 1)}>
            Next
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={!findHits.length} title={keyLabel('Select the match (Ctrl+Enter)')} onClick={() => selectHit(findIdx, false)}>
            Select match
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={!findHits.length} title={keyLabel('Select its sentence (Ctrl+Shift+Enter)')} onClick={() => selectHit(findIdx, true)}>
            Select sentence
          </button>
          <button type="button" className="icon-btn" aria-label="Close find" onClick={() => { setFindOpen(false); setQuery(''); }}>
            <X size={14} />
          </button>
        </div>
      )}
      {regionMode && (
        <div className="region-hint small" role="status">
          {r.pdf
            ? 'Region tool: drag over a figure, table or equation on a page. Or Tab to a page and place a frame with the arrow keys, change its size with Shift, and press Enter. Esc to stop.'
            : 'Region tool: drag over a figure, table or equation, or Tab to one and press Enter to select all of it. Esc to stop.'}
        </div>
      )}
      {/* Above the paper, not in the outline, so it is seen with every panel layout (walkthrough W-I01). */}
      {unplaced > 0 && (
        <div className="callout callout-info small reader-banner" role="status">
          <span>
            <strong>{unplaced}</strong> note(s) could not be placed in this version. They are kept in the Notes tab with their original quotation.
          </span>
        </div>
      )}
      {r.versionId && latest && r.versionId !== latest && (
        <div className="callout callout-info small reader-banner">
          {shownFile?.kind === 'supplement' ? `You are reading a further file of this paper (${shownFile.label}), not the paper itself.` : `You are reading an older version (${shownFile?.label}). Notes made on other versions are placed by their quotation; those that cannot be placed are listed, not moved.`}
          <button type="button" className="btn btn-sm" onClick={() => onOpenVersion(latest)}>
            {shownFile?.kind === 'supplement' ? 'Open the paper' : 'Open latest'}
          </button>
        </div>
      )}

      <div className="split reader-body">
        <SidePanel key={`outline-${layout}`} id={`reader-outline-${layout}`} side="left" initial={outlineWidth} min={160} max={outlineMax} label="outline" forceCollapsed={focusMode || panelsHidden} initialCollapsed={layout === 'standard' || narrow}>
          <div className="panel-header">Outline</div>
          <nav aria-label="Paper outline" className="outline">
            {r.units.map((p) => {
              const st = r.reader.pieces[p.id] ?? 'unread';
              return (
                <button key={p.id} type="button" className={`outline-item ${p.id === r.currentUnit ? 'is-current' : ''} ${p.kind === 'figure' ? 'is-fig' : ''}`} aria-current={p.id === r.currentUnit ? 'location' : undefined} onClick={() => r.goToUnit(p.id)}>
                  <span className="grow truncate">{pieceName(p)}</span>
                  {r.reader.mode === 'pass2' && <span className={`piece-badge st-${st}`}>{PIECE_LABEL[st]}</span>}
                </button>
              );
            })}
            {!doc && <p className="small muted panel-section">No text to outline.</p>}
          </nav>
          <div className="panel-section small legend-mini" aria-label="Highlight legend">
            {KINDS.map((c) => (
              <CategoryMark key={c} category={c} />
            ))}
            <span className="muted">
              Striped = {demo ? 'simulated ' : ''}AI proposal · dotted underline = shared by a member{r.pdf ? ' · dashed outline = found again in this version, not confirmed' : ''}
            </span>
          </div>
        </SidePanel>

        <div className="split-main reader-center">
          {/* Where the field for a note opens when there is no room beside the page: it moves the paper down, never covers it (Run 4 W6). */}
          <div className="note-dock" />
          <div className="reader-docs">
            <div
              ref={scrollRef}
              className={`doc-scroll ${regionMode ? 'is-region-mode' : tool !== 'select' ? `is-marking with-${tool}` : ''}`}
              data-erasing={tool === 'erase' && stroke.current ? 'yes' : undefined}
              onClickCapture={(e) => { pointer.current = { x: e.clientX, y: e.clientY }; if (tool === 'erase') { e.stopPropagation(); e.preventDefault(); } }}
              onPointerDownCapture={(e) => {
                if (tool !== 'erase' || e.button !== 0) return;
                // A press on the scroll bar is the bar's, never a stroke: left alone, so that the bar is dragged on every
                // system (review R5-2-09; on macOS the eraser's capture won it at times, release run 53018270651).
                const el = e.currentTarget as HTMLElement;
                const r = el.getBoundingClientRect();
                const onBar = (el.clientWidth > 0 && e.clientX >= r.left + el.clientLeft + el.clientWidth) || (el.clientHeight > 0 && e.clientY >= r.top + el.clientTop + el.clientHeight);
                if (onBar) return;
                // Nothing is selected or dragged with the eraser: the stroke is its own.
                e.preventDefault();
                e.stopPropagation();
                stroke.current = { mine: new Set(), others: new Set() };
                try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* a pointer the system no longer tracks */ }
                gather(e.target as Element, e.clientX, e.clientY);
              }}
              onPointerMoveCapture={(e) => { if (tool === 'erase') gather(document.elementFromPoint?.(e.clientX, e.clientY) ?? (e.target as Element), e.clientX, e.clientY); }}
              onPointerUpCapture={(e) => {
                const s = stroke.current;
                if (tool !== 'erase' || !s) return;
                stroke.current = null;
                try { (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId); } catch { /* already released */ }
                void finishStroke(s);
              }}
              onPointerLeave={() => { if (tool === 'erase') setEraseAt(null); }}
              onContextMenu={onContextMenu}
              style={{ ['--doc-size' as string]: `${zoom}px` }}
              onScroll={onScroll}
              tabIndex={0}
              aria-label={`Paper text: ${work.title}`}
              role="region"
            >
              {error ? (
                <ReaderError error={error} noFile={!latest} onKept={(id) => nav.openPaper(id)} />
              ) : !doc ? (
                opening ? <p className="muted small reader-opening" role="status">Opening the PDF…</p> : null
              ) : r.hidePaper ? (
                <div className="paper-hidden">
                  <BookOpenText size={28} aria-hidden />
                  <p>The paper is hidden while you rebuild the argument from memory.</p>
                  <button type="button" className="btn btn-sm" onClick={() => r.setHidePaper(false)}>
                    Show the paper
                  </button>
                </div>
              ) : r.pdf ? (
                <Suspense fallback={<p className="muted small reader-opening" role="status">Opening the PDF…</p>}>
                <PdfDocumentView
                  pdf={r.pdf.proxy}
                  map={r.pdf.map}
                  doc={doc}
                  scale={pdfScale}
                  marksByBlock={marksByBlock}
                  regions={regions}
                  onRegion={regionMode ? (d) => { setRegion(d); setTool('select'); } : undefined}
                  onMarkClick={pick}
                />
                </Suspense>
              ) : (
                <DocumentView
                  doc={doc}
                  work={work}
                  marksByBlock={marksByBlock}
                  regions={regions}
                  currentPiece={r.currentPiece}
                  pieceStates={r.reader.mode === 'pass2' ? r.reader.pieces : null}
                  lockedPieces={lockedPieces}
                  regionMode={regionMode}
                  onRegion={(d) => {
                    setRegion(d);
                    setTool('select');
                  }}
                  onPieceClick={(id) => r.reader.mode === 'pass2' && r.setCurrentPiece(id)}
                  onMarkClick={pick}
                  versionLabel={r.wv.versions.find((v) => v.version.id === r.versionId)?.version.label}
                />
              )}
            </div>
            {splitWorkId && <SplitPane workId={splitWorkId} onClose={() => nav.update(tabKey, { kind: 'paper', workId: work.id })} />}
          </div>
          <footer className="reader-footer">
            <span>
              {/* A PDF's pieces are its pages: "Page 3 of 14", not "Page 3 · p. 3 of 14" (review M8-08). */}
              {cur ? (r.pdf ? pieceName(cur) : `${pieceName(cur)} · p. ${cur.page}`) : '—'}
              {doc ? ` of ${Math.max(...doc.pieces.map((p) => p.page))}` : ''}
            </span>
            {r.pdf && unit && unit.kind !== 'page' && <span className="truncate">· {pieceName(unit)}</span>}
            {r.reader.mode === 'pass2' && unit && <span className={`piece-badge st-${r.reader.pieces[unit.id] ?? 'unread'}`}>{PIECE_LABEL[r.reader.pieces[unit.id] ?? 'unread']}</span>}
            <span className="spacer" />
            {status && (
              <span role="status" className="reader-status">
                {status}
              </span>
            )}
            {tool === 'erase' && (eraseAt || erasing.length > 0) && (
              <style>{`${[...new Set([eraseAt, ...erasing])].filter(Boolean).map((id) => `.doc-scroll [data-mark-id="${id}"], .doc-scroll [data-region-id="${id}"], .doc-scroll [data-mark-ids~="${id}"]`).join(', ')} { outline: 2px dashed var(--danger, #c0392b); outline-offset: 1px; opacity: 0.55; }`}</style>
            )}
            {!r.wv.group && (
              <span className="row small" title={r.wv.sync.because}>
                <ResidencyIcon r={r.wv.sync.residency} /> {RESIDENCY_LABEL[r.wv.sync.residency]}
              </span>
            )}
            {!r.wv.group && <AiReach workId={r.wv.work.id} />}
            <span className="muted">{otherVersions > 1 ? `${otherVersions} versions` : '1 version'}</span>
            <span className="muted">
              <kbd>J</kbd>/<kbd>K</kbd> pieces{r.reader.mode === 'pass2' ? ' · ' : ''}
              {r.reader.mode === 'pass2' && (
                <>
                  <kbd>M</kbd> mark read
                </>
              )}
            </span>
          </footer>
        </div>

        <SidePanel key={`right-${layout}`} id={`reader-right-${layout}`} side="right" initial={rightWidth} min={190} max={rightMax} label="reading guide" forceCollapsed={focusMode || panelsHidden} openRequest={sideOpenRequest}>
          <div className="subtabs reader-tabs" role="tablist" aria-label="Reader panels">
            {(
              [
                ['guide', MODE_LABEL[r.reader.mode].split(' · ')[0] === 'Standard' ? 'Guide' : MODE_LABEL[r.reader.mode].split(' · ')[0]],
                ['ask', 'Ask'],
                ['notes', `Notes`, notesCount],
                ['discussion', 'Discussion', discCount],
                ['sources', 'Files'],
              ] as [RightTab, string, number?][]
            ).map(([t, label, count]) => (
              <button key={t} type="button" role="tab" id={`rt-${tabKey}-${t}`} aria-selected={rightTab === t} aria-controls={`rp-${tabKey}`} className={`subtab ${rightTab === t ? 'is-active' : ''}`} onClick={() => r.setRightTab(t)}>
                {label}
                {count ? <span className="count">{count}</span> : null}
              </button>
            ))}
          </div>
          <div className="reader-panel" role="tabpanel" id={`rp-${tabKey}`} aria-labelledby={`rt-${tabKey}-${rightTab}`}>
            {!r.aiOn && rightTab === 'guide' && <div className="callout small ai-off-note">{r.aiOffReason} Every step can be done by hand; your notes and highlights stay.</div>}
            {rightTab === 'guide' && (doc || (r.reader.mode === 'pass1' && !latest) ? <Guide /> : <p className="panel-section small muted">The reading guide needs the paper text.</p>)}
            {rightTab === 'ask' && (doc ? <AskWithSelections /> : <p className="panel-section small muted">Asking needs the paper text.</p>)}
            {rightTab === 'notes' && <NotesPanel focusId={focusNote} filter={filter} onFilter={setFilter} />}
            {rightTab === 'discussion' && <DiscussionPanel />}
            {rightTab === 'sources' && <SourcesPanel onOpenVersion={onOpenVersion} onKept={(id) => nav.openPaper(id)} />}
          </div>
        </SidePanel>
      </div>

      {card && <MarkCard key={card.id} id={card.id} at={card.at} focus={card.focus} onClose={() => setCard(null)} onCopy={(quote, page) => void copy(quote, page)} />}
      {menu && <PopupMenu x={menu.x} y={menu.y} label={menu.label} items={menu.items} onClose={() => setMenu(null)} />}
      {sel && !regionMode && !(sel.clicks && (tool === 'highlight' || tool === 'underline')) && <SelectionToolbar sel={sel} focusRequest={sel.reposition ? toolbarFocus : 0} noteRequest={noteRequest} noteFirst={tool === 'note'} busy={!!g.busy} onHighlight={(k, n) => void highlight(k, n)} onUnderline={() => void highlight(kind, undefined, true)} onNugget={(t) => void keepNugget(t)} onAi={(a) => void contextual(a)} onCopy={() => void copy()} onClose={clear} />}
      {region && <RegionDialog draft={region} onClose={() => setRegion(null)} onSaved={(id) => { setRegion(null); setFocusNote(id); r.setRightTab('notes'); }} />}
      {exporting && <ExportDialog workIds={[work.id]} onClose={() => setExporting(false)} title={`Export ${work.citationKey}`} />}
      {splitPick && (
        <SplitPicker
          onClose={() => setSplitPick(false)}
          onPick={(id) => {
            setSplitPick(false);
            nav.update(tabKey, { kind: 'paper', workId: work.id, split: id });
          }}
        />
      )}
    </div>
  );
}

function Guide() {
  const r = useReader();
  const mode = r.reader.mode;
  const body = (() => {
    switch (mode) {
      case 'pass1':
        return <Pass1Guide />;
      case 'pass2':
        return <Pass2Guide />;
      case 'pass3':
        return <Pass3Guide />;
      case 'critical':
        return <CriticalGuide />;
      default:
        return <StandardGuide />;
    }
  })();
  return (
    <>
      {body}
      {mode !== 'standard' && (
        <p className="panel-section small muted guide-credit">
          Guided reading follows S. Keshav and Yashar Ganjali, “How to Read a Paper Using AI”, building on S. Keshav’s three-pass method.
        </p>
      )}
    </>
  );
}

function AskWithSelections() {
  const r = useReader();
  const ex = r.snap.aiFragments.filter((f) => f.workId === r.wv.work.id && f.kind === 'explanation' && isVisible(r, f));
  return (
    <>
      {ex.length > 0 && <ExplanationList items={ex} />}
      <AskPanel />
    </>
  );
}

function ExplanationList({ items }: { items: ReaderCtxValue['snap']['aiFragments'] }) {
  return (
    <section className="panel-section" aria-label="About your selections">
      <div className="section-title">
        <h3>About your selections</h3>
      </div>
      {[...items].reverse().map((f) => (
        <ExplanationItem key={f.id} f={f} />
      ))}
    </section>
  );
}

function ExplanationItem({ f }: { f: ReaderCtxValue['snap']['aiFragments'][number] }) {
  const r = useReader();
  return (
    <div className="stack" style={{ marginBottom: 8 }}>
      <div className="small muted">
        {String(f.meta?.action ?? 'explain')} · “{String(f.meta?.selection ?? '').slice(0, 90)}
        {String(f.meta?.selection ?? '').length > 90 ? '…' : ''}” · {pieceName(r.units.find((p) => p.id === f.pieceIds[0]))}
      </div>
      <AiItem f={f} />
    </div>
  );
}

function ReaderError({ error, noFile, onKept }: { error: string; noFile: boolean; onKept: (id: Id) => void }) {
  const r = useReader();
  // Only the demonstration has an online switch; the real application follows the network.
  const offline = useIsDemo() && !r.snap.sync.online;
  return (
    <div className="reader-error" role="alert">
      <BookOpenText size={30} aria-hidden />
      <h2>The paper cannot be shown</h2>
      <p>{error}</p>
      {noFile && <AddPdf workId={r.wv.work.id} primary onMerged={onKept} />}
      <div className="row-wrap" style={{ justifyContent: 'center' }}>
        <button type="button" className="btn btn-sm" onClick={() => r.setRightTab('sources')}>
          Show files and sharing
        </button>
        {__RB_DEMO__ && offline && (
          <button type="button" className="btn btn-sm" onClick={() => void r.core.setOnline(true)}>
            Go online (simulated)
          </button>
        )}
        {r.wv.work.url && /^https:\/\//i.test(r.wv.work.url) && (
          <a className="btn btn-sm btn-ghost" href={r.wv.work.url} target="_blank" rel="noreferrer noopener">
            Open source link
          </a>
        )}
      </div>
      <p className="small muted">Your notes, discussion and the paper’s details remain available in the side panels.</p>
    </div>
  );
}

/** The other paper beside the open one, to read and compare; notes are made in its own tab. */
function SplitPane({ workId, onClose }: { workId: Id; onClose: () => void }) {
  const r = useReader();
  const nav = useNav();
  const other = openablePaper(r.snap, workId);
  const remote = isRemote(r.core) ? r.core : null;
  const pdfPaper = usePdfPaper(remote, other, null, r.snap.capabilities?.pdfReader !== false);
  const authored = useMemo(() => (!remote && other ? r.core.openDocument(workId) : null), [remote, r.core, workId, other]);
  const opened = remote ? pdfPaper.opened : authored;
  const doc = opened && 'doc' in opened ? opened.doc : null;
  const versionId = opened && 'doc' in opened ? opened.versionId : null;
  const pdf = pdfPaper.pdf;
  const scrollRef = useRef<HTMLDivElement>(null);
  const available = useWidthWithin(scrollRef, pdf);
  const { marks, regions } = useMemo(() => {
    const marks = new Map<Id, MarkSpec[]>();
    const regions: RegionMark[] = [];
    if (!doc || !versionId) return { marks, regions };
    const add = (blockId: Id, a: { id: Id; category: HighlightCategory; colour?: string; underline?: true }, start: number, end: number, moved = false) =>
      marks.set(blockId, [...(marks.get(blockId) ?? []), { id: a.id, start, end, category: a.category, ...(a.colour ? { colour: a.colour } : {}), ...(a.underline ? { underline: a.underline } : {}), kind: 'human', moved, title: `${moved ? 'Found again in this version, not confirmed · ' : ''}${CATEGORY_LABEL[a.category]}` }]);
    for (const a of r.snap.annotations) {
      if (a.workId !== workId) continue;
      if ('rect' in a.anchor) {
        if (!pdf || a.anchor.versionId === versionId) regions.push({ id: a.id, blockId: a.anchor.figureId, rect: a.anchor.rect, title: `${a.anchor.area ? `${AREA_SAID} ` : ''}${a.body || CATEGORY_LABEL[a.category]}`, category: a.category, ...(a.colour ? { colour: a.colour } : {}), ...(a.anchor.area && a.anchor.rects?.length ? { rects: a.anchor.rects } : {}) });
      } else if (pdf) {
        // By the text map's rule, as in the paper's own tab (P1-6).
        const at = placeNote({ anchor: a.anchor, ...(a.confirmedAnchors ? { confirmedAnchors: a.confirmedAnchors } : {}) }, pdf.map, versionId);
        if (at.status === 'exact' || at.status === 'moved') add(pageBlockId(at.page), a, at.start, at.end, at.status === 'moved');
      } else {
        const piece: Piece | undefined = doc.pieces.find((p) => p.id === a.anchor.pieceId);
        const loc = piece && locateInPiece(piece, a.anchor.quote);
        if (loc) add(loc.blockId, a, loc.start, loc.end);
      }
    }
    return { marks, regions };
  }, [doc, pdf, versionId, r.snap.annotations, workId]);
  // Where this reader was in it: the place shown first, once its pages are there.
  const start = useRef(other?.reader?.lastPiece ?? null);
  useEffect(() => {
    if (!doc || !start.current || (pdf && !(available > 0))) return;
    const el = () => document.getElementById(`split-piece-${start.current}`);
    let tries = 0;
    const t = setInterval(() => {
      const at = el();
      if (at) at.scrollIntoView?.({ block: 'start' });
      if (at || ++tries >= 100) clearInterval(t);
    }, 50);
    return () => clearInterval(t);
    // The first time only: not when the window changes.
  }, [doc, pdf, available > 0]);
  return (
    <div className="split-pane" aria-label={`Comparison: ${other?.work.title ?? 'paper'}`} role="region">
      <div className="split-pane-head">
        <span className="truncate grow small strong">{other?.work.title ?? 'Unavailable'}</span>
        {other && <button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.openPaper(workId)}>Open in its tab</button>}
        <button type="button" className="icon-btn" aria-label="Close comparison" onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <div ref={scrollRef} className="doc-scroll" tabIndex={0} role="region" aria-label={`Paper text: ${other?.work.title ?? 'paper'}`} style={{ ['--doc-size' as string]: '13px' }}>
        {doc && other && pdf ? (
          available > 0 && (
            <Suspense fallback={<p className="muted small reader-opening" role="status">Opening the PDF…</p>}>
              <PdfDocumentView pdf={pdf.proxy} map={pdf.map} doc={doc} scale={fitScale(available, typicalPageWidth(pdf.map), BASE_SCALE)} marksByBlock={marks} regions={regions} idPrefix="split-" />
            </Suspense>
          )
        ) : doc && other ? (
          <DocumentView doc={doc} work={other.work} marksByBlock={marks} regions={regions} currentPiece={null} idPrefix="split-" />
        ) : (
          <p className="panel-section muted">{opened && 'error' in opened ? opened.error : other ? 'Opening the PDF…' : 'Not found or not shared with you.'}</p>
        )}
      </div>
    </div>
  );
}

/** Enough to choose from without a filter; a large library is found by typing. */
const PICK_MAX = 50;

function SplitPicker({ onClose, onPick }: { onClose: () => void; onPick: (id: Id) => void }) {
  const r = useReader();
  const [q, setQ] = useState('');
  const remote = isRemote(r.core);
  // In the application: papers with a PDF on this computer, also those of groups read here.
  const readable = (w: WorkView) => (remote ? w.versions.some((v) => v.version.kind === 'pdf' && v.fileAvailable) : w.work.hasBody);
  const all = [...r.snap.works, ...(remote ? (r.snap.groupPapers ?? []) : [])].filter((w) => w.work.id !== r.wv.work.id && readable(w) && w.work.title.toLowerCase().includes(q.trim().toLowerCase()));
  const options = all.slice(0, PICK_MAX);
  return (
    <Dialog title="Compare side by side" onClose={onClose}>
      <input className="input" aria-label="Filter papers" placeholder="Filter papers" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="pick-list">
        {options.map((w) => (
          <li key={w.work.id}>
            <button type="button" className="btn btn-ghost pick-item" onClick={() => onPick(w.work.id)}>
              <span className="truncate">{w.work.title}</span>
              <span className="small muted">
                {authorsShort(namesOf(w.work))} {yearLabel(w.work.year)}
              </span>
            </button>
          </li>
        ))}
        {options.length === 0 && <li className="small muted">{remote ? 'No other paper with a PDF on this computer matches.' : 'No other paper with text matches.'}</li>}
        {all.length > PICK_MAX && <li className="small muted">The first {PICK_MAX} of {all.length}. Type part of the title to find others.</li>}
      </ul>
    </Dialog>
  );
}

/** Questions to a model about a marked part of a PDF page. Its picture is drawn here, and shown before it is sent. */
function AskRegion({ draft, g, explained, onExplained }: { draft: RegionDraft; g: ReturnType<typeof useGenerate>; explained: Id[]; onExplained: (ids: Id[]) => void }) {
  const r = useReader();
  const [failed, setFailed] = useState(false);
  const sees = r.snap.settings.aiProvider.pictures === true;
  const ask = async (action: ContextualAction) => {
    setFailed(false);
    let picture: string;
    try {
      picture = await regionPicture(r.pdf!.proxy, draft.page, draft.rect);
    } catch {
      setFailed(true);
      return;
    }
    const { x, y, w, h } = draft.rect;
    const res = await g.run({ kind: 'contextual', action, pieceId: draft.pieceId, selection: draft.caption, region: { page: draft.page, rect: { x, y, w, h }, picture } });
    if (res.ok) onExplained(res.fragmentIds);
  };
  return (
    <div className="field">
      <label id="rg-ai">Ask a model about the picture of this part</label>
      {!r.aiOn || !sees ? (
        <span className="field-hint">{r.aiOn ? 'The model in Settings was not seen to recognise pictures. Choose one that does, and check it in Settings › AI and privacy.' : r.aiOffReason}</span>
      ) : (
        <div className="row-wrap" role="group" aria-labelledby="rg-ai">
          {CONTEXTUAL.filter((c) => r.canAsk({ kind: 'contextual', action: c.action })).map((c) => (
            <button key={c.action} type="button" className="btn btn-sm btn-ai" disabled={!!g.busy} onClick={() => void ask(c.action)}>{c.label}</button>
          ))}
        </div>
      )}
      {failed && <span className="field-hint" role="alert">This part of the page could not be drawn as a picture.</span>}
      <GenerateSaid g={g} />
      {r.snap.aiFragments.filter((f) => explained.includes(f.id)).map((f) => <AiItem key={f.id} f={f} />)}
    </div>
  );
}

/** The marked part on one of one's own wiki pages, drawn there from this file (REQ-WIKI-04). */
function OnWikiPage({ draft, versionId }: { draft: RegionDraft; versionId: Id }) {
  const r = useReader();
  const nav = useNav();
  const own = r.snap.wikiPages.filter((p) => p.audience.kind === 'private').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const [pageId, setPageId] = useState(own[0]?.id ?? '');
  const [caption, setCaption] = useState('');
  const [said, setSaid] = useState<{ text: string; pageId?: Id } | null>(null);
  const { x, y, w, h } = draft.rect;
  const put = async () => {
    setSaid(null);
    const page = r.snap.wikiPages.find((p) => p.id === pageId);
    if (!page) return setSaid({ text: 'That page is not there any more.' });
    const line = embedPart(r.wv.work.id, { page: draft.page, rect: { x, y, w, h }, versionId }, caption);
    try {
      await r.core.changeWikiPage(page.id, { body: `${page.body.trimEnd()}\n\n${line}\n`.trimStart(), was: page.body });
      setSaid({ text: `It is at the end of “${page.title}”.`, pageId: page.id });
    } catch (e) {
      setSaid({ text: e instanceof Error ? e.message : 'It could not be put there.' });
    }
  };
  return (
    <details className="field">
      <summary>Show this part on a wiki page</summary>
      {own.length === 0 ? <p className="small muted">You have no page of your own yet. Create one in the wiki first.</p> : (
        <div className="stack">
          <label htmlFor="rg-caption">Caption</label>
          <input id="rg-caption" className="input" maxLength={200} value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="What it shows (optional)" />
          <div className="row">
            <select className="select grow" aria-label="Wiki page" value={pageId} onChange={(e) => setPageId(e.target.value)}>{own.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
            <button type="button" className="btn btn-sm" onClick={() => void put()}>Put it there</button>
          </div>
        </div>
      )}
      {said && <p className="small" role="status">{said.text} {said.pageId && <button type="button" className="wikilink" onClick={() => nav.open({ kind: 'wiki', pageId: said.pageId! })}>Open the page</button>}</p>}
    </details>
  );
}

function RegionDialog({ draft, onClose, onSaved }: { draft: RegionDraft; onClose: () => void; onSaved: (id: Id) => void }) {
  const r = useReader();
  const g = useGenerate();
  const [kind, setKind] = useState<Kind>({ category: 'note' });
  const [what, setWhat] = useState<MarkPart | ''>('');
  const [problem, setProblem] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [aud, setAud] = useState('private');
  const [explained, setExplained] = useState<Id[]>([]);
  const whole = draft.rect.w >= 0.999 && draft.rect.h >= 0.999;
  const allowed = r.aiOn && (r.reader.mode !== 'pass2' || (r.reader.pieces[draft.pieceId] ?? 'unread') !== 'unread');
  const save = async () => {
    const audience: AnnotationAudience = aud === 'private' ? { kind: 'private' } : { kind: 'project', projectId: aud };
    try {
      onSaved(await r.addMark({
        workId: r.wv.work.id,
        anchor: { versionId: r.versionId ?? '', pieceId: draft.pieceId, figureId: draft.blockId, page: draft.page, rect: draft.rect },
        category: kind.category,
        ...(kind.own ? { own: kind.own } : {}),
        ...(what ? { part: what } : {}),
        body,
        audience,
      }));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The note could not be saved.');
    }
  };
  const frags = r.snap.aiFragments.filter((f) => explained.includes(f.id));
  return (
    <Dialog
      title={whole ? 'Note on the whole item' : 'Note on a region'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void save()}>
            Save note
          </button>
        </>
      }
    >
      <p className="small muted">{draft.caption.slice(0, 160)}</p>
      <div className="field">
        <label id="rg-cat">Category</label>
        <KindPicker labelledBy="rg-cat" value={kindValue(kind)} kinds={r.kinds} onPick={setKind} />
      </div>
      <div className="field">
        <label id="rg-part">What it is</label>
        <div className="row-wrap" role="radiogroup" aria-labelledby="rg-part">
          {PARTS.map((p) => <button key={p} type="button" role="radio" aria-checked={what === p} className={`btn btn-sm kind-choice ${what === p ? 'is-on' : ''}`} onClick={() => setWhat(what === p ? '' : p)}>{PART_NAME[p]}</button>)}
        </div>
      </div>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      <div className="field">
        <label htmlFor="rg-body">Note</label>
        <textarea id="rg-body" className="textarea" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="rg-aud">Who can see it</label>
        <select id="rg-aud" className="select" value={aud} onChange={(e) => setAud(e.target.value)}>
          <option value="private">Only me (private)</option>
          {r.groupProjects.map((p) => (
            <option key={p.id} value={p.id}>
              Members of {p.name}
            </option>
          ))}
        </select>
      </div>
      {r.pdf && r.versionId && <OnWikiPage draft={draft} versionId={r.versionId} />}
      {r.pdf && <AskRegion draft={draft} g={g} explained={explained} onExplained={setExplained} />}
      {!r.pdf && <div className="field">
        <button
          type="button"
          className="btn btn-sm btn-ai"
          style={{ alignSelf: 'flex-start' }}
          disabled={!allowed || !!g.busy}
          title={allowed ? (__RB_DEMO__ ? 'Simulated AI' : 'AI') : r.aiOn ? 'Mark this section as read first' : (r.aiOffReason ?? '')}
          onClick={() => void g.run({ kind: 'contextual', action: 'explain', pieceId: draft.pieceId, selection: draft.caption }).then((res) => res.ok && setExplained(res.fragmentIds))}
        >
          {g.busy ? 'Working…' : 'Explain this region'}
        </button>
        {!allowed && <span className="field-hint">{r.aiOn ? 'Mark this section as read first.' : r.aiOffReason}</span>}
        {g.error && <span className="field-hint">{g.error}</span>}
        {frags.map((f) => (
          <AiItem key={f.id} f={f} />
        ))}
      </div>}
    </Dialog>
  );
}

/** A mark in words, for the history and the status line: “claim on page 3”. */
function markWords(a: Pick<Annotation, 'category' | 'own' | 'underline' | 'part' | 'anchor'>, kinds: readonly OwnKind[]): string {
  const kind = a.own ? kindNameOf(a, kinds) : 'area' in a.anchor && a.anchor.area ? 'mark by area' : a.category === 'highlight' && a.underline ? 'underline' : 'rect' in a.anchor ? (a.part ? PART_NAME[a.part].toLowerCase() : 'region') : kindNameOf(a, kinds).toLowerCase();
  return `${kind} on page ${a.anchor.page}`;
}
/** What a change does, said before the mark: “the colour of”. */
function changeWords(p: MarkPatch): string {
  const what = [p.category !== undefined || p.own !== undefined ? 'kind' : null, p.colour !== undefined ? 'colour' : null, p.underline !== undefined ? 'line' : null, p.part !== undefined ? 'part' : null, p.body !== undefined ? 'note' : null].filter(Boolean);
  return what.length === 1 ? `changing the ${what[0]} of` : 'changing';
}
