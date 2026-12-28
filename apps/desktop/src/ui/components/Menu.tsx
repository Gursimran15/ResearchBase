import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  /** Shown as a tooltip and to screen readers when disabled: why it is unavailable. */
  reason?: string;
  shortcut?: string;
  danger?: boolean;
  separator?: boolean;
  heading?: boolean;
}

/** Positioned popup menu with arrow-key navigation. */
export function PopupMenu({ x, y, items, onClose, label }: { x: number; y: number; items: MenuItem[]; onClose: () => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Within the window on every side: a menu opened by the menu key for a selection scrolled partly out of view is placed
    // at that selection, which may lie above or left of the window.
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) });
  }, [x, y]);
  useEffect(() => {
    const el = ref.current;
    el?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
    const onDown = (e: MouseEvent) => {
      if (el && !el.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);
  const onKey = (e: React.KeyboardEvent) => {
    const nodes = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = nodes.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') nodes[(i + 1) % nodes.length]?.focus();
    else if (e.key === 'ArrowUp') nodes[(i - 1 + nodes.length) % nodes.length]?.focus();
    else return;
    e.preventDefault();
  };
  return (
    <div ref={ref} className="popup-menu" role="menu" aria-label={label} style={{ left: pos.left, top: pos.top }} onKeyDown={onKey}>
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" role="separator" />
        ) : it.heading ? (
          <div key={i} className="menu-heading">{it.label}</div>
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            className={`menu-item ${it.danger ? 'is-danger' : ''}`}
            aria-disabled={it.disabled || undefined}
            title={it.disabled ? it.reason : undefined}
            onClick={() => {
              if (it.disabled) return;
              it.onSelect?.();
              onClose();
            }}
          >
            <span className="menu-icon" aria-hidden>{it.icon}</span>
            <span className="menu-label">
              {it.label}
              {it.disabled && it.reason && <span className="menu-reason">{it.reason}</span>}
            </span>
            {it.shortcut && <kbd>{it.shortcut}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}

/** A button that opens a PopupMenu beneath itself. */
export function MenuButton({ label, items, children, className }: { label: string; items: MenuItem[]; children: ReactNode; className?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        className={className ?? 'btn btn-sm'}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={label}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 4 });
        }}
      >
        {children}
      </button>
      {at && <PopupMenu x={at.x} y={at.y} items={items} onClose={() => setAt(null)} label={label} />}
    </>
  );
}
