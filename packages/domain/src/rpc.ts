import type { CoreSnapshot } from './client';
import type { ProjectionDelta } from './projection';
import type { Id } from './types';

/**
 * Messages between the interface and the core over the brokered MessagePort (ADR 0008, D-51). Calls are answered
 * once; the core also pushes the projection's deltas. Everything is structured-cloneable; PDF bytes travel as
 * copied bytes, one file per call, never as paths (the core's MessagePortMain accepts no transferred ArrayBuffer).
 */
export interface RpcCall {
  t: 'call';
  id: number;
  method: string;
  args: unknown[];
}

export type RpcErrorCode = 'unavailable' | 'refused' | 'invalid' | 'unknown-method' | 'internal';

export type RpcResult =
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; error: { code: RpcErrorCode; message: string; about?: Id; reason?: string } };
/** `about`: the paper a refusal names, where the screen can offer something with it. */

export type RpcEvent = { t: 'delta'; delta: ProjectionDelta } | { t: 'ready'; snapshot: CoreSnapshot } | { t: 'fatal'; message: string };

export type CoreToUi = RpcResult | RpcEvent;
