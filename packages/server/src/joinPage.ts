import type { Hono } from 'hono';

/**
 * The page an invitation link opens in a browser (ADR 0052 §2, review R4-W5S2-02). It is static: it reads nothing, writes
 * nothing and asks nothing. The invitation is after `#` in the link, which the browser never sends, so neither the page
 * nor the server sees it, whether a person or a mail scanner opens it. The page only says what to do, copies the link
 * with one button, and then removes the invitation from the address bar.
 */

/** The page's only script. Its hash is in the page's policy; nothing else runs. */
export const JOIN_SCRIPT = `(function () {
  var button = document.getElementById('copy');
  var said = document.getElementById('said');
  if (!/^#rbi1\\.[A-Za-z0-9_-]{1,800}$/.test(location.hash)) {
    button.hidden = true;
    said.textContent = 'There is no invitation in this page\\u2019s address. Use the link exactly as you received it.';
    return;
  }
  // The page's own address without a query a mail tool may add, which is no part of the invitation (review R4-W5S2b-03).
  var link = location.origin + location.pathname + location.hash;
  button.addEventListener('click', function () {
    if (!navigator.clipboard) {
      said.textContent = 'This browser does not allow copying here. Select the whole address in the address bar and copy it.';
      return;
    }
    navigator.clipboard.writeText(link).then(function () {
      history.replaceState(null, '', location.pathname);
      button.disabled = true;
      said.textContent = 'Copied. Now paste it in ResearchBase: Sync and storage \\u203a Join with an invitation.';
    }, function () {
      said.textContent = 'This browser did not allow copying. Select the whole address in the address bar and copy it.';
    });
  });
})();`;

const PAGE = (script: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Join a group in ResearchBase</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; color: #1b1f24; background: #fff; }
@media (prefers-color-scheme: dark) { body { color: #e6e8eb; background: #16181b; } }
button { font: inherit; padding: .5rem 1rem; border-radius: .375rem; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; }
button:focus-visible { outline: 3px solid #4c8bf5; outline-offset: 2px; }
</style>
</head>
<body>
<main>
<h1>Join a group in ResearchBase</h1>
<p>You were invited to a group. Joining happens in the ResearchBase application on your computer, not on this page.</p>
<ol>
<li>Copy this link with the button below.</li>
<li>Open ResearchBase and choose <strong>Sync and storage › Join with an invitation</strong>.</li>
<li>Paste the link there and follow the steps.</li>
</ol>
<p><button type="button" id="copy">Copy the link</button></p>
<p id="said" role="status"></p>
<p>This page cannot see your invitation: it stays in your browser until you paste it in ResearchBase. The link works once. Do not pass it on.</p>
</main>
<script>${script}</script>
</body>
</html>
`;

let made: Promise<{ html: string; policy: string }> | null = null;

/** The page and its policy, made once: the script's hash is taken where the server runs (Node or Cloudflare). */
function page(): Promise<{ html: string; policy: string }> {
  made ??= (async () => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JOIN_SCRIPT)));
    const hash = btoa(String.fromCharCode(...digest));
    const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
    return { html: PAGE(JOIN_SCRIPT), policy };
  })();
  return made;
}

/** `GET` and `HEAD /join`, with any query: the same page, and nothing read or written. */
export function joinPage(app: Hono): void {
  app.get('/join', async (c) => {
    const { html, policy } = await page();
    c.header('content-security-policy', policy);
    c.header('referrer-policy', 'no-referrer');
    c.header('x-frame-options', 'DENY');
    return c.html(html);
  });
}
