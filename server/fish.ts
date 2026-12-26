import { decode, encode } from '@msgpack/msgpack';
import WebSocket from 'ws';
import { env, onEnvChange } from './config.ts';
import { ServiceError, isAbort } from './errors.ts';

export const SAMPLE_RATE = 24_000;
const STALL_MS = 12_000;
/** Models the live WebSocket accepts. Any other name is silently billed as s3-pro there, so those use HTTP. */
const LIVE_MODELS = new Set(['s1', 's2-pro', 's2.1-pro', 'drama-3', 's3-pro', 's3-pro-free']);
export const usesLive = () => LIVE_MODELS.has(env('FISH_TTS_MODEL'));

type OnAudio = (pcm: Buffer) => void;
const voice = () => ({
  reference_id: env('FISH_VOICE_MODEL_ID'), format: 'pcm', sample_rate: SAMPLE_RATE, latency: 'balanced',
});

function requireKeys() {
  if (!env('FISH_API_KEY')) throw new ServiceError('fish_missing', 'FISH_API_KEY is missing. Add it to the .env file and save.');
  if (!env('FISH_VOICE_MODEL_ID'))
    throw new ServiceError('fish_missing', 'FISH_VOICE_MODEL_ID is missing. Add it to the .env file and save.');
}

function toError(status: number, detail: string): ServiceError {
  if (status === 401 || status === 403)
    return new ServiceError('fish_key', 'Fish Audio rejected FISH_API_KEY. Please check that key in the .env file.');
  if (status === 402)
    return new ServiceError('fish_credit', 'Fish Audio reports no API credit for this speech model. Set FISH_TTS_MODEL to s3-pro-free, or add credit.');
  if (/reference/i.test(detail))
    return new ServiceError('fish_voice', 'Fish Audio cannot find that voice. Please check FISH_VOICE_MODEL_ID in the .env file.');
  return new ServiceError('fish_down', status === 429 ? 'Fish Audio is busy at the moment.' : 'Fish Audio is not responding properly.');
}

/** Network chunks may end mid-sample; this passes on whole 16-bit samples only. */
function aligned(onAudio: OnAudio): OnAudio {
  let rest: Buffer = Buffer.alloc(0);
  return (chunk) => {
    const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    const even = buf.length & ~1;
    rest = Buffer.from(buf.subarray(even));
    if (even) onAudio(buf.subarray(0, even));
  };
}

async function viaHttp(text: string, onAudio: OnAudio, signal: AbortSignal) {
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(), STALL_MS);
  try {
    const res = await fetch(env('FISH_BASE_URL') + '/v1/tts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('FISH_API_KEY')}`, 'Content-Type': 'application/json', model: env('FISH_TTS_MODEL') },
      body: JSON.stringify({ text, ...voice() }),
      signal: AbortSignal.any([signal, stalled.signal]),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      console.error(`[fish] HTTP ${res.status}: ${detail}`);
      throw toError(res.status, detail);
    }
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      timer.refresh();
      onAudio(Buffer.from(chunk));
    }
  } catch (e) {
    if (signal.aborted || e instanceof ServiceError) throw e;
    throw new ServiceError('fish_down', 'I cannot reach Fish Audio.');
  } finally {
    clearTimeout(timer);
  }
}

/** One persistent live connection, reused for each sentence. */
class LiveConnection {
  private ws: WebSocket | null = null;
  private opening: Promise<WebSocket> | null = null;
  private lock: Promise<unknown> = Promise.resolve();

  open(): Promise<WebSocket> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    return (this.opening ??= new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(env('FISH_BASE_URL').replace(/^http/, 'ws') + '/v1/tts/live', {
        headers: { Authorization: `Bearer ${env('FISH_API_KEY')}`, model: env('FISH_TTS_MODEL') },
        handshakeTimeout: 5000,
      });
      ws.on('open', () => { this.ws = ws; resolve(ws); });
      ws.on('unexpected-response', (_req, res) => { reject(toError(res.statusCode ?? 0, '')); ws.terminate(); });
      ws.on('error', () => reject(new ServiceError('fish_down', 'I cannot reach Fish Audio.')));
      ws.on('close', () => { if (this.ws === ws) this.ws = null; });
    }).finally(() => { this.opening = null; }));
  }

  reset() {
    this.ws?.terminate();
    this.ws = null;
  }

  speak(text: string, onAudio: OnAudio, signal: AbortSignal): Promise<void> {
    const run = this.lock.then(() => this.session(text, onAudio, signal));
    this.lock = run.catch(() => {});
    return run;
  }

  private async session(text: string, onAudio: OnAudio, signal: AbortSignal) {
    signal.throwIfAborted();
    const ws = await this.open();
    await new Promise<void>((resolve, reject) => {
      const fail = (e: Error) => { this.reset(); done(() => reject(e)); };
      const down = () => fail(new ServiceError('fish_down', 'The Fish Audio connection dropped.'));
      const onAbort = () => fail(new DOMException('Aborted', 'AbortError'));
      const timer = setTimeout(down, STALL_MS);
      const onMessage = (raw: Buffer) => {
        const msg = decode(raw) as { event: string; audio?: Uint8Array; reason?: string; error?: string };
        if (msg.event === 'audio' && msg.audio) {
          timer.refresh();
          onAudio(Buffer.from(msg.audio));
        } else if (msg.event === 'error' || (msg.event === 'finish' && msg.reason === 'error')) {
          console.error('[fish] live error:', String(msg.error ?? '').slice(0, 300));
          fail(toError(0, msg.error ?? ''));
        } else if (msg.event === 'finish') done(resolve);
      };
      const done = (settle: () => void) => {
        clearTimeout(timer);
        ws.off('message', onMessage);
        ws.off('close', down);
        signal.removeEventListener('abort', onAbort);
        settle();
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort);
      ws.on('message', onMessage);
      ws.on('close', down);
      ws.send(encode({ event: 'start', request: { text: '', ...voice() } }));
      ws.send(encode({ event: 'text', text: text + ' ' }));
      ws.send(encode({ event: 'stop' }));
    });
  }
}

const live = new LiveConnection();
/** After a permanent failure, skip Fish for a while so every sentence does not wait for it again. */
let blocked: { until: number; error: ServiceError } | null = null;
onEnvChange(() => { live.reset(); blocked = null; });

/** Opens the live connection early, so the first sentence does not pay for the handshake. */
export function warmUp() {
  if (usesLive() && env('FISH_API_KEY')) live.open().catch(() => {});
}

/** Speaks one sentence: live WebSocket when the model allows it, then HTTP. Throws only if nothing was heard. */
export async function synthesize(text: string, onAudio: OnAudio, signal: AbortSignal): Promise<void> {
  requireKeys();
  if (blocked && Date.now() < blocked.until) throw blocked.error;
  let heard = false;
  const attempt = () => {
    const align = aligned(onAudio);
    return (pcm: Buffer) => { heard = true; align(pcm); };
  };
  try {
    if (usesLive()) {
      try {
        return await live.speak(text, attempt(), signal);
      } catch (e) {
        if (isAbort(e, signal) || heard) throw e;
        console.warn('[fish] live connection failed, using HTTP');
      }
    }
    await viaHttp(text, attempt(), signal);
    if (!heard) throw new ServiceError('fish_down', 'Fish Audio returned no sound.');
  } catch (e) {
    if (isAbort(e, signal)) throw e;
    if (e instanceof ServiceError && e.code !== 'fish_down') blocked = { until: Date.now() + 60_000, error: e };
    if (heard) return console.warn('[fish] a sentence was cut short');
    throw e;
  }
}