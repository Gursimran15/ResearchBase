/**
 * The keyboard shortcuts of the application: what the sheet lists is what is handled (U-17). A handler gives one action
 * for each identifier, so a shortcut that is listed and does nothing does not compile.
 */
import { SYSTEM, type System } from '../system';
import { isTrashKey } from '../platformKeys';

export interface Shortcut<Id extends string> {
  id: Id;
  keys: string;
  what: string;
  match: (e: KeyboardEvent) => boolean;
  /** What the reader does by key is also found in `Ctrl+K`, by these names and words: it presses the key. */
  found?: readonly { label: string; words: string; press: Press }[];
}

/** A key the palette presses; `command` is the system's key of commands (Control, or Command on a Mac). */
export interface Press { key: string; command?: boolean }

/** The key event the palette sends for a press on this system (review R4-4b-02: Command, not Control, on a Mac). */
export const pressEvent = (system: System, p: Press): KeyboardEventInit =>
  ({ key: p.key, ...(p.command ? (system === 'mac' ? { metaKey: true } : { ctrlKey: true }) : {}) });

const plain = (e: KeyboardEvent) => !e.ctrlKey && !e.metaKey && !e.altKey;
/**
 * The key of commands: Control on Windows and Linux; on a Mac Command only, because there Control with A, E, K, O, P and
 * others moves the cursor in a text field, and must stay the field's (review R4-4-10). Control+Tab stays tab cycling.
 */
