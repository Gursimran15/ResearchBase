import { describe, expect, it } from 'vitest';
import { cleanForPrint, printRefused } from './print';

describe('what is printed of a page (review R4-2-10)', () => {
  it('keeps the words of a page’s links, drops other buttons, scripts and outside addresses', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>See <button class="wikilink" onclick="x()">Caches</button> on <button class="wikilink">p. 2</button>.</p><button>Edit your notes</button><script>bad()</script><img src="https://example.org/x.png" onerror="y()"><a href="https://example.org">site</a>';
    const html = cleanForPrint(root);
    const out = document.createElement('div');
    out.innerHTML = html;
    expect(out.textContent).toBe('See Caches on p. 2.site');
    expect(out.querySelector('button, script')).toBeNull();
    expect(html).not.toMatch(/onclick|onerror|example\.org/);
    // The page itself is not changed.
    expect(root.querySelectorAll('button')).toHaveLength(3);
  });
});

describe('a file shared for internal reading alone is not printed (R7-2-01)', () => {
  it('leaves out a part of a page drawn from such a file, and keeps one from another', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p>Before</p><img alt="Page 2 of “Licensed one”" src="data:image/png;base64,AAAA" data-internal-reading=""><img alt="Page 1 of “Own”" src="data:image/png;base64,BBBB">';
    const out = document.createElement('div');
    out.innerHTML = cleanForPrint(root);
    expect([...out.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['data:image/png;base64,BBBB']);
    expect(out.textContent).toBe('Before[Page 2 of “Licensed one”: from a file shared for internal reading only, not printed.]');
    expect(root.querySelectorAll('img')).toHaveLength(2);
  });

  it('prints one’s own paper and a group’s ordinary file, and refuses a group’s internal-only file and a group paper whose PDF is not open', () => {
    const group = { group: { workspaceId: 'ws' } };
    expect(printRefused({}, null)).toBeNull();
    expect(printRefused(undefined, null)).toBeNull();
    expect(printRefused(group, { internalOnly: false })).toBeNull();
    expect(printRefused(group, { internalOnly: true })).toBe('This file is shared for internal reading in its project only. It is read in ResearchBase and not printed.');
    expect(printRefused(group, null)).toMatch(/printed from its PDF, which is not open here/);
  });
});
