import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { ROOT, env, reportMissing, watchEnv } from './config.ts';

if (!fs.existsSync(path.join(ROOT, 'dist'))) {
  console.error('Nothing is built yet. Run "npm run build" first, or use "npm run dev".');
  process.exit(1);
}
const app = await createApp();
await app.listen({ host: '127.0.0.1', port: Number(env('JARVIS_PORT')) });
console.log(`\n  J.A.R.V.I.S. is online at http://localhost:${env('JARVIS_PORT')}`);
reportMissing();
watchEnv();
