/**
 * What the network log shows (Run 4 W10): each request that left this computer or was refused, with its service, time,
 * answer, size and a pause the service asked for. Never an address's path, a query, a body or an answer: the gateway
 * does not keep them.
 */
export interface NetworkLogLine {
  at: string;
  route: string;
  host: string;
  method: string;
  outcome: 'sent' | 'denied' | 'failed' | 'timeout' | 'too-large' | 'redirect-denied';
  status: number | null;
  bytesSent: number;
  bytesReceived: number;
  reason?: string;
  ms?: number;
  pauseS?: number;
}

export const ROUTE_LABEL: Record<string, string> = {
  'zotero-loopback': 'Zotero on this computer',
  'identifier-lookup': 'Looking up details',
  discovery: 'Discover',
  'open-copy': 'Fetching an open PDF',
  'web-search': 'Web search',
  ai: 'AI model',
  sync: 'Group server',
  identity: 'Sign-in',
  storage: 'Backup place',
  'storage-link': 'Backup place (link)',
  updates: 'Checking for updates',
};

export const OUTCOME_LABEL: Record<NetworkLogLine['outcome'], string> = {
  sent: 'answered',
  denied: 'not sent',
  failed: 'no connection',
  timeout: 'no answer in time',
  'too-large': 'answer too large',
  'redirect-denied': 'sent elsewhere, refused',
};

/** A pause in words: "39,600 s (11 h)". */
export function pauseWords(s: number): string {
  const n = s.toLocaleString('en');
  return s >= 3600 ? `${n} s (${Math.round(s / 360) / 10} h)` : s >= 60 ? `${n} s (${Math.round(s / 6) / 10} min)` : `${n} s`;
}

/** The log as plain text for a report of a problem: counts, times and services only. */
export function networkReport(lines: readonly NetworkLogLine[], about: { version: string; commit: string }): string {
  const head = `ResearchBase ${about.version} (${about.commit}); ${lines.length} request${lines.length === 1 ? '' : 's'}, the latest first`;
  return [head, ...lines.map((l) => [l.at, ROUTE_LABEL[l.route] ?? l.route, l.host, l.method, OUTCOME_LABEL[l.outcome], l.status ?? '-', l.ms !== undefined ? `${l.ms} ms` : '-', l.pauseS !== undefined ? `pause ${pauseWords(l.pauseS)}` : '', `${l.bytesSent} B sent`, `${l.bytesReceived} B received`, l.reason ?? ''].filter((x) => x !== '').join('\t'))].join('\n');
}
