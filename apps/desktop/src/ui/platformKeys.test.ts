import { describe, expect, it } from 'vitest';
import { isTrashKey, keys } from './platformKeys';
import { GLOBAL_SHORTCUTS, READER_SHORTCUTS } from './shell/shortcuts';

describe('keys as a Mac names them', () => {
  it('leaves Windows and Linux text as written', () => {
    expect(keys('Ctrl+K', false)).toBe('Ctrl+K');
    expect(keys('Select its sentence (Ctrl+Shift+Enter)', false)).toBe('Select its sentence (Ctrl+Shift+Enter)');
  });

  it('writes Command, Shift and Option with their signs', () => {
    expect(keys('Ctrl+K', true)).toBe('⌘K');
    expect(keys('Ctrl+Shift+T', true)).toBe('⇧⌘T');
    expect(keys('Select its sentence (Ctrl+Shift+Enter)', true)).toBe('Select its sentence (⇧⌘Enter)');
    expect(keys('Ctrl+1 … Ctrl+9', true)).toBe('⌘1 … ⌘9');
    expect(keys('Click, Ctrl+click or Space to select', true)).toBe('Click, ⌘click or Space to select');
  });

  it('keeps Control for switching tabs, which is Control on a Mac too', () => {
    expect(keys('Ctrl+Tab / Ctrl+Shift+Tab', true)).toBe('⌃Tab / ⌃⇧Tab');
    const cycle = GLOBAL_SHORTCUTS.find((s) => s.id === 'cycle')!;
    expect(cycle.match(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }))).toBe(true);
    expect(cycle.match(new KeyboardEvent('keydown', { key: 'Tab', metaKey: true }))).toBe(false);
  });

  it('names the Trash key a Mac has', () => {
    expect(keys('Delete', true)).toBe('⌘Delete');
    expect(keys('Delete', false)).toBe('Delete');
  });

  it('leaves text without a key unchanged', () => {
    expect(keys('Saved locally · this computer', true)).toBe('Saved locally · this computer');
    expect(keys('Shifted control', true)).toBe('Shifted control');
  });

  it('every shortcut shown with ⌘ is handled with Command', () => {
    const rows = [...GLOBAL_SHORTCUTS, ...READER_SHORTCUTS].filter((s) => keys(s.keys, true).startsWith('⌘') && !s.keys.includes('…'));
    expect(rows.length).toBeGreaterThan(10);
    for (const s of rows) {
      const shown = s.keys.split(' / ')[0]!;
      const name = shown.replace(/^Ctrl\+(Shift\+)?/, '');
      const key = ({ Plus: '+', Minus: '-' } as Record<string, string>)[name] ?? (name.length === 1 ? name.toLowerCase() : name);
      const e = new KeyboardEvent('keydown', { key, metaKey: true, shiftKey: shown.includes('Shift+') });
      expect(s.match(e), `${s.id} (${shown}) with Command`).toBe(true);
    }
  });
});

describe('the Trash key', () => {
  const press = (key: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  it('is Delete everywhere, alone', () => {
    expect(isTrashKey(press('Delete'), false)).toBe(true);
    expect(isTrashKey(press('Delete'), true)).toBe(true);
    expect(isTrashKey(press('Delete', { ctrlKey: true }), false)).toBe(false);
    expect(isTrashKey(press('Delete', { altKey: true }), false)).toBe(false);
  });
  it('is also Command with the delete key on a Mac, and nothing else', () => {
    expect(isTrashKey(press('Backspace', { metaKey: true }), true)).toBe(true);
    expect(isTrashKey(press('Backspace'), true)).toBe(false);
    expect(isTrashKey(press('Backspace', { metaKey: true }), false)).toBe(false);
    expect(isTrashKey(press('Backspace', { ctrlKey: true }), true)).toBe(false);
  });
});
