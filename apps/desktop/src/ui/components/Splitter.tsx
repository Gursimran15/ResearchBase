import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

/**
 * Resizable, collapsible side panel (REQ-RDR-04). The handle is a focusable
 * separator: arrow keys resize, Enter collapses or restores. Sizes persist per
 * id so layouts return after a restart.
 *
 * Only what the person chooses is stored (review M12-06): until they resize or
 * collapse a panel, it follows its default, which may change with the window.
 * A stored size is kept within the current bounds.
 */
export function usePanelSize(id: string, initial: number, min = 160, max = 640, initialCollapsed = false) {
  const key = `researchbase.panel.${id}`;
  const [chosen, setChosen] = useState<number | null>(() => {
    const raw = localStorage.getItem(key);
    const v = Number(raw);
    return raw !== null && raw !== '' && Number.isFinite(v) ? v : null;
  });
  const [chosenCollapsed, setChosenCollapsed] = useState<boolean | null>(() => {
    const v = localStorage.getItem(`${key}.collapsed`);
    return v === null ? null : v === '1';
  });
  const clamp = useCallback((v: number) => Math.max(min, Math.min(max, v)), [min, max]);
  const setSize = useCallback(
    (v: number) => {
      const c = clamp(v);
      localStorage.setItem(key, String(c));
      setChosen(c);
    },
    [clamp, key],
  );
  const setCollapsed = useCallback(
    (c: boolean) => {
      localStorage.setItem(`${key}.collapsed`, c ? '1' : '0');
      setChosenCollapsed(c);
    },
    [key],
  );
  return { size: clamp(chosen ?? initial), setSize, collapsed: chosenCollapsed ?? initialCollapsed, setCollapsed, min, max };
}

interface PanelProps {
  id: string;
  side: 'left' | 'right';
  initial: number;
  min?: number;
  max?: number;
  label: string;
  children: ReactNode;
  /** Hidden by the view (focus mode): the handle is inert, so nothing is changed unseen (review M12-07). */
  forceCollapsed?: boolean;
  /** Collapsed until the person opens it; afterwards their choice is kept. */
  initialCollapsed?: boolean;
  /** Each change of this number opens the panel: an action showing something in it (review M12-07). */
  openRequest?: number;
  className?: string;
}

export function SidePanel({ id, side, initial, min, max, label, children, forceCollapsed, initialCollapsed, openRequest, className }: PanelProps) {
  const p = usePanelSize(id, initial, min, max, initialCollapsed);
  const dragging = useRef<{ x: number; size: number } | null>(null);
  const collapsed = forceCollapsed || p.collapsed;
  const seenRequest = useRef(openRequest);
  const { collapsed: userCollapsed, setCollapsed } = p;
  useEffect(() => {
    if (openRequest === seenRequest.current) return;
    seenRequest.current = openRequest;
    if (userCollapsed) setCollapsed(false);
  }, [openRequest, userCollapsed, setCollapsed]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (forceCollapsed) return;
    dragging.current = { x: e.clientX, size: p.size };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging.current) return;
    const dx = e.clientX - dragging.current.x;
    p.setSize(dragging.current.size + (side === 'left' ? dx : -dx));
  };
  const onPointerUp = () => {
    dragging.current = null;
  };
  const onKey = (e: KeyboardEvent) => {
    if (forceCollapsed) return;
    const step = e.shiftKey ? 48 : 16;
    if (e.key === 'ArrowLeft') p.setSize(p.size + (side === 'left' ? -step : step));
    else if (e.key === 'ArrowRight') p.setSize(p.size + (side === 'left' ? step : -step));
    else if (e.key === 'Enter' || e.key === ' ') p.setCollapsed(!p.collapsed);
    else return;
    e.preventDefault();
  };

  const style: CSSProperties = { width: collapsed ? 0 : p.size };
  const handle = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={collapsed ? `Resize ${label}. Enter opens it.` : `Resize ${label}. Arrow keys resize, Enter collapses.`}
      aria-valuenow={collapsed ? 0 : p.size}
      aria-valuemin={0}
      aria-valuemax={p.max}
      aria-disabled={forceCollapsed || undefined}
      tabIndex={forceCollapsed ? -1 : 0}
      className={`splitter ${collapsed ? 'is-collapsed' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={() => !forceCollapsed && p.setCollapsed(!p.collapsed)}
      onKeyDown={onKey}
      title="Drag to resize · double-click to collapse"
    />
  );
  return (
    <>
      {side === 'right' && handle}
      <aside className={`side-panel side-${side} ${collapsed ? 'is-collapsed' : ''} ${className ?? ''}`} style={style} aria-label={label} hidden={collapsed}>
        {!collapsed && children}
      </aside>
      {side === 'left' && handle}
    </>
  );
}
