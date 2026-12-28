import { useCallback, useEffect, useRef, useState, type FocusEvent } from 'react';

/**
 * A visible name for the collapsed sidebar's icon buttons when they receive keyboard focus (B-48, review M12-13).
 * Their `aria-label` names them for assistive technology and their `title` shows on hover, but a sighted keyboard
 * user would see only the icon. The sidebar clips what overflows it, so the tip is drawn fixed, beside the button.
 *
 * Shown only when focus came from the keyboard (a pointer press hides it, as `:focus-visible` would), kept while the
 * button has focus, and dismissed with Escape (WCAG 1.4.13). It repeats the button's name, so it is hidden from
 * assistive technology.
 */
export interface Tip {
  text: string;
  top: number;
  left: number;
}

/** What the tip says for a button: its title when that starts with its name (the shortcut added), else its name. */
export function tipText(el: HTMLElement): string {
  const name = el.getAttribute('aria-label') ?? '';
  const title = el.getAttribute('title') ?? '';
  return name && !title.startsWith(name) ? name : title || name;
}

export function useRailTip(enabled: boolean) {
  const [tip, setTip] = useState<Tip | null>(null);
  const keyboard = useRef(false);
  /** The button the tip is for, while it has focus: followed when it moves or its name changes (review M17-07). */
  const focused = useRef<HTMLElement | null>(null);
  const place = useCallback((el: HTMLElement): Tip | null => {
    const text = tipText(el);
    if (!text) return null;
    const r = el.getBoundingClientRect();
    return { text, top: r.top + r.height / 2, left: r.right + 8 };
  }, []);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow') || (e.ctrlKey && /^[0-9]$/.test(e.key))) keyboard.current = true;
      if (e.key === 'Escape') setTip(null);
    };
    const pointer = () => {
      keyboard.current = false;
      setTip(null);
    };
    // Scrolling the sidebar (or anything) moves the button: the tip follows it, or goes if the button left the view.
    const scroll = () =>
      setTip((t) => {
        const el = focused.current;
        if (!t || !el) return t;
        const r = el.getBoundingClientRect();
        return r.bottom < 0 || r.top > window.innerHeight ? null : place(el);
      });
    window.addEventListener('keydown', down, true);
    window.addEventListener('pointerdown', pointer, true);
    window.addEventListener('resize', pointer);
    window.addEventListener('scroll', scroll, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('pointerdown', pointer, true);
      window.removeEventListener('resize', pointer);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [place]);
  useEffect(() => {
    if (!enabled) return setTip(null);
    // Collapsed from the keyboard while a sidebar button has focus: it gets its tip at once.
    const el = focused.current;
    if (el && keyboard.current && document.activeElement === el) setTip(place(el));
  }, [enabled, place]);
  // A name that changes while the button has focus (a count, for example) changes the tip with it.
  useEffect(() => {
    const el = focused.current;
    if (!tip || !el || typeof MutationObserver === 'undefined') return;
    const watch = new MutationObserver(() => setTip((t) => (t ? place(el) : t)));
    watch.observe(el, { attributes: true, attributeFilter: ['aria-label', 'title'] });
    return () => watch.disconnect();
  }, [tip, place]);
  const onFocus = useCallback(
    (e: FocusEvent<HTMLElement>) => {
      const el = e.target as HTMLElement;
      focused.current = el.tagName === 'BUTTON' ? el : null;
      if (!enabled || !keyboard.current || el.tagName !== 'BUTTON') return setTip(null);
      setTip(place(el));
    },
    [enabled, place],
  );
  const onBlur = useCallback(() => {
    focused.current = null;
    setTip(null);
  }, []);
  return { tip, onFocus, onBlur };
}

export function RailTip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div className="rail-tip" aria-hidden="true" data-testid="rail-tip" style={{ top: tip.top, left: tip.left }}>
      {tip.text}
    </div>
  );
}
