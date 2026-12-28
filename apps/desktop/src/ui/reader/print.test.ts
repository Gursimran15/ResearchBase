import { describe, expect, it } from 'vitest';
import { cleanForPrint } from './print';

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
