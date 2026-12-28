import { useLayoutEffect, useRef, useState } from 'react';

type Draw = typeof import('./katex').drawTex;
let draw: Draw | null = null;

const waiting = new Map<Element, () => void>();
const watch = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((seen) => {
  for (const x of seen) if (x.isIntersecting) waiting.get(x.target)?.();
}, { rootMargin: '600px' });

/** What a reader can do something with, in place of KaTeX's words for programmers. */
const reason = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return /Too many expansions/.test(m) ? 'This formula is too involved to be drawn.' : m.replace(/^KaTeX parse error: /, '').slice(0, 200);
};

/** A formula in TeX (REQ-WIKI-02). Its source is shown until it comes into view, and stays with the reason when it cannot be drawn. */
export function Tex({ tex, display = false }: { tex: string; display?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [loaded, setLoaded] = useState(draw !== null);
  const [near, setNear] = useState(watch === null);
  const ready = loaded && near;
  const [wrong, setWrong] = useState<{ tex: string; why: string } | null>(null);
  const failed = wrong?.tex === tex ? wrong.why : null;
  useLayoutEffect(() => {
    const el = ref.current;
    if (near || !watch || !el) return undefined;
    waiting.set(el, () => setNear(true));
    watch.observe(el);
    return () => { waiting.delete(el); watch.unobserve(el); };
  }, [near]);
  useLayoutEffect(() => {
    if (draw) return undefined;
    let left = false;
    import('./katex').then((m) => { draw = m.drawTex; if (!left) setLoaded(true); }, () => { if (!left) setWrong({ tex, why: 'Formulas could not be loaded.' }); });
    return () => { left = true; };
  }, [tex]);
  useLayoutEffect(() => {
    if (!ready || !draw || !ref.current) return;
    try {
      draw(tex, ref.current, display);
    } catch (e) {
      // KaTeX says where: “KaTeX parse error: Expected '}' at position 4: …”.
      setWrong({ tex, why: reason(e) });
    }
  }, [ready, tex, display]);
  const source = display ? 'md-math-block' : 'md-math';
  if (failed !== null) return <span className={`${source} is-wrong`} title={failed}>{tex}<span className={display ? 'small muted md-math-why' : 'sr-only'}> {failed}</span></span>;
  // Its own element for what is drawn: React never touches what is inside.
  return ready ? <span key="drawn" ref={ref} className={display ? 'md-tex-block' : 'md-tex'} /> : <span key="source" ref={ref} className={source}>{tex}</span>;
}
