import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ServingTest } from '@researchbase/domain/client';
import { PipeClient, readConnection } from './client';
import { CONNECTION_FILE } from './serving';

/**
 * *Test connection* (plan M1.6): what an application's script does, from ResearchBase itself: read the connection file,
 * join the pipe, prove the token both ways, then ask `list_projects` and a search. Says each step; names no paper (the
 * answers are counted, not shown). It proves the pipe and the rules, not that a given application is set up.
 */
export async function testServing(root: string, query: string | null = null, selfKey: string | null = null, limits: { handshakeMs?: number; callMs?: number } = { handshakeMs: 3_000, callMs: 5_000 }): Promise<ServingTest> {
  const steps: ServingTest['steps'] = [];
  const done = (ok: boolean): ServingTest => ({ ok, steps });
  let text = '';
  try { text = fs.readFileSync(path.join(root, CONNECTION_FILE), 'utf8'); } catch { steps.push({ step: 'connection file', ok: false, said: 'The connection file is missing, so no application can find ResearchBase. Turn sharing off and on again.' }); return done(false); }
  const info = readConnection(text);
  if (!info) { steps.push({ step: 'connection file', ok: false, said: 'The connection file cannot be read. Use “Serve again”.' }); return done(false); }
  steps.push({ step: 'connection file', ok: true, said: 'Found where applications look for it.' });
  const socket = net.connect(info.pipe);
  const client = new PipeClient({ write: (l) => { socket.write(l); }, close: () => socket.destroy() }, info, limits, selfKey);
  socket.on('data', client.feed);
  socket.on('error', () => client.fail('pipe'));
  socket.on('close', () => client.fail('closed'));
  try {
    try { await client.ready; } catch (e) { steps.push({ step: 'handshake', ok: false, said: `ResearchBase did not answer on its pipe (${e instanceof Error ? e.message : 'error'}). Use “Serve again”.` }); return done(false); }
    steps.push({ step: 'handshake', ok: true, said: 'ResearchBase answered and both sides proved the token.' });
    const projects = await client.call('list_projects', {});
    const named = counted(projects.text, /"papers":\s*\[/g);
    steps.push({ step: 'list_projects', ok: !projects.isError, said: projects.isError ? projects.text : named === 0 ? 'Answered: no project may be named now.' : `Answered: ${named} project${named === 1 ? '' : 's'} may be named.` });
    if (projects.isError) return done(false);
    // *Test search*: the words the person typed, as an application would send them; the answer is counted here.
    if (query) {
      const found = await client.call('search_papers', { query, limit: 20 });
      const n = counted(found.text, /"id":\s*"/g);
      steps.push({ step: 'search_papers', ok: !found.isError, said: found.isError ? found.text : n === 0 ? `Answered: no paper found${nothingShared(found.text) ? ', and nothing is shared yet' : ''}.` : `Answered: ${n} paper${n === 1 ? '' : 's'} found.` });
      if (found.isError) return done(false);
    }
    return done(true);
  } catch (e) {
    steps.push({ step: 'list_projects', ok: false, said: `The call failed (${e instanceof Error ? e.message : 'error'}).` });
    return done(false);
  } finally {
    client.fail('done');
  }
}

/** A session proven as ResearchBase's own gets counts only (serve.ts, `ownTestAnswer`); without the key, the full answer is counted here. */
function ownCount(s: string): { count: number; nothingShared: boolean } | null {
  try { const o = JSON.parse(s) as { ownTest?: unknown; count?: unknown; nothingShared?: unknown }; return o && o.ownTest === true && typeof o.count === 'number' ? { count: o.count, nothingShared: o.nothingShared === true } : null; } catch { return null; }
}
const counted = (s: string, re: RegExp): number => ownCount(s)?.count ?? (s.match(re) ?? []).length;
const nothingShared = (s: string): boolean => ownCount(s)?.nothingShared ?? /Nothing has been shared/.test(s);
