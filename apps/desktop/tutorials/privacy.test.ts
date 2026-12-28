// @vitest-environment jsdom
import { installRedaction, KEYLIKE, KEYLIKE_SOURCE, shownInClear } from './privacy.ts';

// The recorded window's own names, made up for the test.
const HOME = 'C:\\Users\\tutorial-person';
const markers = [HOME, HOME.replace(/\\/g, '/'), 'tutorial-person', 'TUTORIAL-PC'];
const TOKEN = 'Q2xvdWRmbGFyZV90b2tlbl9mb3JfdGVzdHNfb25seQ1';
const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
const tick = () => new Promise((r) => setTimeout(r, 0));
const check = (blurred: string[] = [], extra: string[] = []) => shownInClear({ blurred, markers, keySource: KEYLIKE_SOURCE, extra });
const redacted = (el: Element) => el.getAttribute('data-rb-redacted');

// A setter kept from before the redaction was installed, as React keeps one for each field it tracks.
const ownSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;

describe('what keeps this computer’s names and keys out of a tutorial video (review R4-4-01)', () => {
  beforeAll(() => {
    document.body.innerHTML = '<main><p id="intro">ResearchBase</p></main>';
    installRedaction({ markers, keySource: KEYLIKE_SOURCE });
  });
  afterEach(() => { document.body.querySelector('main')!.innerHTML = '<p id="intro">ResearchBase</p>'; });

  it('a path in a text is blurred as soon as it is added, before any paint, and the check passes', async () => {
    const p = document.createElement('p');
    p.textContent = `Your library is in ${HOME}\\AppData\\Local\\ResearchBase`;
    document.querySelector('main')!.append(p);
    await tick();
    expect(redacted(p)).toBe('marker');
    expect(p.style.filter).toMatch(/blur\(7px\)/);
    expect(check()).toBeNull();
    // A text changed in place, and the user name alone.
    const q = document.createElement('span');
    q.textContent = 'Signed in';
    document.querySelector('main')!.append(q);
    await tick();
    q.firstChild!.textContent = 'tutorial-person on this computer';
    await tick();
    expect(redacted(q)).toBe('marker');
  });

  it('a field typed into, set by the program, or added with its value is blurred before it is painted', async () => {
    const main = document.querySelector('main')!;
    const typed = document.createElement('input');
    main.append(typed);
    await tick();
    typed.value = `${HOME}/Documents`;
    expect(redacted(typed)).toBe('marker');
    // Through a setter captured before the redaction: caught at the next animation frame, which runs before paint.
    const kept = document.createElement('input');
    main.append(kept);
    await tick();
    ownSetter.call(kept, `${HOME}\\Backups`);
    expect(redacted(kept)).toBeNull();
    // The backstop sees it in that moment.
    expect(check()).toMatch(/user name, home folder or name/);
    await frame();
    expect(redacted(kept)).toBe('marker');
    expect(check()).toBeNull();
    // An added element that is itself the field.
    const added = document.createElement('input');
    ownSetter.call(added, 'C:/Users/tutorial-person/notes');
    main.append(added);
    await tick();
    expect(redacted(added)).toBe('marker');
  });

  it('a key-like text is blurred as well: a key, a token of ResearchBase, a value the script declared', async () => {
    const main = document.querySelector('main')!;
    for (const text of [`sk-ant-${'a1'.repeat(12)}`, TOKEN]) {
      const p = document.createElement('code');
      p.textContent = text;
      main.append(p);
    }
    await tick();
    expect([...main.querySelectorAll('code')].map(redacted)).toEqual(['key', 'key']);
    expect(check()).toBeNull();
    // A value given as a secret is blurred however it looks, once declared.
    const pin = document.createElement('span');
    pin.textContent = 'plain-words-secret';
    main.append(pin);
    await tick();
    expect(redacted(pin)).toBeNull();
    expect(check([], ['plain-words-secret'])).toMatch(/looks like a key/);
    installRedaction({ markers, keySource: KEYLIKE_SOURCE, extra: ['plain-words-secret'] });
    expect(redacted(pin)).toBe('key');
    expect(check([], ['plain-words-secret'])).toBeNull();
  });

  it('what is not private stays as it is: an identifier, a check code, a web address, words', async () => {
    const main = document.querySelector('main')!;
    const p = document.createElement('p');
    p.textContent = 'Group 0b1c2d3e-0000-4000-8000-000000000001, check code 1234 5678 9012 3456, https://api.openai.com/v1, Settings';
    main.append(p);
    await tick();
    expect(redacted(p)).toBeNull();
    expect(check()).toBeNull();
  });

  it('the check fails on what is in clear: a marker or a key not blurred, a hand-blurred selector not in effect, a blur taken away', async () => {
    const main = document.querySelector('main')!;
    // Put in without the redaction's notice: an attribute change it does not watch, then the text node's data set
    // through a reference kept from before, as a stand-in for anything the redaction might miss.
    const p = document.createElement('p');
    p.id = 'missed';
    main.append(p);
    await tick();
    const text = document.createTextNode('');
    p.append(text);
    await tick();
    expect(check()).toBeNull();
    // A hand-blurred selector counts as hidden only where it is blurred in effect (review R4-4b): here it is not.
    text.data = 'tutorial-person';
    expect(check()).toMatch(/user name, home folder or name/);
    expect(check(['#missed'])).toMatch(/blurred by hand is not blurred/);
    await tick();
    expect(redacted(p)).toBe('marker');
    // A redacted element whose blur was taken away fails the check.
    p.style.removeProperty('filter');
    expect(check()).toMatch(/marked as redacted is not blurred/);
  });
});

