/// <reference types="node" />
/**
 * What keeps this computer's name, folders and keys out of a tutorial video (ADR 0055 §5, TC-UX-11; review R4-4-01).
 *
 * Two parts, in this order:
 * 1. **Redaction, before paint.** `installRedaction` runs in the recorded window. Anything that holds a private marker
 *    (user name, home folder, computer name) or a key-like text, as an element's own text, a field's value, a value set
 *    by the program, or an added field, is blurred and marked `data-rb-redacted` before the browser paints it:
 *    - text through a MutationObserver, whose callbacks run before the next paint;
 *    - fields through their `value` setters, `input` events, and a check of every field at each animation frame, which
 *      also runs before paint.
 * 2. **The check, as a backstop.** `shownInClear` reads what the window shows that is not blurred. Any private marker
 *    or key-like text there, or a redacted element whose blur is not in effect, fails the recording with its place.
 *    The recorder runs it before every line said and after every action.
 *
 * Both functions are plain functions that use only the page's globals, so the recorder hands them to
 * `page.evaluate` as they are, and the desktop suite tests them in jsdom.
 */
import os from 'node:os';

/**
 * Key-like text. Known prefixes (OpenAI, Anthropic, GitHub, AWS, a JWT), each at the start of a word, and any run of 32
 * or more of the characters of base64url with a letter and a digit in it: ResearchBase's operator's token, creator's and
 * recovery codes and backup keys (43), a Cloudflare token, an OpenAlex or Semantic Scholar key, a hash. A UUID, which the
 * application shows as an identifier, is not taken for one. Not found: a key under 32 characters without a known prefix,
 * one with `+`, `/` or `=`, or one split over several elements; a script declares such a value (`actor.secret`).
 */
export const KEYLIKE_SOURCE = String.raw`(?:(?<![A-Za-z0-9])sk-(?:ant-)?[A-Za-z0-9_-]{16,}|(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{20,}|(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}|(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}|(?<![A-Za-z0-9_-])(?![0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![A-Za-z0-9_-]))(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,})`;
export const KEYLIKE = new RegExp(KEYLIKE_SOURCE);

/**
 * This computer's own names: its home folder (both ways of writing it), user name and host name, where long enough;
 * and on Windows the home folder's short 8.3 form (`C:\Users\NAME~1`), which the temporary folder may use for a long
 * account name (review R4-4b).
 */
export function privateMarkers(): string[] {
  const home = os.homedir();
  const user = os.userInfo().username;
  const out = [home, home.replace(/\\/g, '/')];
  if (user.length >= 3) out.push(user);
  if (os.hostname().length >= 3) out.push(os.hostname());
  const short = /^([A-Za-z]:\\Users\\[^\\]+)/i.exec(os.tmpdir())?.[1];
  if (short && short.toLowerCase() !== home.toLowerCase()) out.push(short, short.replace(/\\/g, '/'));
  return out;
}

export interface Redaction {
  /** How many elements were blurred, by why: a private marker, or a key-like text. */
  counts: { marker: number; key: number };
}

export interface RedactionInput {
  markers: string[];
  keySource: string;
  /** Exact values to treat as secrets as well (a key the script typed, a token it read). */
  extra?: string[];
  /** Selectors a script blurs by hand (`actor.blur`): a CSS rule, so an element drawn again later is blurred too. */
  blurred?: string[];
}

/**
 * Installs the redaction in this window, once; a later call adds values and selectors. Runs in the page, also before
 * its document exists (as an init script, so that a reloaded window is covered before its own scripts run; review
 * R4-4b-01): it may use nothing but the page's globals and its argument.
 */
