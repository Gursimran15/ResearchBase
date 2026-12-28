import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { clientKeyOf } from '../rateLimit';

/**
 * The same behind a web server on this machine: the last address in `x-forwarded-for`, which is the one that server saw
 * itself. What stands before it was sent by the client and proves nothing. Only a connection from this machine is
 * believed.
 */
export function proxiedClientKey(c: Context): string {
  const from = clientKeyOf(getConnInfo(c).remote.address);
  if (from !== 'v4:127.0.0.1' && from !== 'v6:0:0:0:0::/64') return from;
  return clientKeyOf(c.req.header('x-forwarded-for')?.split(',').pop());
}

/** The key a request's attempts are counted under on the Node server: the socket's remote address (review M14-02). */
export function nodeClientKey(c: Context): string {
  return clientKeyOf(getConnInfo(c).remote.address);
}
