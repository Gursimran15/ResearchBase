import { ChevronLeft, ChevronRight, Eraser, Highlighter, MessageSquarePlus, MousePointer2, Redo2, SquareDashedMousePointer, Underline, Undo2, X } from 'lucide-react';
import { keys as keyLabel } from '../platformKeys';
import { colourOf, KIND_COLOURS, type KindFilter } from '@researchbase/domain/library/marks';
import type { HighlightCategory, OwnKind } from '@researchbase/domain/types';
import { allKinds, kindFrom, kindValue, nameOfKind, type Kind, type MarkTool } from './marking';

interface Props {
  tool: MarkTool;
  /** A tool chosen: with a selection it acts on it, without one it stays on for what is selected next. */
  onTool: (t: MarkTool) => void;
  kind: Kind;
  kinds: readonly OwnKind[];
  colours: Record<HighlightCategory, string> | undefined;
  onKind: (k: Kind) => void;
  onManage: () => void;
  filter: KindFilter;
  onFilter: (f: KindFilter) => void;
  /** How many marks the filter leaves, and the place of the present one among them (from 1; 0: none). */
  count: number;
  at: number;
  onStep: (dir: 1 | -1) => void;
  onHide: () => void;
  disabled: boolean;
  /** After one mark the tool is put down, back to Select (Run 4 W6). */
  oneMark: boolean;
  onOneMark: (on: boolean) => void;
  /** The next undo and redo of this paper, in words; null when there is none. */
  undo: string | null;
  redo: string | null;
  onUndo: (dir: -1 | 1) => void;
}

/** What a tool in hand does, said in the banner under the bar. */
const ON: Partial<Record<MarkTool, { name: string; does: (kind: string) => string }>> = {
  highlight: { name: 'Highlighter on', does: (k) => `Select words to highlight them${k}.` },
  underline: { name: 'Underline on', does: (k) => `Select words to underline them${k}.` },
  note: { name: 'Note on', does: () => 'Select words to write a note on them.' },
  erase: { name: 'Eraser on', does: () => 'Point at one of your marks to see which would go; click it, or drag across several, to erase them. Ctrl+Z brings them back.' },
};

const TOOLS: readonly { tool: MarkTool; word: string; icon: typeof Highlighter; title: string; name?: string }[] = [
  { tool: 'select', word: 'Select', icon: MousePointer2, title: 'Select text and click marks (Esc)' },
  { tool: 'highlight', word: 'Highlight', icon: Highlighter, title: 'With words selected: highlight them. Without: turn the highlighter on, or off when it is on (H)' },
  { tool: 'underline', word: 'Underline', icon: Underline, title: 'With words selected: underline them. Without: turn underlining on, or off when it is on (U)' },
  { tool: 'note', word: 'Note', icon: MessageSquarePlus, title: 'With words selected: write a note on them. Without: turn the note tool on, or off when it is on (N)' },
  { tool: 'region', word: 'Region', icon: SquareDashedMousePointer, title: 'Drag over a figure, table or equation (R)', name: 'Region tool: select part of a figure, table or equation' },
  { tool: 'erase', word: 'Eraser', icon: Eraser, title: 'Click one of your marks, or drag across several, to erase them (X). Marks of others stay.' },
];