describe('the key-like pattern', () => {
  it('finds keys and the application’s own secrets, and not identifiers or words', () => {
    for (const k of ['sk-proj-' + 'Ab3'.repeat(8), 'ghp_' + 'a1B2'.repeat(6), 'AKIA' + 'ABCDEFGHIJ012345', 'eyJhbGciOiJIUzI1NiIsInR5cCI6.eyJzdWIiOiIxMjM0NTY3',
      TOKEN, 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789', 'S2key' + 'x9'.repeat(18)]) expect(KEYLIKE.test(k), k).toBe(true);
    for (const t of ['0b1c2d3e-0000-4000-8000-000000000001', '1234 5678 9012 3456', 'internationalisation-and-localisation-words', 'C:/Users/someone/Documents/ResearchBase',
      'https://api.anthropic.com/v1', 'reading-group-files', '10.1145/3548606.3560600']) expect(KEYLIKE.test(t), t).toBe(false);
  });
  it('the recorder’s check fails in a window without the redaction (review R4-4b-01)', () => {
    const w = window as Window & { __rbRedaction?: unknown };
    const kept = w.__rbRedaction;
    expect(shownInClear({ blurred: [], markers, keySource: KEYLIKE_SOURCE, requireRedaction: true })).toBeNull();
    delete w.__rbRedaction;
    try {
      expect(shownInClear({ blurred: [], markers, keySource: KEYLIKE_SOURCE, requireRedaction: true })).toMatch(/redaction is not installed/);
      expect(check()).toBeNull();
    } finally { w.__rbRedaction = kept; }
  });

  it('a selector blurred by hand stays blurred for an element drawn again later, and the check verifies it (review R4-4b)', async () => {
    const main = document.querySelector('main')!;
    installRedaction({ markers, keySource: KEYLIKE_SOURCE, blurred: ['.folder-path'] });
    const style = document.getElementById('rb-hand-blur');
    expect(style?.textContent).toContain('.folder-path { filter: blur(7px) !important; }');
    const p = document.createElement('p');
    p.className = 'folder-path';
    p.textContent = 'D:\\Shared\\Reading';
    main.append(p);
    await tick();
    expect(getComputedStyle(p).filter).toMatch(/blur\(7px\)/);
    expect(check(['.folder-path'])).toBeNull();
    // Without the rule, the check finds the hand-blurred element not blurred.
    style!.textContent = '';
    expect(check(['.folder-path'])).toMatch(/blurred by hand is not blurred/);
    installRedaction({ markers, keySource: KEYLIKE_SOURCE });
    expect(check(['.folder-path'])).toBeNull();
  });

  it('a closed list’s chosen option and a placeholder are checked and blurred too (review R4-4b)', async () => {
    const main = document.querySelector('main')!;
    const list = document.createElement('select');
    list.innerHTML = '<option>Local</option><option>C:\\Users\\tutorial-person\\Backups</option>';
    main.append(list);
    await tick();
    // The list holds the path as an option: the list as a whole is blurred, since an option cannot be.
    expect(redacted(list)).toBe('marker');
    const field = document.createElement('input');
    field.placeholder = `e.g. ${TOKEN}`;
    main.append(field);
    await tick();
    expect(redacted(field)).toBe('key');
    expect(check()).toBeNull();
    // And unredacted, the check names them.
    list.removeAttribute('data-rb-redacted'); list.style.removeProperty('filter');
    list.selectedIndex = 1;
    expect(check()).toMatch(/user name, home folder or name/);
  });

  it('a known prefix counts only at the start of a word (review R4-4b)', () => {
    expect(KEYLIKE.test('task-specific-fine-tuning-for-readers')).toBe(false);
    expect(KEYLIKE.test('risk-assessment-framework-review')).toBe(false);
    expect(KEYLIKE.test(`key ${'sk'}-${'abcdefghijklmnop1234'}`)).toBe(true);
    expect(KEYLIKE.test(`(${'sk'}-ant-${'abcdefghijklmnop1234'})`)).toBe(true);
  });
});
