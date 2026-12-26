import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import WebSocket from 'ws';
import { Store } from '../server/db.ts';
import { startMocks } from './mock-providers.ts';

/** These run the real Claude Code program against a local stand-in for Anthropic. */
const PORT = '8798';
let mocks: Awaited<ReturnType<typeof startMocks>>;
let app: Awaited<ReturnType<(typeof import('../server/app.ts'))['createApp']>>;
let ws: WebSocket;
let log: any[] = [];
const file = (name = 'index.html') => path.join(process.env.BUILD_DIR!, 'test-page', name);
const send = (msg: object) => ws.send(JSON.stringify(msg));

async function until(find: (m: any) => boolean, ms = 20_000): Promise<any> {
  const end = Date.now() + ms;
  for (;;) {
    const hit = log.find(find);
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`Timed out. Saw: ${JSON.stringify(log.filter((m) => m.type !== 'sentence_end').slice(-8))}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const request = async (id: number) => (await until((m) => m.type === 'build' && m.state?.request?.id === id)).state.request;
const finished = async () => (await until((m) => m.type === 'panel')).panel;
async function begin() {
  mocks.state.claudeRequests = [];
  send({ type: 'text', text: 'build me a page' });
  const { request: r } = await until((m) => m.type === 'permission' && m.request);
  assert.match(r.what, /project "test-page"/);
  assert.match(r.note, /Make a small web page/);
  assert.equal(mocks.state.claudeRequests.length, 0, 'nothing is sent before you agree to start');
  send({ type: 'permission', id: r.id, allowed: true });
}

before(async () => {
  mocks = await startMocks();
  Object.assign(process.env, { JARVIS_PORT: PORT, JARVIS_WEB_PORT: PORT });
  const { createApp } = await import('../server/app.ts');
  app = await createApp(new Store(':memory:'));
  await app.listen({ host: '127.0.0.1', port: Number(PORT) });
  await connect();
});
async function connect() {
  ws = new WebSocket(`ws://localhost:${PORT}/ws`, { origin: `http://localhost:${PORT}` });
  ws.on('message', (d: Buffer, binary) => { if (!binary) log.push(JSON.parse(d.toString())); });
  await new Promise((res, rej) => ws.once('open', res).once('error', rej));
}
afterEach(async () => {
  process.env.ANTHROPIC_API_KEY = 'test-claude';
  if (!ws) return;
  ws.terminate();
  await new Promise((r) => setTimeout(r, 1500));
  log = [];
  mocks.state.claudeRequests = [];
  // Not the Sync version: Claude Code is still closing, and that needs this process to keep running.
  await fs.promises.rm(path.dirname(file()), { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
  await connect();
});
after(async () => { ws.terminate(); await app.close(); mocks.close(); });

const steps = (...s: { name: string; input: object }[]) => { mocks.state.claudeSteps = s; };
const write = (file_path: string, content = 'hello') => ({ name: 'Write', input: { file_path, content } });

test('each file waits for the button: creating, then changing', async () => {
  steps(write('index.html', 'one\ntwo\n'), { name: 'Edit', input: { file_path: 'index.html', old_string: 'two', new_string: 'three' } });
  await begin();
  const first = await request(1);
  assert.deepEqual([first.file, first.action], ['index.html', 'create']);
  send({ type: 'text', text: 'yes, go ahead' });
  send({ type: 'build_answer', id: 99, allowed: true });
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(!fs.existsSync(file()), 'neither speech nor an answer to something else approves it');
  send({ type: 'build_answer', id: 1, allowed: true });
  const second = await request(2);
  assert.equal(second.action, 'update');
  assert.deepEqual(second.lines.map((l: any) => l.mark + l.text), [' one', '-two', '+three', ' ']);
  assert.equal(fs.readFileSync(file(), 'utf8'), 'one\ntwo\n');
  send({ type: 'build_answer', id: 2, allowed: true });
  const panel = await finished();
  assert.equal(panel.title, 'Built: test-page');
  assert.equal(fs.readFileSync(file(), 'utf8'), 'one\nthree\n');
  const offered = mocks.state.claudeRequests[0].tools.map((t: any) => t.name);
  assert.ok(offered.includes('Write') && !offered.some((n: string) => /bash|shell|web|agent|task|mcp/i.test(n)), 'Claude is not even offered commands or the web');
});

test('a refused file is not written, and Claude is told', async () => {
  steps(write('index.html'));
  await begin();
  await request(1);
  send({ type: 'build_answer', id: 1, allowed: false });
  assert.match((await finished()).markdown, /No files were created or changed[^]*refused: 1/);
  assert.ok(!fs.existsSync(file()));
  assert.match(JSON.stringify(mocks.state.claudeRequests.at(-1).messages), /user refused this change/);
});

test('forbidden calls are refused without asking', async () => {
  const outside = path.join(process.env.BUILD_DIR!, 'escaped.txt');
  steps(write(outside), write('../escaped.txt'), write('.env', 'KEY=1'), { name: 'Read', input: { file_path: path.resolve('package.json') } }, { name: 'Bash', input: { command: 'echo hi > ran.txt' } }, { name: 'PowerShell', input: { command: 'echo hi > ran.txt' } });
  await begin();
  await finished();
  assert.ok(!log.some((m) => m.type === 'build' && m.state?.request), 'you are not bothered with them');
  assert.ok(!fs.existsSync(outside) && !fs.existsSync(file('.env')) && !fs.existsSync(file('ran.txt')));
  assert.ok(!JSON.stringify(mocks.state.claudeRequests).includes('fastify/static'), 'the file outside was not read');
});

test('stopping, or closing the page, ends the build and writes nothing more', async () => {
  steps(write('index.html'));
  await begin();
  await request(1);
  send({ type: 'build_stop' });
  await until((m) => m.type === 'build' && m.state === null);
  assert.ok(!fs.existsSync(file()));
  log = [];
  await begin();
  await request(1);
  ws.terminate();
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!fs.existsSync(file()));
});

test('a missing or wrong key is explained, never shown', async () => {
  process.env.ANTHROPIC_API_KEY = '';
  send({ type: 'text', text: 'build me a page' });
  await until((m) => m.type === 'turn_end');
  assert.ok(!log.some((m) => m.type === 'permission' && m.request));
  process.env.ANTHROPIC_API_KEY = 'secret-wrong';
  log = [];
  await begin();
  assert.match((await finished()).markdown, /ANTHROPIC_API_KEY/);
  assert.ok(!JSON.stringify(log).includes('secret-wrong'));
});
