import fs from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { WebSocketServer } from 'ws';
import { ROOT, allowedOrigins, env, missingKeys, onEnvChange } from './config.ts';
import { KINDS, Store, type Kind } from './db.ts';
import { beginConnect, disconnect, finishConnect, googleStatus } from './google.ts';
import { Session, type AudioMeta } from './session.ts';

const CONFIG_FILE = path.join(ROOT, 'interface.config.json');
const MAX_AUDIO = 2_000_000; // about a minute of 16 kHz speech

export async function createApp(store = new Store(env('DATA_DIR'))) {
  const app = Fastify({ bodyLimit: 200_000 });
  const sessions = new Set<Session>();
  const hosts = new Set(allowedOrigins().map((o) => new URL(o).host));

  // Other websites open in your browser must not be able to read or change anything here.
  app.addHook('onRequest', async (req, reply) => {
    const { origin, host } = req.headers;
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!hosts.has(host ?? '') || (origin ? !allowedOrigins().includes(origin) : !reading))
      return reply.code(403).send({ error: 'Forbidden' });
  });

  app.addHook('onSend', async (_req, reply) => { reply.header('X-Frame-Options', 'DENY'); });

  const status = () => ({
    type: 'status', missing: missingKeys(), wakeWord: env('WAKE_WORD'), language: env('STT_LANGUAGE'), userTitle: env('USER_TITLE'),
  });

  app.get('/api/interface-config', async (_req, reply) => reply.type('application/json').send(fs.readFileSync(CONFIG_FILE, 'utf8')));
  app.put('/api/interface-config', async (req, reply) => {
    const next = req.body as any;
    const current = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    for (const group of ['regions', 'live'])
      for (const name of Object.keys(current[group])) {
        const r = next?.[group]?.[name];
        if (!r || !['x', 'y', 'w', 'h'].every((k) => Number.isFinite(r[k]) && r[k] >= -5 && r[k] <= 105))
          return reply.code(400).send({ error: `Invalid region: ${name}` });
        current[group][name] = { x: r.x, y: r.y, w: r.w, h: r.h };
      }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(current, null, 2) + '\n');
    return { saved: true };
  });

  app.get('/api/data', async () => ({
    memories: store.list('memories'), notes: store.list('notes'), todos: store.todos(),
    reminders: store.reminders(), messages: store.recentMessages(100, 100_000),
  }));
  app.delete<{ Params: { kind: string; id?: string } }>('/api/data/:kind/:id?', async (req, reply) => {
    const kind = req.params.kind as Kind;
    if (!KINDS.includes(kind)) return reply.code(404).send({ error: 'Unknown list' });
    if (!req.params.id) return { removed: store.clear(kind) };
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(400).send({ error: 'Invalid id' });
    return { removed: Number(store.remove(kind, id)) };
  });

  app.get('/api/google', async () => googleStatus());
  app.post('/api/google/connect', async (_req, reply) => {
    try { return { url: beginConnect() }; } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
  });
  app.delete('/api/google', async () => ({ revoked: await disconnect() }));
  // Google sends the browser back here. The one-time state value proves this sign-in was started by you.
  app.get<{ Querystring: Record<string, string> }>('/api/google/callback', async (req, reply) => {
    let message = 'Google is connected. You can close this tab and return to JARVIS.';
    try { await finishConnect(req.query); } catch (e) {
      message = e instanceof Error ? e.message : 'The sign-in failed.';
      reply.code(400);
    }
    const safe = message.replace(/[<>&]/g, '');
    return reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').type('text/html; charset=utf-8')
      .send(`<!doctype html><title>JARVIS</title><body style="background:#000;color:#f6e829;font:20px Bahnschrift,sans-serif;display:grid;place-items:center;height:90vh"><p>${safe}</p>`);
  });

  const dist = path.join(ROOT, 'dist');
  if (fs.existsSync(dist)) await app.register(fastifyStatic, { root: dist });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_AUDIO });
  app.server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || !hosts.has(req.headers.host ?? '') || !allowedOrigins().includes(req.headers.origin ?? '')) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const session = new Session(ws, store);
      sessions.add(session);
      session.send(status());
      let meta: AudioMeta | null = null;
      let alive = true;
      const beat = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        ws.ping();
      }, 20_000);
      ws.on('pong', () => { alive = true; });
      ws.on('error', () => {});
      ws.on('close', () => { clearInterval(beat); session.close(); sessions.delete(session); });
      ws.on('message', (data: Buffer, binary) => {
        session.lastSeen = Date.now();
        if (binary) {
          if (meta?.type === 'image') session.captured(data);
          else if (meta) void session.handleAudio(data, meta);
          meta = null;
          return;
        }
        let msg: any;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        switch (msg?.type) {
          case 'audio': case 'image': meta = msg; break;
          case 'capture_declined': session.captured(null); break;
          case 'permission': void session.answer(Number(msg.id), msg.allowed === true); break;
          case 'build_answer': session.answerBuild(Number(msg.id), msg.allowed === true); break;
          case 'build_stop': session.stopBuild(); break;
          case 'text': {
            const text = String(msg.text ?? '').trim().slice(0, 4000);
            if (text) void session.handleText(text);
            break;
          }
          case 'interrupt': session.interrupt(Number(msg.turn), String(msg.heard ?? '').slice(0, 8000)); break;
          case 'greet': void session.greet(); break;
          case 'client_state': session.ready = true; session.busy = !!msg.busy; break;
          case 'timing': console.log(`[timing] turn ${Number(msg.turn)}: ${Number(msg.ms)} ms from end of speech to first sound`); break;
        }
      });
    });
  });

  onEnvChange(() => sessions.forEach((s) => s.send(status())));

  // Due reminders wait for a connected, unoccupied browser, so none is announced to an empty room.
  const ticker = setInterval(() => {
    const due = store.dueReminders();
    if (!due.length) return;
    const target = [...sessions].filter((s) => s.ready).sort((a, b) => b.lastSeen - a.lastSeen)[0];
    if (!target || target.busy || target.active) return;
    due.forEach((r) => store.markFired(r.id));
    void target.announce(due);
  }, 1000);
  app.addHook('onClose', async () => {
    clearInterval(ticker);
    wss.clients.forEach((c) => c.terminate());
  });
  return app;
}
