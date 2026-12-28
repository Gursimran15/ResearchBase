/**
 * What a recording may send (docs/TUTORIAL_PRODUCTION_PLAN.md, step 7; review R4-4-02). The application's own request
 * log (Settings › Diagnostics, `networkLog`) is gathered from each window while it is recorded and judged at the end:
 *
 * - the group server on this computer (sync, sign-in and files at a loopback address) needs no declaration;
 * - Zotero's port on this computer, and a model server at Ollama's (11434) or LM Studio's (1234) usual port, are never
 *   allowed, declared or not: a tutorial must not touch the person's own local services;
 * - any other route the script did not declare (`routes`) fails the recording.
 *
 * A request the application refused before sending (`denied`) reached nobody and is not counted.
 */

/** One row of the application's request log, as far as this check needs it. */
export interface NetRow {
  at: string;
  route: string;
  host: string;
  method: string;
  outcome: string;
}

const LOOPBACK = /^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\]|::1)(?::\d+)?$/i;
const GROUP_ROUTES = new Set(['sync', 'identity', 'storage', 'storage-link']);
const OWN_SERVICES = /:(?:11434|1234)$/;

/** The reasons a recording's requests fail it; empty when they are as declared. */
export function networkProblems(rows: NetRow[], declared: string[]): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.outcome === 'denied') continue;
    const loop = LOOPBACK.test(r.host);
    if (r.route === 'zotero-loopback') out.add(`it reached Zotero on this computer (${r.host}), which no tutorial may`);
    else if (r.route === 'ai' && loop && OWN_SERVICES.test(r.host)) out.add(`it reached a model server on this computer at ${r.host}, Ollama's or LM Studio's port, which no tutorial may`);
    else if (GROUP_ROUTES.has(r.route) && loop) continue;
    else if (!declared.includes(r.route)) out.add(`it used the route ${r.route} (${r.host}), which the script does not declare`);
  }
  return [...out];
}

/** The routes and hosts used, once each, for the manifest. */
export function routesUsed(rows: NetRow[]): { route: string; host: string; outcomes: string[] }[] {
  const by = new Map<string, { route: string; host: string; outcomes: Set<string> }>();
  for (const r of rows) {
    const k = `${r.route} ${r.host}`;
    const e = by.get(k) ?? { route: r.route, host: r.host, outcomes: new Set<string>() };
    e.outcomes.add(r.outcome);
    by.set(k, e);
  }
  return [...by.values()].map((e) => ({ route: e.route, host: e.host, outcomes: [...e.outcomes].sort() })).sort((a, b) => `${a.route} ${a.host}`.localeCompare(`${b.route} ${b.host}`));
}

/** A key for one row, to gather the log several times without counting a row twice. */
export const rowKey = (r: NetRow): string => `${r.at}|${r.route}|${r.host}|${r.method}|${r.outcome}`;