/** The marking tools above the paper, always there and in words (U-13). */
export function MarkToolbar({ tool, onTool, kind, kinds, colours, onKind, onManage, filter, onFilter, count, at, onStep, onHide, disabled, oneMark, onOneMark, undo, redo, onUndo }: Props) {
  const swatch = colourOf(kind, kinds) ?? (colours ?? KIND_COLOURS)[kind.category];
  const on = ON[tool];
  // The plain highlight needs no name after it; any other kind does.
  const as = !kind.own && kind.category === 'highlight' ? '' : ` as ${nameOfKind(kind)}`;
  return (
    <>
    <div className="mark-toolbar" role="toolbar" aria-label="Marking tools" onMouseDown={(e) => { if ((e.target as Element).closest('button')) e.preventDefault(); }}>
      {TOOLS.map(({ tool: t, word, icon: Icon, title, name }) => (
        <button key={t} type="button" className={`sel-btn ${tool === t ? 'is-on' : ''}`} aria-pressed={tool === t} aria-label={name} title={title} disabled={disabled} onClick={() => onTool(t)}>
          <Icon size={15} aria-hidden /> {word}
        </button>
      ))}
      <span className="sel-sep" aria-hidden />
      <label className="row small">
        <span className="mark-swatch" aria-hidden style={{ background: swatch }} />
        <span className="mark-word">as</span>
        <select className="select select-sm" aria-label="Kind of new marks" value={kindValue(kind)} disabled={disabled} onChange={(e) => { if (e.target.value === 'manage') onManage(); else { const k = kindFrom(e.target.value, kinds); if (k) onKind(k); } }}>
          {allKinds(kinds).map((k) => <option key={kindValue(k)} value={kindValue(k)}>{nameOfKind(k)}</option>)}
          <option value="manage">Your own kinds and colours…</option>
        </select>
      </label>
      <span className="sel-sep" aria-hidden />
      {/* Disabled with the reason in their names (REQ-UX-03); the step itself is named when there is one. */}
      <button type="button" className="sel-btn" data-why="label" aria-label={undo ? `Undo: ${undo}` : 'Undo: nothing to undo in this paper'} title={keyLabel(undo ? `Undo: ${undo} (Ctrl+Z)` : 'Nothing to undo in this paper (Ctrl+Z)')} disabled={!undo} onClick={() => onUndo(-1)}><Undo2 size={15} aria-hidden /> Undo</button>
      <button type="button" className="sel-btn" data-why="label" aria-label={redo ? `Redo: ${redo}` : 'Redo: nothing to redo in this paper'} title={keyLabel(redo ? `Redo: ${redo} (Ctrl+Y)` : 'Nothing to redo in this paper (Ctrl+Y)')} disabled={!redo} onClick={() => onUndo(1)}><Redo2 size={15} aria-hidden /> Redo</button>
      <span className="spacer" />
      <span className="small muted mark-word">Marks</span>
      <select className="select select-sm" aria-label="Which marks to go through" value={filter} onChange={(e) => onFilter(e.target.value as KindFilter)}>
        <option value="all">All</option>
        {allKinds(kinds).map((k) => <option key={kindValue(k)} value={kindValue(k)}>{nameOfKind(k)}</option>)}
      </select>
      <button type="button" className="sel-btn" aria-label="Previous mark" title="Previous mark (,)" disabled={!count} onClick={() => onStep(-1)}><ChevronLeft size={15} aria-hidden /> Previous</button>
      <span className="small muted" aria-live="polite">{count ? (at ? `${at} of ${count}` : count) : 'none'}</span>
      <button type="button" className="sel-btn" aria-label="Next mark" title="Next mark (.)" disabled={!count} onClick={() => onStep(1)}>Next <ChevronRight size={15} aria-hidden /></button>
      <button type="button" className="icon-btn" aria-label="Hide the marking tools" title="Hide the marking tools. The pen above shows them again." onClick={onHide}><X size={14} /></button>
    </div>
    {/* Said again in words wherever the bar is narrow, and read out when it changes (REQ-RDR-11, REQ-UX-03). */}
    <div className="tool-banner" role="status" data-testid="tool-banner" hidden={!on}>
      {on && (
        <>
          <span>{tool !== 'note' && tool !== 'erase' && <span className="tool-swatch" aria-hidden style={{ background: swatch }} />}<strong>{on.name}</strong> — {on.does(as)} Esc, or {tool === 'note' ? 'Note' : tool === 'underline' ? 'Underline' : tool === 'erase' ? 'Eraser' : 'Highlight'} again, to stop.</span>
          {tool !== 'erase' && <label className="row small"><input type="checkbox" checked={oneMark} onChange={(e) => onOneMark(e.target.checked)} /> Back to Select after each mark</label>}
        </>
      )}
    </div>
    </>
  );
}
