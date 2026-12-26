/** Runs the full app against the stand-in services, on its own ports and with throwaway data. No keys needed. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMocks } from './mock-providers.ts';

const { state } = await startMocks();
state.secondsPerChar = 0.065;
Object.assign(process.env, {
  JARVIS_PORT: '8797', JARVIS_WEB_PORT: '5183', WAKE_WORD: 'groq', USER_NAME: 'Test',
  DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mock-')),
});
await import('../server/dev.ts');
