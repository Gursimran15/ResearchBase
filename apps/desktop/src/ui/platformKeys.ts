/**
 * Keys as the person's own keyboard names them (ADR 0056). The application's texts write Windows and Linux keys
 * ("Ctrl+K"); on a Mac the same shortcut is pressed with Command, so it is shown as "⌘K". The handlers already take
 * Command where they take Ctrl (shortcuts.ts), except switching tabs, which is Control+Tab on every system.
 */
export const IS_MAC: boolean = typeof navigator !== 'undefined' && /^Mac/i.test(navigator.platform || '');

/** Every key named in `text` as this system names it. Text without a key comes back unchanged. */
export function keys(text: string, mac: boolean = IS_MAC): string {
  if (!mac) return text;
  return text
    // Control+Tab is the same key on a Mac: shown with Control's own sign.
    .replace(/\bCtrl\+(Shift\+)?Tab\b/g, (_m, shift: string | undefined) => `⌃${shift ? '⇧' : ''}Tab`)
    .replace(/\bCtrl\+Shift\+/g, '⇧⌘')
    .replace(/\bCtrl\+Alt\+/g, '⌥⌘')
    .replace(/\bCtrl\+/g, '⌘')
    .replace(/\bAlt\+/g, '⌥')
    .replace(/\bShift\+/g, '⇧')
    // A Mac's delete key is Backspace; papers go to Trash with Command+Delete, as in the Finder.
    .replace(/^Delete$/, '⌘Delete')
    .replace(/\bEsc\b/g, 'esc');
}

/** Whether a key press asks to move the selection to Trash: Delete, or on a Mac Command with its delete key. */
export function isTrashKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>, mac: boolean = IS_MAC): boolean {
  if (e.altKey) return false;
  if (e.key === 'Delete') return !e.ctrlKey && !e.metaKey;
  return mac && e.key === 'Backspace' && e.metaKey && !e.ctrlKey;
}
