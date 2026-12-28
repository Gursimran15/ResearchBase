// @vitest-environment node
import { networkProblems, routesUsed, type NetRow } from './network.ts';

const row = (route: string, host: string, outcome = 'sent'): NetRow => ({ at: '2026-12-23T09:00:00.000Z', route, host, method: 'GET', outcome });

describe('what a recording may send (review R4-4-02)', () => {
  it('the group server on this computer needs no declaration; a declared route passes', () => {
    expect(networkProblems([row('sync', '127.0.0.1:41234'), row('identity', 'localhost:41234'), row('storage', '127.0.0.1:41234', 'failed'), row('discovery', 'api.openalex.org')], ['discovery'])).toEqual([]);
  });

  it('an undeclared route fails, once for each route and host, and a group route to another address is not the local server', () => {
    const p = networkProblems([row('identifier-lookup', 'api.crossref.org'), row('identifier-lookup', 'api.crossref.org'), row('sync', 'rb.example.org')], []);
    expect(p).toEqual([
      'it used the route identifier-lookup (api.crossref.org), which the script does not declare',
      'it used the route sync (rb.example.org), which the script does not declare',
    ]);
  });

  it('Zotero and a model server at Ollama’s or LM Studio’s port on this computer fail even when declared', () => {
    expect(networkProblems([row('zotero-loopback', '127.0.0.1:23119')], ['zotero-loopback'])).toEqual(['it reached Zotero on this computer (127.0.0.1:23119), which no tutorial may']);
    expect(networkProblems([row('ai', 'localhost:11434', 'failed'), row('ai', '127.0.0.1:1234')], ['ai'])).toHaveLength(2);
    // A model server elsewhere, or at another port of this computer (a closed one, as video 09 uses), is the script's to declare.
    expect(networkProblems([row('ai', '127.0.0.1:9', 'failed')], ['ai'])).toEqual([]);
    expect(networkProblems([row('ai', '127.0.0.1:9', 'failed')], [])).toHaveLength(1);
  });

  it('a request the application refused before sending reached nobody and is not counted', () => {
    expect(networkProblems([row('zotero-loopback', '127.0.0.1:23119', 'denied'), row('web-search', 'example.org', 'denied')], [])).toEqual([]);
  });

  it('the manifest lists each route and host once, with its outcomes', () => {
    expect(routesUsed([row('discovery', 'api.openalex.org'), row('discovery', 'api.openalex.org', 'timeout'), row('sync', '127.0.0.1:41234')])).toEqual([
      { route: 'discovery', host: 'api.openalex.org', outcomes: ['sent', 'timeout'] },
      { route: 'sync', host: '127.0.0.1:41234', outcomes: ['sent'] },
    ]);
  });
});
