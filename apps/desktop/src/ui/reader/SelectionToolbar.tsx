import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Gem, MessageSquarePlus, Sparkles, Underline } from 'lucide-react';
import type { ContextualAction } from '@researchbase/domain/client';
import { aiRequestAllowed } from '@researchbase/domain/policy/aiVisibility';
import { useReader } from './context';
import { allKinds, besideText, KindMark, kindValue, nameOfKind, useBeside, type Kind } from './marking';
import { holdsWords, type DocSelection } from './useSelection';

/** Windows at least this wide show the words beside the signs (U-13). */
const WORDS_FROM = 1280;
/** The width of the field for a note beside the passage, as reader.css gives it. */
const NOTE_WIDTH = 230;

export const CONTEXTUAL: { action: ContextualAction; label: string }[] = [
  { action: 'explain', label: 'Explain this' },
  { action: 'walkthrough', label: 'Walk me through it step by step' },
  { action: 'assumption', label: 'What does this assume?' },
  { action: 'evidence', label: 'Where is the evidence for this?' },
  { action: 'compare', label: 'Compare with papers I know' },
  { action: 'question', label: 'Ask me a question about this' },
  { action: 'limits', label: 'When would this not hold?' },
];

interface Props {
  sel: DocSelection;
  onHighlight: (kind: Kind, note?: string) => void;
  /** Underlines it, as the kind chosen above the paper. */
  onUnderline: () => void;
  /** Keeps the passage as a nugget (READ-PTHR-04), with what the reader says of it. */
  onNugget: (text: string) => void;
  onAi: (action: ContextualAction) => void;
  onCopy: () => void;
  onClose: () => void;
  busy: boolean;
  /** Changes when the selection was made from the keyboard: the toolbar's first button takes the focus (B-42). */
  focusRequest?: number;
  /** Changes when the key for a note was pressed: the field for it opens (U-17). */
  noteRequest?: number;
  /** The field for a note is open from the beginning: the note tool is on. */
  noteFirst?: boolean;
}