export const commandKey = (system: System) => (e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey'>) =>
  (system === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey) && !e.altKey;
const ctrl = commandKey(SYSTEM);
const key = (k: string) => (e: KeyboardEvent) => plain(e) && e.key.toLowerCase() === k;
const ctrlKey = (k: string) => (e: KeyboardEvent) => ctrl(e) && e.key.toLowerCase() === k;

export type GlobalShortcut = 'palette' | 'import' | 'area' | 'settings' | 'help' | 'close' | 'reopen' | 'cycle' | 'save' | 'print' | 'zoomIn' | 'zoomOut' | 'zoomReset' | 'sheet' | 'assistant';
export const GLOBAL_SHORTCUTS: readonly Shortcut<GlobalShortcut>[] = [
  { id: 'palette', keys: 'Ctrl+K', what: 'Command palette: every command and object', match: ctrlKey('k') },
  { id: 'import', keys: 'Ctrl+O', what: 'Import PDFs', match: ctrlKey('o') },
  { id: 'area', keys: 'Ctrl+1 … Ctrl+9', what: 'Main areas', match: (e) => ctrl(e) && /^[1-9]$/.test(e.key) },
  { id: 'settings', keys: 'Ctrl+,', what: 'Settings', match: ctrlKey(',') },
  { id: 'help', keys: 'F1', what: 'Help', match: (e) => plain(e) && e.key === 'F1' },
  { id: 'close', keys: 'Ctrl+W', what: 'Close tab', match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === 'w' },
  { id: 'reopen', keys: 'Ctrl+Shift+T', what: 'Open the tab closed last again', match: (e) => ctrl(e) && e.shiftKey && e.key.toLowerCase() === 't' },
  { id: 'cycle', keys: 'Ctrl+Tab / Ctrl+Shift+Tab', what: 'Next / previous tab', match: (e) => e.ctrlKey && e.key === 'Tab' },
  { id: 'save', keys: 'Ctrl+S', what: 'Save the page or note being written; elsewhere, everything is saved as you go', match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === 's' },
  { id: 'print', keys: 'Ctrl+P', what: 'Print the open paper or wiki page', match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === 'p' },
  { id: 'zoomIn', keys: 'Ctrl+Plus', what: 'Zoom in: the paper’s pages in the reader, the window elsewhere', match: (e) => ctrl(e) && (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') },
  { id: 'zoomOut', keys: 'Ctrl+Minus', what: 'Zoom out, in the same way', match: (e) => ctrl(e) && (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') },
  { id: 'zoomReset', keys: 'Ctrl+0', what: 'Back to the usual size', match: (e) => ctrl(e) && (e.key === '0' || e.code === 'Numpad0') },
  { id: 'assistant', keys: 'Ctrl+Shift+A', what: 'The assistant: ask the model set up in Settings, about the open paper or no paper', match: (e) => ctrl(e) && e.shiftKey && e.key.toLowerCase() === 'a' },
  { id: 'sheet', keys: '?', what: 'This sheet', match: (e) => plain(e) && e.key === '?' },
];

export type ReaderShortcut = 'selectPage' | 'next' | 'previous' | 'read' | 'highlight' | 'underline' | 'category' | 'note' | 'region' | 'nextMark' | 'previousMark' | 'editMark' | 'undoMark' | 'redoMark' | 'erase' | 'deleteMark' | 'panels' | 'find' | 'leave';
export const READER_SHORTCUTS: readonly Shortcut<ReaderShortcut>[] = [
  { id: 'selectPage', keys: 'Ctrl+A', what: 'Select the text of the page in view', match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === 'a' },
  { id: 'next', keys: 'J', what: 'Next section or page', match: key('j') },
  { id: 'previous', keys: 'K', what: 'Previous section or page', match: key('k') },
  { id: 'read', keys: 'M', what: 'Mark current section as read (Pass 2)', match: key('m'), found: [{ label: 'Mark this section as read', words: 'pass 2 done progress', press: { key: 'm' } }] },
  { id: 'highlight', keys: 'H', what: 'Highlight the selection as the kind shown above the paper; without one, turn the highlighter on or off', match: key('h'), found: [{ label: 'Highlight', words: 'marker annotate colour color pen', press: { key: 'h' } }] },
  { id: 'underline', keys: 'U', what: 'Underline, in the same way', match: key('u'), found: [{ label: 'Underline', words: 'annotate mark line', press: { key: 'u' } }] },
  { id: 'category', keys: '1 – 4', what: 'Highlight as question, claim, evidence or assumption', match: (e) => plain(e) && /^[1-4]$/.test(e.key) },
  { id: 'note', keys: 'N', what: 'Note on the selection, or on what is selected next', match: key('n'), found: [{ label: 'Write a note on a passage', words: 'annotate comment remark', press: { key: 'n' } }] },
  { id: 'region', keys: 'R', what: 'Region tool for figures, tables and equations', match: key('r'), found: [{ label: 'Mark a figure, table or equation', words: 'region rectangle area box picture crop', press: { key: 'r' } }] },
  { id: 'erase', keys: 'X', what: 'Eraser: click one of your marks, or drag across several, to erase them', match: key('x'), found: [{ label: 'Erase marks', words: 'eraser rubber remove delete highlight annotation', press: { key: 'x' } }] },
  { id: 'deleteMark', keys: 'Delete', what: 'Delete the present mark, when it is yours', match: (e) => isTrashKey(e) || (e.key === 'Delete' && e.metaKey && !e.ctrlKey && !e.altKey) },
  { id: 'nextMark', keys: '.', what: 'Next mark', match: key('.'), found: [{ label: 'Next mark', words: 'highlight annotation go through', press: { key: '.' } }] },
  { id: 'previousMark', keys: ',', what: 'Previous mark', match: key(','), found: [{ label: 'Previous mark', words: 'highlight annotation go through', press: { key: ',' } }] },
  { id: 'editMark', keys: 'E', what: 'Change the present mark: kind, colour, note', match: key('e') },
  { id: 'undoMark', keys: 'Ctrl+Z', what: 'Undo the last change of marks in this paper', match: (e) => ctrl(e) && !e.shiftKey && e.key.toLowerCase() === 'z' },
  { id: 'redoMark', keys: 'Ctrl+Y / Ctrl+Shift+Z', what: 'Redo it', match: (e) => ctrl(e) && ((!e.shiftKey && e.key.toLowerCase() === 'y') || (e.shiftKey && e.key.toLowerCase() === 'z')) },
  { id: 'panels', keys: 'Ctrl+\\', what: 'Hide or show both side panels', match: (e) => ctrl(e) && (e.key === '\\' || e.code === 'Backslash'), found: [{ label: 'Hide or show the side panels', words: 'more room full screen wide focus', press: { key: '\\', command: true } }] },
  { id: 'find', keys: 'Ctrl+F', what: 'Find in document', match: ctrlKey('f'), found: [{ label: 'Find words in this paper', words: 'search pdf text', press: { key: 'f', command: true } }] },
  { id: 'leave', keys: 'Esc', what: 'Close what is open; leave focus mode', match: (e) => plain(e) && e.key === 'Escape' },
];

/** Handled by the lists and tables themselves. */
export const LIST_KEYS: readonly { keys: string; what: string }[] = [
  { keys: '↑ / ↓', what: 'Move in lists and tables' },
  { keys: 'Space', what: 'Select row' },
  { keys: 'Shift+click / Ctrl+click', what: 'Select range / add to selection' },
  { keys: 'Ctrl+A', what: 'Select all papers shown' },
  { keys: 'Enter', what: 'Open' },
  { keys: 'Delete', what: 'Move the selected papers to Trash (Ctrl+Z brings them back)' },
  { keys: 'Ctrl+Z', what: 'Bring back the papers just moved to Trash' },
  { keys: 'Shift+F10 / Menu key / right-click', what: 'What can be done with the selected papers' },
  { keys: '/', what: 'Focus search' },
];

/**
 * The system's own keys, which ResearchBase leaves as they are (ADR 0056 §7). Redo and full screen are those of
 * Electron's edit and view menus (`electron/main.ts`): Ctrl+Y redoes only on Windows, and a Mac's full screen is ⌃⌘F.
 * Written as on Windows and Linux; the sheet shows them as the keyboard names them.
 */
export function windowKeys(system: System): readonly { keys: string; what: string }[] {
  return [
    { keys: 'Ctrl+C / Ctrl+X / Ctrl+V', what: 'Copy, cut, paste' },
    { keys: system === 'windows' ? 'Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z' : 'Ctrl+Z / Ctrl+Shift+Z', what: 'Undo and redo in the field you are writing in' },
    { keys: 'Ctrl+A', what: 'Select all in a field' },
    { keys: 'Tab / Shift+Tab', what: 'Next / previous control' },
    { keys: system === 'mac' ? '⌃⌘F' : 'F11', what: 'Full screen' },
    { keys: 'Ctrl+Shift+W', what: 'Close the window' },
  ];
}
/** The keys of the system ResearchBase runs on. */
export const WINDOW_KEYS = windowKeys(SYSTEM);
/** The name the sheet gives that system's keys. */
export const SYSTEM_NAME: Record<System, string> = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };

/** The shortcut a key press means, if any. */
export function shortcutOf<Id extends string>(list: readonly Shortcut<Id>[], e: KeyboardEvent): Id | null {
  return list.find((s) => s.match(e))?.id ?? null;
}

/** Whether the person is writing, where a key is a letter and no command. */
export const isTyping = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable="true"]');
