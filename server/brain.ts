import { env } from './config.ts';
import { ServiceError } from './errors.ts';
import { askGemini, geminiReady } from './gemini.ts';
import { chat as askGroq, chatModels, type ChatMessage } from './groq.ts';

export type Brain = 'gemini' | 'groq';
export interface Route {
  first: Brain;
  /** True when the conversation holds something private, which must stay with Groq. */
  groqOnly: boolean;
  onNotice(e: ServiceError): void;
}

/** Longer written work, where Gemini's slower start matters least. */
const WRITTEN = /\b(?:explain|summar\w+|guide|essay|article|story|poem|compar\w+|on the display|in (?:more )?detail|teach|tutorial|step[- ]by[- ]step|brainstorm|ideas|recipe|draft|documentation|pros and cons|plan (?:a|an|my|for|the)|history of|how (?:do|does|did) .+ work|code|script)\b/i;

/** Who should answer first. BRAIN=split shares the work; "groq" or "gemini" always puts that one first. */
export function firstChoice(text: string): Brain {
  const setting = env('BRAIN');
  if (setting === 'groq' || setting === 'gemini') return setting;
  return WRITTEN.test(text) ? 'gemini' : 'groq';
}

/** Asks the first choice, and the other one if that cannot answer. */
export async function chat(messages: ChatMessage[], tools: unknown[], onText: (t: string) => void, signal: AbortSignal, route: Route) {
  let spoken = false;
  const hear = (t: string) => { spoken = true; onText(t); };
  const gemini = !route.groqOnly && geminiReady();
  if (gemini && route.first === 'groq') {
    try {
      // Only Groq's main model: its others keep their allowance for private things, search and the screen.
      return { ...(await askGroq(messages, tools, hear, signal, chatModels().slice(0, 1), false)), by: 'groq' as const };
    } catch (e) {
      if (signal.aborted || spoken || !(e instanceof ServiceError) || !['groq_rate', 'groq_down'].includes(e.code)) throw e;
      console.warn('[brain] Groq is unavailable or at its limit, using Gemini');
    }
  }
  if (gemini) {
    try {
      const reply = await askGemini(messages, tools, hear, signal);
      if (reply.text || reply.calls.length) return { ...reply, by: 'gemini' as const };
      console.warn('[gemini] empty reply, using Groq');
    } catch (e) {
      if (signal.aborted || spoken || !(e instanceof ServiceError)) throw e;
      console.warn(`[gemini] ${e.message}`);
      if (e.code === 'gemini_key') route.onNotice(e);
    }
  }
  return { ...(await askGroq(messages, tools, onText, signal)), by: 'groq' as const };
}
