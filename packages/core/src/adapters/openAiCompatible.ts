import { GatewayDeniedError, GatewayFailedError, type Gateway, type GatewayResponse } from '../net/gateway';
import type { AiAddress } from '../net/aiRoute';

/**
 * A model provider (AI_DESIGN, D-35): what the core needs of any of them. Other kinds of service implement the same.
 * The body of a request is made first and shown to the reader; `send` sends exactly those bytes.
 */
export interface ModelProvider {
  models(o: AskOptions): Promise<string[]>;
  body(q: { model: string; messages: readonly { role: 'system' | 'user'; content: string }[]; json: boolean; /** A PNG in base64, for the last message. */ picture?: string }): Uint8Array;
  send(body: Uint8Array, o: AskOptions): Promise<ModelAnswer>;
}

export interface AskOptions {
  /** Whose content the request carries, for the gateway's decision. */
  contexts: string[];
  key: string | null;
  signal?: AbortSignal;
}

export interface ModelAnswer {
  text: string;
  /** The answer ended at a length limit, not where the model meant to end. */
  cutOff: boolean;
  /** How many tokens the model says it read; null when it does not say. */
  read: number | null;
}

/** What went wrong, in words that hold nothing the server wrote. */
export class ModelError extends Error {
  constructor(message: string, readonly reason: 'denied' | 'unreachable' | 'key' | 'model' | 'limit' | 'refused' | 'cancelled' | 'bad-answer') {
    super(message);
  }
}

/**
 * Services that speak the OpenAI-compatible chat API: Ollama, LM Studio, llama.cpp's server and vLLM among those one
 * runs oneself, and many hosted ones. Answers are read whole and treated as untrusted.
 */
export class OpenAiCompatible implements ModelProvider {
  constructor(private readonly gateway: Gateway, private readonly at: AiAddress) {}

  async models(o: AskOptions): Promise<string[]> {
    const v = parsed(await this.ask('models', null, o)) as { data?: unknown } | null;
    if (!Array.isArray(v?.data)) throw new ModelError('This address answered, but not as a model server does. Check that it ends as the server’s documentation says, often in /v1.', 'bad-answer');
    return v.data.map((m) => (m as { id?: unknown } | null)?.id).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200).slice(0, 500).sort();
  }

  body(q: Parameters<ModelProvider['body']>[0]): Uint8Array {
    const last = q.messages.length - 1;
    const messages = q.picture === undefined ? q.messages : q.messages.map((m, i) => (i < last ? m : { role: m.role, content: [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: `data:image/png;base64,${q.picture}` } }] }));
    return new TextEncoder().encode(JSON.stringify({ model: q.model, messages, stream: false, ...(q.json ? { response_format: { type: 'json_object' } } : {}) }));
  }

  async send(body: Uint8Array, o: AskOptions): Promise<ModelAnswer> {
    const v = parsed(await this.ask('chat/completions', body, o)) as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[]; usage?: { prompt_tokens?: unknown } } | null;
    const choice = Array.isArray(v?.choices) ? v.choices[0] : undefined;
    const text = contentOf(choice?.message?.content);
    if (text === null) throw new ModelError('The model server answered, but without an answer of the model. Try again, or choose another model in Settings.', 'bad-answer');
    const read = v?.usage?.prompt_tokens;
    return { text, cutOff: choice?.finish_reason === 'length', read: typeof read === 'number' && read > 0 ? read : null };
  }

  private async ask(what: 'models' | 'chat/completions', body: Uint8Array | null, o: AskOptions): Promise<GatewayResponse> {
    let r: GatewayResponse;
    try {
      r = await this.gateway.request({
        route: 'ai', url: `${this.at.base}/${what}`, method: body ? 'POST' : 'GET', contexts: o.contexts,
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) },
        ...(body ? { body } : {}), ...(o.signal ? { signal: o.signal } : {}),
      });
    } catch (e) {
      if (o.signal?.aborted) throw new ModelError('Stopped. Nothing of the answer was kept.', 'cancelled');
      if (e instanceof GatewayDeniedError) throw new ModelError(e.message, 'denied');
      if (e instanceof GatewayFailedError) throw new ModelError(e.outcome === 'timeout' ? 'The model did not answer within ten minutes. Try again, or send a shorter part.' : e.outcome === 'too-large' ? 'The answer was larger than ResearchBase reads. Ask a narrower question, or send a shorter part.' : 'The model server could not be reached. Check that it is running and that its address is right.', 'unreachable');
      throw e;
    }
    if (r.status === 200) return r;
    if (r.status === 401 || r.status === 403) throw new ModelError('The model server refused the key, or needs one. Check it in Settings.', 'key');
    if (r.status === 404) throw new ModelError('The model server does not know this model or address. Check both in Settings.', 'model');
    if (r.status === 429) throw new ModelError(`The model server asks for a pause${pause(r.headers['retry-after'])}, or its limit for your account is reached. Wait, or look at your account there.`, 'limit');
    if (r.status >= 500) throw new ModelError(`The model server failed (${r.status}). Try again later.`, 'unreachable');
    throw new ModelError(`The model server refused the request (${r.status}). The text may be longer than the model takes. Choose a shorter passage, or check the length in Settings.`, 'refused');
  }
}

export const pause = (after: string | undefined) => (after && /^\d{1,5}$/.test(after.trim()) ? ` of ${after.trim()} s` : '');

export function parsed(r: GatewayResponse): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(r.body));
  } catch {
    throw new ModelError('This address answered, but not as a model server does. Check the address in Settings.', 'bad-answer');
  }
}

/** The text of a message: a string, or a list of parts of which only the text is taken. */
function contentOf(c: unknown): string | null {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return null;
  return c.map((p) => (typeof (p as { text?: unknown } | null)?.text === 'string' ? (p as { text: string }).text : '')).join('');
}
