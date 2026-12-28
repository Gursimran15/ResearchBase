import { GatewayDeniedError, GatewayFailedError, type Gateway, type GatewayResponse } from '../net/gateway';
import type { AiAddress } from '../net/aiRoute';
import { ModelError, pause, parsed, type AskOptions, type ModelAnswer, type ModelProvider } from './openAiCompatible';

/** The version of Anthropic's API that requests are written for. It refuses `temperature`, so none is sent. */
export const CLAUDE_API_VERSION = '2026-10-21';
/** Room for the model's thinking, which counts toward it, and its answer. */
const MAX_TOKENS = 32_000;
/** What Anthropic said of a refused request, as plain text and short; nothing where it said nothing readable. */
function said(body: Uint8Array): string {
  try {
    const m = (JSON.parse(new TextDecoder().decode(body)) as { error?: { message?: unknown } }).error?.message;
    if (typeof m !== 'string' || !m.trim()) return '';
    const t = m.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().replace(/[.!?]+$/, '');
    return `: “${t.length > 240 ? `${t.slice(0, 240)}…` : t}”`;
  } catch {
    return '';
  }
}

/** Whether an address is Anthropic's own API, which speaks its Messages API rather than the OpenAI-compatible one. */
export const isClaudeApi = (at: Pick<AiAddress, 'host'>): boolean => at.host === 'api.anthropic.com';

/**
 * Claude through Anthropic's own Messages API, with a person's own key (step 8 of the Run 3 plan). Anthropic's
 * OpenAI-compatible address is meant for trying models out and refuses a request for JSON without a schema, so it is not
 * used. JSON is asked for in the words of the request, as with any model.
 */
export class ClaudeMessages implements ModelProvider {
  constructor(private readonly gateway: Gateway, private readonly at: AiAddress) {}

  async models(o: AskOptions): Promise<string[]> {
    const v = parsed(await this.ask('models?limit=1000', null, o)) as { data?: unknown } | null;
    if (!Array.isArray(v?.data)) throw new ModelError('This address answered, but not as Anthropic’s API does. Enter https://api.anthropic.com/v1.', 'bad-answer');
    return v.data.map((m) => (m as { id?: unknown } | null)?.id).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 200).slice(0, 500).sort();
  }

  body(q: Parameters<ModelProvider['body']>[0]): Uint8Array {
    const system = q.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    // One turn of the person: what ResearchBase sends is one question, in parts, with a picture at its end.
    const content: unknown[] = q.messages.filter((m) => m.role === 'user').map((m) => ({ type: 'text', text: m.content }));
    if (q.picture !== undefined) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: q.picture } });
    return new TextEncoder().encode(JSON.stringify({ model: q.model, max_tokens: MAX_TOKENS, ...(system ? { system } : {}), messages: [{ role: 'user', content }] }));
  }

  async send(body: Uint8Array, o: AskOptions): Promise<ModelAnswer> {
    const v = parsed(await this.ask('messages', body, o)) as { content?: unknown; stop_reason?: unknown; usage?: { input_tokens?: unknown } } | null;
    if (v?.stop_reason === 'refusal') throw new ModelError('The model declined to answer this request. Ask otherwise, or choose another passage.', 'refused');
    if (!Array.isArray(v?.content)) throw new ModelError('Anthropic’s API answered, but without an answer of the model. Try again, or choose another model in Settings.', 'bad-answer');
    // Only the answer: the model's thinking, which it may give first, is not part of it.
    const text = v.content.map((b) => ((b as { type?: unknown } | null)?.type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('');
    const read = v.usage?.input_tokens;
    return { text, cutOff: v.stop_reason === 'max_tokens' || v.stop_reason === 'model_context_window_exceeded', read: typeof read === 'number' && read > 0 ? read : null };
  }

  private async ask(what: string, body: Uint8Array | null, o: AskOptions): Promise<GatewayResponse> {
    let r: GatewayResponse;
    try {
      r = await this.gateway.request({
        route: 'ai', url: `${this.at.base}/${what}`, method: body ? 'POST' : 'GET', contexts: o.contexts,
        headers: { accept: 'application/json', 'anthropic-version': CLAUDE_API_VERSION, ...(body ? { 'content-type': 'application/json' } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) },
        ...(body ? { body } : {}), ...(o.signal ? { signal: o.signal } : {}),
      });
    } catch (e) {
      if (o.signal?.aborted) throw new ModelError('Stopped. Nothing of the answer was kept.', 'cancelled');
      if (e instanceof GatewayDeniedError) throw new ModelError(e.message, 'denied');
      if (e instanceof GatewayFailedError) throw new ModelError(e.outcome === 'timeout' ? 'The model did not answer within ten minutes. Try again, or send a shorter part.' : e.outcome === 'too-large' ? 'The answer was larger than ResearchBase reads. Ask a narrower question, or send a shorter part.' : 'Anthropic’s API could not be reached. Check the network and the address.', 'unreachable');
      throw e;
    }
    if (r.status === 200) return r;
    if (r.status === 401 || r.status === 403) throw new ModelError('Anthropic refused the key. Check it in Settings: it is a key from the Claude Console, not a Claude subscription.', 'key');
    if (r.status === 402) throw new ModelError('Anthropic refused the request for the account’s billing. Look at the account of the key in the Claude Console.', 'limit');
    if (r.status === 404) throw new ModelError('Anthropic does not know this model. Choose one of the list in Settings.', 'model');
    if (r.status === 429) throw new ModelError(`Anthropic asks for a pause${pause(r.headers['retry-after'])}, or the account’s limit is reached. Wait, or look at the account in the Claude Console.`, 'limit');
    if (r.status === 413) throw new ModelError('The request is larger than Anthropic takes. Choose a shorter passage.', 'refused');
    if (r.status >= 500) throw new ModelError(`Anthropic’s API failed or is overloaded (${r.status}). Try again later.`, 'unreachable');
    // Its own reason, which names what was wrong (review M53-B-07): a model, a length, or a key made for a whole
    // organization, which needs a workspace that ResearchBase does not name.
    throw new ModelError(`Anthropic refused the request (${r.status})${said(r.body)}. Check the model and the length in Settings; a key made for a whole organization needs a workspace, so use a key of one workspace.`, 'refused');
  }
}
