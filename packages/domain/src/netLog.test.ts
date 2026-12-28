import { networkReport, pauseWords, type NetworkLogLine } from './netLog';

describe('the network log in words (Run 4 W10)', () => {
  it('says pauses in seconds and hours, and writes a report of services, answers and times only', () => {
    expect(pauseWords(39600)).toBe('39,600 s (11 h)');
    expect(pauseWords(90)).toBe('90 s (1.5 min)');
    const line: NetworkLogLine = { at: '2026-12-21T10:00:00.000Z', route: 'discovery', host: 'api.openalex.org', method: 'GET', outcome: 'sent', status: 429, bytesSent: 0, bytesReceived: 120, ms: 312, pauseS: 39600 };
    expect(networkReport([line], { version: '1.0.0-rc.3', commit: 'abc1234567' })).toBe(
      'ResearchBase 1.0.0-rc.3 (abc1234567); 1 request, the latest first\n2026-12-21T10:00:00.000Z\tDiscover\tapi.openalex.org\tGET\tanswered\t429\t312 ms\tpause 39,600 s (11 h)\t0 B sent\t120 B received',
    );
  });
});
