/**
 * Finding a control as a person with a screen reader finds it, and as Playwright's `getByRole(role, { name, exact })`
 * does (ADR 0053 §2): by its role and accessible name. Enough of the rules for the markup of this window; the
 * Electron test `tours.spec.ts` checks that Playwright finds the same control at every step of every tour.
 */

export type Role =
  | 'button' | 'link' | 'tab' | 'menuitem' | 'textbox' | 'searchbox' | 'spinbutton' | 'combobox' | 'checkbox' | 'radio' | 'radiogroup' | 'group' | 'switch'
  | 'heading' | 'dialog' | 'region' | 'navigation' | 'row' | 'grid' | 'table' | 'list' | 'listitem' | 'toolbar' | 'tabpanel' | 'form' | 'complementary';

/** A control by role and exact name; `within` narrows to a container; `index` takes the n-th of several (from 0). */
export interface Target {
  role: Role;
  name?: string;
  within?: Target;
  index?: number;
}

const TEXT_INPUTS = new Set(['', 'text', 'email', 'url', 'tel', 'password']);

/** The role an element has, given or implied by its tag. */
export function roleOf(el: Element): string | null {
  const given = el.getAttribute('role');
  if (given) return given.split(/\s+/)[0]!;
  const tag = el.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a') return el.hasAttribute('href') ? 'link' : null;
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return (el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1 ? 'listbox' : 'combobox';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'nav') return 'navigation';
  if (tag === 'aside') return 'complementary';
  if (tag === 'ul' || tag === 'ol') return 'list';
  if (tag === 'li') return 'listitem';
  if (tag === 'table') return 'table';
  if (tag === 'tr') return 'row';
  if (tag === 'dialog') return 'dialog';
  if (tag === 'form') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'form' : null;
  if (tag === 'section') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : null;
  if (tag === 'input') {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (type === 'search') return 'searchbox';
    if (type === 'number') return 'spinbutton';
    if (type === 'checkbox') return el.getAttribute('role') ?? 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
    if (TEXT_INPUTS.has(type)) return 'textbox';
  }
  return null;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

function hidden(el: Element): boolean {
  for (let e: Element | null = el; e; e = e.parentElement) {
    if (e.getAttribute('aria-hidden') === 'true' || e.hasAttribute('hidden') || e.hasAttribute('inert')) return true;
    const style = (e as HTMLElement).style;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return true;
  }
  return false;
}

/** The text of an element as a name: its visible text and the names of images and controls in it. */
function textOf(el: Element): string {
  let out = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) out += n.textContent ?? '';
    else if (n.nodeType === 1) {
      const c = n as Element;
      if (hidden(c)) continue;
      const label = c.getAttribute('aria-label');
      out += ' ' + (label ?? (c.tagName.toLowerCase() === 'img' ? c.getAttribute('alt') ?? '' : textOf(c))) + ' ';
    }
  }
  return out;
}

/** An element's accessible name, by the rules this window's markup uses. */
export function nameOf(el: Element): string {
  const doc = el.ownerDocument;
  const by = el.getAttribute('aria-labelledby');
  if (by) return squash(by.split(/\s+/).map((id) => { const e = doc.getElementById(id); return e ? textOf(e) : ''; }).join(' '));
  const label = el.getAttribute('aria-label');
  if (label) return squash(label);
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const id = el.getAttribute('id');
    const forIt = id ? doc.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    const wrapping = el.closest('label');
    if (forIt) return squash(textOf(forIt));
    if (wrapping) return squash(textOf(wrapping));
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if ((type === 'button' || type === 'submit') && (el as HTMLInputElement).value) return squash((el as HTMLInputElement).value);
    return squash(el.getAttribute('title') ?? el.getAttribute('placeholder') ?? '');
  }
  if (tag === 'img') return squash(el.getAttribute('alt') ?? '');
  const text = squash(textOf(el));
  return text || squash(el.getAttribute('title') ?? '');
}

/** Every element of the role and name in `root`, in document order. */
export function findAll(root: ParentNode, t: Omit<Target, 'within' | 'index'>): Element[] {
  return Array.from(root.querySelectorAll('*')).filter((el) => roleOf(el) === t.role && !hidden(el) && (t.name === undefined || nameOf(el) === t.name));
}

/** The control a target names, or null where it is not on screen. */
export function find(t: Target, root: ParentNode = document): Element | null {
  const inside = t.within ? find(t.within, root) : root;
  if (!inside) return null;
  return findAll(inside, t)[t.index ?? 0] ?? null;
}

/** The target in words, for a message: "the button “Import”". */
export function describe(t: Target): string {
  const self = `the ${t.role}${t.name !== undefined ? ` “${t.name}”` : ''}${t.index ? ` (number ${t.index + 1})` : ''}`;
  return t.within ? `${self} in ${describe(t.within)}` : self;
}
