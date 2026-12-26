import { setTimeout as sleep } from 'node:timers/promises';
import { env } from './config.ts';
import { ServiceError, isAbort } from './errors.ts';

export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string }; /** Gemini's proof that it wrote this call; it must be sent back to Gemini. */ extra_content?: object }
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** Longest pause to sit out a rate limit before giving up, or before trying the backup model. */
const MAX_WAIT_MS = 12_000;
const MAX_WAIT_WITH_BACKUP_MS = 1500;

function headers() {
  const key = env('GROQ_API_KEY');
  if (!key) throw new ServiceError('groq_missing', 'GROQ_API_KEY is missing. Add it to the .env file and save.');
  return { Authorization: `Bearer ${key}` };
}

/** One request with back-off on 429 and 5xx. The body is a factory because a stream cannot be re-sent. */
async function request(path: string, init: () => RequestInit, signal: AbortSignal, maxWait = MAX_WAIT_MS): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(env('GROQ_BASE_URL') + path, {
        ...init(),
        signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
    } catch (e) {
      if (isAbort(e, signal)) throw e;
      if (attempt < 1) continue;
      throw new ServiceError('groq_down', 'I cannot reach Groq. The internet connection may be down.');
    }
    if (res.ok) return res;

    const detail = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403)
      throw new ServiceError('groq_key', 'Groq rejected GROQ_API_KEY. Please check that key in the .env file.');
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') || 2 ** attempt) * 1000;
      if (attempt < 2 && wait <= maxWait) {
        await sleep(wait, undefined, { signal });
        continue;
      }
      const when = wait > 90_000 ? `about ${Math.round(wait / 60_000)} minutes` : `about ${Math.ceil(wait / 1000)} seconds`;
      throw new ServiceError('groq_rate', `We have reached Groq's rate limit. It should clear in ${when}.`);
    }
    // The model occasionally writes a malformed tool call; Groq rejects it and a retry usually succeeds.
    if (attempt < 1 && (res.status >= 500 || res.status === 422 || detail.includes('tool_use_failed'))) {
      await sleep(300, undefined, { signal });
      continue;
    }
    console.error(`[groq] HTTP ${res.status}: ${detail.slice(0, 300)}`);
    throw new ServiceError('groq_down', `Groq returned an error, code ${res.status}. The details are in the server log.`);
  }
}

export async function transcribe(wav: Buffer, signal: AbortSignal): Promise<string> {
  const auth = headers();
  const res = await request('/audio/transcriptions', () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
    form.append('model', env('GROQ_STT_MODEL'));
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    form.append('prompt', 'Jarvis,');
    if (env('STT_LANGUAGE') !== 'auto') form.append('language', env('STT_LANGUAGE'));
    return { method: 'POST', headers: auth, body: form };
  }, signal);
  const data = (await res.json()) as { text?: string; segments?: { text: string; no_speech_prob?: number; avg_logprob?: number }[] };
  // Whisper invents phrases such as "Thank you." over noise; its own confidence figures give that away.
  const segments = data.segments?.filter((s) => !((s.no_speech_prob ?? 0) > 0.6 && (s.avg_logprob ?? 0) < -0.7));
  return (segments ? segments.map((s) => s.text).join('') : (data.text ?? '')).trim();
}

/** The main model, then its stand-ins. Groq limits each one separately. */
export const chatModels = (): string[] => {
  const backups = env('GROQ_BACKUP_MODEL');
  return [...new Set([env('GROQ_LLM_MODEL'), ...(backups === 'off' ? [] : backups.split(',').map((m) => m.trim()).filter(Boolean))])];
};
const reasoning = (model: string) =>
  model.includes('gpt-oss') ? { reasoning_effort: 'low', include_reasoning: false } : model.startsWith('qwen/') ? { reasoning_effort: 'none' } : {};

/** Tries each model in turn when one is at its rate limit. */
async function complete(models: string[], body: object, signal: AbortSignal, patient = true): Promise<Response> {
  const auth = headers();
  for (let i = 0; ; i++) {
    const model = models[i]!;
    const last = i === models.length - 1;
    try {
      return await request('/chat/completions', () => ({
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, ...reasoning(model), ...body }),
      }), signal, last && patient ? undefined : MAX_WAIT_WITH_BACKUP_MS);
    } catch (e) {
      if (last || !(e instanceof ServiceError) || e.code !== 'groq_rate') throw e;
      console.warn(`[groq] ${model} is at its rate limit, using ${models[i + 1]}`);
    }
  }
}

/** One complete answer, for search and pictures of the screen. */
export async function completeOnce(models: string[], body: object, signal: AbortSignal): Promise<any> {
  const res = await complete(models, { temperature: 0.3, ...body }, signal);
  return ((await res.json()) as any).choices?.[0]?.message ?? {};
}

/** Streams a reply. Calls onText per delta and returns the full text and any tool calls. */
export async function chat(messages: ChatMessage[], tools: unknown[], onText: (t: string) => void, signal: AbortSignal, models = chatModels(), patient = true) {
  const plain = messages.map((m) => 'tool_calls' in m && m.tool_calls ? { ...m, tool_calls: m.tool_calls.map(({ extra_content: _, ...c }) => c) } : m);
  const res = await complete(models, {
    messages: plain, stream: true, temperature: 0.6, max_completion_tokens: 3000, ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
  }, signal, patient);
  return readStream(res, onText);
}

/** Reads a streamed reply in the format Groq and Gemini share. */
export async function readStream(res: Response, onText: (t: string) => void) {
  let text = '';
  const calls: ToolCall[] = [];
  for await (const data of sse(res.body!)) {
    if (data === '[DONE]') break;
    const event = JSON.parse(data);
    if (event.error) {
      console.error('[chat] stream error:', String(event.error.message ?? '').slice(0, 300));
      throw new ServiceError('groq_down', 'The AI service stopped part-way through that reply. Please try again.');
    }
    const delta = event.choices?.[0]?.delta;
    if (delta?.content) {
      text += delta.content;
      onText(delta.content);
    }
    for (const c of delta?.tool_calls ?? []) {
      const call = (calls[c.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (c.id) call.id = c.id;
      if (c.extra_content) call.extra_content = c.extra_content;
      call.function.name += c.function?.name ?? '';
      call.function.arguments += c.function?.arguments ?? '';
    }
  }
  return { text, calls: calls.filter(Boolean) };
}

async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop()!;
    for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim();
  }
}