/** Floating toolbar for a text selection: highlight, note, copy with citation, contextual AI. */
export function SelectionToolbar({ sel, onHighlight, onUnderline, onNugget, onAi, onCopy, onClose, busy, focusRequest = 0, noteRequest = 0, noteFirst = false }: Props) {
  const r = useReader();
  const [menu, setMenu] = useState(false);
  const [noting, setNoting] = useState<'note' | 'nugget' | null>(noteFirst ? 'note' : null);
  const [note, setNote] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  // Parts of it marked by area hold no words to read (ADR 0060).
  const byArea = !!sel.area || !!sel.more?.some((m) => m.area);
  const allowed = !holdsWords(sel) ? { visible: false as const, reason: 'AI reads words: select text on one page whose words could be matched.' } : r.aiOn ? aiRequestAllowed(r.unitsAt(sel), r.aiCtx, r.snap.me.id) : { visible: false as const, reason: r.aiOffReason ?? 'AI is off.' };
  useEffect(() => {
    // In the capture phase, before the reader's own keys, and marked as handled: Escape closes the toolbar and nothing
    // else, such as focus mode (review M13-09).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  useEffect(() => {
    if (focusRequest) ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [focusRequest]);
  const seen = useRef(noteRequest);
  useEffect(() => {
    if (noteRequest === seen.current) return;
    seen.current = noteRequest;
    setNoting('note');
  }, [noteRequest]);
  const words = window.innerWidth >= WORDS_FROM;
  // The field for a note stands beside the passage, never over the paper's lines (Run 4 W6). Without room beside the
  // page it opens in a bar above the paper, which moves the paper down.
  const style = useBeside(ref, sel.rect, noting ? 'side' : 'above', `${noting}${words}`);
  // Decided while rendering, from the pages already laid out, so that the field is made once, in its place.
  const dock = useMemo(() => {
    if (!noting) return null;
    const box = (e: Element | null | undefined) => { const b = e?.getBoundingClientRect(); return b && b.width > 0 ? { left: b.left, right: b.right, top: b.top, bottom: b.bottom } : null; };
    const at = sel.rect;
    const page = [...document.querySelectorAll('.pdf-page, .doc-page')].map(box).find((p) => p && p.top <= at.bottom && p.bottom >= at.top && p.left <= at.right && p.right >= at.left) ?? null;
    const from = (document.querySelector('.reader')?.getBoundingClientRect().left ?? 0) + 8;
    const room = besideText(at, { width: NOTE_WIDTH, height: 90 }, page, box(document.querySelector('.reader [id^="reader-right-"]')), { width: window.innerWidth, height: window.innerHeight, from });
    return room ? null : document.querySelector<HTMLElement>('.note-dock');
  }, [noting, sel.rect]);
  const bar = (
    <div ref={ref} className={`selection-toolbar ${noting ? 'is-noting' : ''} ${dock ? 'is-docked' : ''}`} role="toolbar" aria-label="Selection actions" style={dock ? undefined : style} onMouseDown={(e) => e.target instanceof HTMLButtonElement && e.preventDefault()}>
      {noting ? (
        <form
          className="note-beside"
          onSubmit={(e) => {
            e.preventDefault();
            if (noting === 'nugget') onNugget(note);
            else onHighlight({ category: 'note' }, note);
          }}
        >
          <input autoFocus className="input input-sm" aria-label={noting === 'nugget' ? 'What to keep of the selection' : 'Note on the selection'} placeholder={noting === 'nugget' ? 'What to keep, in your own words' : 'Note (private unless you share it)'} value={note} onChange={(e) => setNote(e.target.value)} />
          <button type="submit" className="btn btn-sm btn-primary">
            Save
          </button>
        </form>
      ) : (
        <>
          {(byArea || !!sel.more?.length) && (
            <span className="sel-note small" role="note">
              {byArea ? 'The text here could not be matched: it is marked by area.' : `One mark on each of ${1 + sel.more!.length} pages.`}
            </span>
          )}
          {allKinds(r.kinds).map((k) => (
            <button key={kindValue(k)} type="button" className="sel-btn" title={`Highlight as ${nameOfKind(k)}`} aria-label={`Highlight as ${nameOfKind(k)}`} onClick={() => onHighlight(k)}>
              <KindMark kind={k} withLabel={words} />
            </button>
          ))}
          <button type="button" className="sel-btn" title="Underline (U)" aria-label="Underline" onClick={onUnderline}>
            <Underline size={15} aria-hidden />{words && ' Underline'}
          </button>
          <span className="sel-sep" aria-hidden />
          <button type="button" className="sel-btn" title="Add a note" aria-label="Add a note" onClick={() => setNoting('note')}>
            <MessageSquarePlus size={15} aria-hidden />{words && ' Add a note'}
          </button>
          {/* A nugget and a copy hold words: a selection by area has none, and one across pages is kept as marks. */}
          {holdsWords(sel) && (
            <>
              <button type="button" className="sel-btn" title="Keep as a nugget" aria-label="Keep as a nugget" onClick={() => setNoting('nugget')}>
                <Gem size={15} aria-hidden />{words && ' Nugget'}
              </button>
              <button type="button" className="sel-btn" title="Copy with citation" aria-label="Copy with citation" onClick={onCopy}>
                <Copy size={15} aria-hidden />{words && ' Copy'}
              </button>
            </>
          )}
          <span className="sel-sep" aria-hidden />
          <span style={{ position: 'relative' }}>
            <button
              type="button"
              className="sel-btn sel-ai"
              aria-haspopup="menu"
              aria-expanded={menu}
              disabled={!allowed.visible || busy}
              title={allowed.visible ? (__RB_DEMO__ ? 'Simulated AI about this passage' : 'AI about this passage') : allowed.reason}
              aria-label={allowed.visible ? 'AI about this passage' : `AI unavailable: ${allowed.reason}`}
              onClick={() => setMenu(!menu)}
            >
              <Sparkles size={15} /> {busy ? 'Working…' : 'AI'}
            </button>
            {menu && (
              <div className="popup-menu" role="menu" style={{ position: 'absolute', top: 30, right: 0, minWidth: 250 }}>
                {CONTEXTUAL.filter((c) => r.canAsk({ kind: 'contextual', action: c.action })).map((c) => (
                  <button
                    key={c.action}
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    onClick={() => {
                      setMenu(false);
                      onAi(c.action);
                    }}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}
          </span>
          {!allowed.visible && <span className="sel-reason small">{!holdsWords(sel) ? 'No words for AI' : r.reader.mode === 'pass2' ? 'Mark this section as read first' : 'AI off'}</span>}
        </>
      )}
    </div>
  );
  return dock ? createPortal(bar, dock) : bar;
}
