import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

export const ROOT = path.resolve(import.meta.dirname, '..');
const ENV_FILE = path.join(ROOT, '.env');

const DEFAULTS: Record<string, string> = {
  BRAIN: 'split',
  GEMINI_MODEL: 'gemini-3.5-flash-lite',
  GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai',
  GROQ_LLM_MODEL: 'openai/gpt-oss-120b',
  GROQ_BACKUP_MODEL: 'openai/gpt-oss-20b,qwen/qwen3.8-27b',
  GROQ_VISION_MODEL: 'qwen/qwen3.8-27b',
  CLOUDFLARE_BASE_URL: 'https://api.cloudflare.com/client/v4',
  GOOGLE_AUTH_URL: 'https://accounts.google.com/o/oauth2/v2/auth',
  GOOGLE_TOKEN_URL: 'https://oauth2.googleapis.com/token',
  GOOGLE_REVOKE_URL: 'https://oauth2.googleapis.com/revoke',
  GOOGLE_GMAIL_URL: 'https://gmail.googleapis.com/gmail/v1',
  GOOGLE_CALENDAR_URL: 'https://www.googleapis.com/calendar/v3',
  GROQ_STT_MODEL: 'whisper-large-v3-turbo',
  FISH_TTS_MODEL: 's2.1-pro-free',
  CLAUDE_MODEL: 'claude-opus-5-6',
  BUILD_BUDGET_USD: '2',
  BUILD_DIR: path.join(ROOT, 'projects'),
  USER_TITLE: 'sir',
  STT_LANGUAGE: 'en',
  WAKE_WORD: 'auto',
  GROQ_BASE_URL: 'https://api.groq.com/openai/v1',
  FISH_BASE_URL: 'https://api.fish.audio',
  DATA_DIR: path.join(ROOT, 'data'),
  JARVIS_PORT: '8787',
  JARVIS_WEB_PORT: '5173',
};

let fromFile: Record<string, string | undefined> = {};
const listeners = new Set<() => void>();

function load() {
  try {
    fromFile = process.env.JARVIS_IGNORE_ENV_FILE ? {} : parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
  } catch {
    fromFile = {};
  }
}
load();

/** Real environment variables win over .env, which wins over the defaults. */
export const env = (name: string): string =>
  (process.env[name] || fromFile[name] || DEFAULTS[name] || '').trim();

export const REQUIRED = ['GROQ_API_KEY', 'FISH_API_KEY', 'FISH_VOICE_MODEL_ID'] as const;
export const missingKeys = (): string[] => REQUIRED.filter((k) => !env(k));

/** Saving .env applies at once, so adding a key never needs a restart. */
export function watchEnv() {
  fs.watchFile(ENV_FILE, { interval: 1000 }, () => {
    load();
    console.log('[config] .env reloaded');
    reportMissing();
    listeners.forEach((fn) => fn());
  });
}
export const onEnvChange = (fn: () => void) => void listeners.add(fn);

export function reportMissing() {
  const missing = missingKeys();
  if (!missing.length) return console.log('[config] All required keys are present.');
  console.log(`\n  JARVIS is missing: ${missing.join(', ')}`);
  console.log(`  Add ${missing.length > 1 ? 'them' : 'it'} to ${ENV_FILE} and save. No restart needed.\n`);
}

export const allowedOrigins = () =>
  [env('JARVIS_PORT'), env('JARVIS_WEB_PORT')].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]);