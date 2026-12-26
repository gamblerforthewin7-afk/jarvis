import { env, missingKeys, reportMissing } from './config.ts';
import { synthesize } from './fish.ts';
import { askGemini } from './gemini.ts';
import { toolDefinitions } from './tools/index.ts';

/** Tests each key against the real service and names any that fails. Never prints a key. */
let failed = missingKeys().length > 0;
const report = (ok: boolean, name: string, detail: string) => {
  failed ||= !ok;
  console.log(`  ${ok ? 'OK  ' : 'FAIL'}  ${name.padEnd(22)} ${detail}`);
};
console.log('');
if (failed) reportMissing();

if (env('GROQ_API_KEY')) {
  try {
    const res = await fetch(env('GROQ_BASE_URL') + '/models', {
      headers: { Authorization: `Bearer ${env('GROQ_API_KEY')}` }, signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) report(false, 'GROQ_API_KEY', res.status === 401 ? 'Groq rejected this key.' : `Groq returned code ${res.status}.`);
    else {
      report(true, 'GROQ_API_KEY', 'accepted');
      const ids = ((await res.json()) as { data: { id: string }[] }).data.map((m) => m.id);
      for (const name of ['GROQ_LLM_MODEL', 'GROQ_STT_MODEL'])
        report(ids.includes(env(name)), name, ids.includes(env(name)) ? env(name) : `${env(name)} is not available to this account.`);
    }
  } catch {
    report(false, 'GROQ_API_KEY', 'Groq could not be reached.');
  }
}
if (env('GEMINI_API_KEY')) {
  try {
    // A real question with every tool attached, because that is how JARVIS uses it.
    const reply = await askGemini([{ role: 'user', content: 'What time is it? Use the tool.' }], toolDefinitions(), () => {}, AbortSignal.timeout(30_000));
    report(!!(reply.text || reply.calls.length), 'GEMINI_API_KEY', `accepted; answered with ${env('GEMINI_MODEL')}`);
  } catch (e) {
    report(false, 'GEMINI_API_KEY', (e as Error).message);
  }
}
if (env('FISH_API_KEY') && env('FISH_VOICE_MODEL_ID')) {
  let bytes = 0;
  try {
    await synthesize('Online.', (pcm) => { bytes += pcm.length; }, AbortSignal.timeout(30_000));
    report(bytes > 0, 'FISH_API_KEY', 'accepted');
    report(true, 'FISH_VOICE_MODEL_ID', `voice found; spoke a test word with ${env('FISH_TTS_MODEL')}`);
  } catch (e) {
    report(false, 'Fish Audio', (e as Error).message);
  }
}
console.log(failed ? '\n  Fix the items above, save .env and run this again.\n' : '\n  All keys work. Start JARVIS with: npm run dev\n');
process.exit(failed ? 1 : 0);
