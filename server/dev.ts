import { createServer } from 'vite';
import { createApp } from './app.ts';
import { ROOT, env, reportMissing, watchEnv } from './config.ts';

const app = await createApp();
await app.listen({ host: '127.0.0.1', port: Number(env('JARVIS_PORT')) });

const target = `http://127.0.0.1:${env('JARVIS_PORT')}`;
const vite = await createServer({
  root: ROOT,
  server: {
    host: '127.0.0.1', port: Number(env('JARVIS_WEB_PORT')), strictPort: true, headers: { 'X-Frame-Options': 'DENY' },
    proxy: { '/api': { target }, '/ws': { target, ws: true } },
    watch: { ignored: ['**/data/**', '**/projects/**','**/.env*', '**/interface.config.json'] },
  },
});
await vite.listen();
console.log(`\n  J.A.R.V.I.S. is online at http://localhost:${env('JARVIS_WEB_PORT')}`);
reportMissing();
watchEnv();