export function installRedaction({ markers, keySource, extra = [], blurred = [] }: RedactionInput): Redaction {
  type State = Redaction & { add(values: string[], selectors: string[]): void };
  const w = window as Window & { __rbRedaction?: State };
  if (w.__rbRedaction) {
    w.__rbRedaction.add(extra, blurred);
    return { counts: { ...w.__rbRedaction.counts } };
  }
  const low = markers.map((m) => m.toLowerCase()).filter((m) => m.length >= 3);
  const secrets = extra.filter((x) => x.length >= 8);
  const hand: string[] = [...blurred];
  const key = new RegExp(keySource);
  const why = (t: string | null | undefined): 'marker' | 'key' | null => {
    if (!t) return null;
    const x = t.toLowerCase();
    if (low.some((m) => x.includes(m))) return 'marker';
    if (key.test(t) || secrets.some((s) => t.includes(s))) return 'key';
    return null;
  };
  const layer = (el: Element) => el.closest('#rb-tutorial-layer') !== null;
  const counts = { marker: 0, key: 0 };
  const mark = (el: Element | null, reason: 'marker' | 'key') => {
    if (!el || layer(el)) return;
    // The closed list shows its chosen option, which cannot be blurred itself: the list is.
    const target = el.closest('select') ?? el;
    if (!target.hasAttribute('data-rb-redacted')) counts[reason]++;
    (target as HTMLElement).style.setProperty('filter', 'blur(7px)', 'important');
    target.setAttribute('data-rb-redacted', reason);
  };
  const field = (el: Element) => {
    const r = why((el as HTMLInputElement).value) ?? why(el.getAttribute('placeholder'));
    if (r) mark(el, r);
  };
  const scan = (root: Node) => {
    if (root.nodeType === 3) { const r = why(root.textContent); if (r) mark(root.parentElement, r); return; }
    if (root.nodeType !== 1) return;
    const el = root as Element;
    if (el.matches('input, textarea')) field(el);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { const r = why(n.textContent); if (r) mark(n.parentElement, r); }
    for (const f of el.querySelectorAll('input, textarea')) field(f);
    for (const t of el.querySelectorAll('[title]')) if (why(t.getAttribute('title'))) t.removeAttribute('title');
    if (why(el.getAttribute('title'))) el.removeAttribute('title');
  };
  // The hand-blurred selectors, as a style sheet of their own, put in as soon as the document has an element.
  const rule = () => {
    const root = document.documentElement;
    if (!root) return;
    let style = document.getElementById('rb-hand-blur');
    if (!style) { style = document.createElement('style'); style.id = 'rb-hand-blur'; root.appendChild(style); }
    const css = hand.map((s) => `${s} { filter: blur(7px) !important; }`).join('\n');
    if (style.textContent !== css) style.textContent = css;
  };
  const sweep = () => { rule(); if (document.documentElement) scan(document.documentElement); };
  const state: State = {
    counts,
    add(values: string[], selectors: string[]) {
      for (const v of values) if (v.length >= 8 && !secrets.includes(v)) secrets.push(v);
      for (const s of selectors) if (!hand.includes(s)) hand.push(s);
      sweep();
    },
  };
  w.__rbRedaction = state;
  sweep();
  // Text and added elements: the observer's callbacks run as microtasks, before the next paint. It watches the
  // document itself, so it works before the document has a body.
  new MutationObserver((list) => {
    if (!document.getElementById('rb-hand-blur') && hand.length) rule();
    for (const r of list) {
      if (r.type === 'characterData') scan(r.target);
      else if (r.type === 'attributes') scan(r.target);
      else for (const n of r.addedNodes) scan(n);
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value', 'title', 'placeholder'] });
  // A value the program sets does not change the document: the setters themselves are watched.
  for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype, HTMLSelectElement.prototype]) {
    const own = Object.getOwnPropertyDescriptor(proto, 'value');
    if (!own?.set || !own.get) continue;
    Object.defineProperty(proto, 'value', {
      configurable: true,
      enumerable: own.enumerable ?? false,
      get(this: HTMLInputElement) { return own.get!.call(this); },
      set(this: HTMLInputElement, v: string) { own.set!.call(this, v); if (this instanceof HTMLSelectElement) scan(this); else field(this); },
    });
  }
  addEventListener('input', (e) => { if (e.target instanceof Element) field(e.target); }, true);
  addEventListener('change', (e) => { if (e.target instanceof HTMLSelectElement) scan(e.target); }, true);
  // And every field at each frame, before it is painted: a setter captured before this ran (as React keeps one for
  // each field it tracks) still cannot show a value for longer than the frame it was set in.
  const frame = () => { for (const f of document.querySelectorAll('input, textarea')) field(f); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  return { counts: { ...counts } };
}

export interface CheckInput {
  blurred: string[];
  markers: string[];
  keySource: string;
  extra?: string[];
  /** Fail when the redaction is not installed in this window (the recorder; review R4-4b-01). */
  requireRedaction?: boolean;
}

/** What the window shows in clear that it must not: null, or the reason. Runs in the page. */
export function shownInClear({ blurred, markers, keySource, extra = [], requireRedaction = false }: CheckInput): string | null {
  if (requireRedaction && !(window as Window & { __rbRedaction?: unknown }).__rbRedaction) return 'the redaction is not installed in this window';
  const isBlurred = (el: Element) => /blur\(/.test(getComputedStyle(el).filter || (el as HTMLElement).style.filter);
  const hidden = new Set<Element>();
  for (const sel of [...blurred, '[data-rb-redacted]']) for (const el of document.querySelectorAll(sel)) hidden.add(el);
  // A blur that is not in effect hides nothing: what is counted as hidden must still be drawn blurred.
  for (const el of hidden) if (!isBlurred(el)) return el.hasAttribute('data-rb-redacted') ? 'an element marked as redacted is not blurred' : 'an element blurred by hand is not blurred';
  const inHidden = (n: Node | null) => { for (let e = n instanceof Element ? n : n?.parentElement ?? null; e; e = e.parentElement) if (hidden.has(e)) return true; return false; };
  const visible = (el: Element | null) => (el && typeof (el as Element & { checkVisibility?: () => boolean }).checkVisibility === 'function' ? (el as Element & { checkVisibility: () => boolean }).checkVisibility() : true);
  const parts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!inHidden(n) && visible(n.parentElement)) parts.push(n.textContent ?? '');
  for (const el of document.querySelectorAll('input, textarea')) if (!inHidden(el)) parts.push((el as HTMLInputElement).value, el.getAttribute('placeholder') ?? '');
  // A closed list shows its chosen option, which the walk above may not count as visible.
  for (const el of document.querySelectorAll('select')) if (!inHidden(el)) parts.push((el as HTMLSelectElement).selectedOptions[0]?.textContent ?? '');
  parts.push(document.title);
  const shown = parts.join('\n');
  const lower = shown.toLowerCase();
  if (markers.some((m) => m.length >= 3 && lower.includes(m.toLowerCase()))) return "the window shows this computer's user name, home folder or name";
  if (new RegExp(keySource).test(shown) || extra.some((s) => s.length >= 8 && shown.includes(s))) return 'the window shows something that looks like a key';
  return null;
}
