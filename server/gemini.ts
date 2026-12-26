import { env } from './config.ts';
import { ServiceError, isAbort } from './errors.ts';
import { readStream, type ChatMessage } from './groq.ts';

/** Gemini's own checks reject tool calls it did not write unless they carry this documented value. */
const FOREIGN_CALL = { google: { thought_signature: 'skip_thought_signature_validator' } };
const HEADERS_MS = 10_000;
let restUntil = 0;
let restKey = '';

/** False without a key, and for a while after a rate limit or a rejected key. */
export const geminiReady = () => {
  const key = env('GEMINI_API_KEY');
  return !!key && (key !== restKey || Date.now() >= restUntil);
};
function rest(ms: number) {
  restKey = env('GEMINI_API_KEY');
  restUntil = Date.now() + ms;
}

/** Streams one reply from Gemini. Never retries: Groq is standing by. */
export async function askGemini(messages: ChatMessage[], tools: unknown[], onText: (t: string) => void, signal: AbortSignal) {
  const model = env('GEMINI_MODEL');
  const slow = new AbortController();
  const timer = setTimeout(() => slow.abort(), HEADERS_MS);
  let res: Response;
  try {
    res = await fetch(`${env('GEMINI_BASE_URL')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('GEMINI_API_KEY')}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, slow.signal, AbortSignal.timeout(45_000)]),
      body: JSON.stringify({
        model, stream: true, max_completion_tokens: 3000, reasoning_effort: model.includes('lite') ? 'minimal' : 'low',
        ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
        messages: messages.map((m) => 'tool_calls' in m && m.tool_calls
          ? { ...m, tool_calls: m.tool_calls.map((c, i) => (c.extra_content || i ? c : { ...c, extra_content: FOREIGN_CALL })) } : m),
      }),
    });
  } catch (e) {
    if (signal.aborted) throw e;
    rest(20_000);
    throw new ServiceError('gemini_down', 'I cannot reach Gemini, so I am using Groq.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403 || /API[ _]key[ _](?:not valid|invalid|expired)/i.test(detail)) {
      rest(10 * 60_000);
      throw new ServiceError('gemini_key', 'Gemini rejected GEMINI_API_KEY, so I am using Groq. Please check that key in the .env file.');
    }
    if (res.status === 429) {
      const seconds = Number(/"retryDelay":\s*"(\d+)/.exec(detail)?.[1] ?? res.headers.get('retry-after')) || 60;
      rest(Math.min(seconds, 3600) * 1000);
      throw new ServiceError('gemini_rate', "We have reached Gemini's rate limit, so I am using Groq.");
    }
    console.error(`[gemini] HTTP ${res.status}: ${detail.slice(0, 400)}`);
    throw new ServiceError('gemini_down', `Gemini returned an error, code ${res.status}, so I am using Groq.`);
  }
  try {
    return await readStream(res, onText);
  } catch (e) {
    if (isAbort(e, signal) && signal.aborted) throw e;
    throw new ServiceError('gemini_down', 'Gemini stopped part-way through that reply. Please try again.');
  }
}
