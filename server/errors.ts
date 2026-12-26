export type ErrorCode =
  | 'groq_missing' | 'groq_key' | 'groq_rate' | 'groq_down'
  | 'gemini_key' | 'gemini_rate' | 'gemini_down'
  | 'fish_missing' | 'fish_key' | 'fish_credit' | 'fish_voice' | 'fish_down';

/** An error whose message is safe and useful to show to the user. */
export class ServiceError extends Error {
  constructor(public code: ErrorCode, message: string) {
    super(message);
  }
}
export const isAbort = (e: unknown, signal?: AbortSignal) => !!signal?.aborted || (e as Error)?.name === 'AbortError';