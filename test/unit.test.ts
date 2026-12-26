import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../server/db.ts';
import { closableName, readProcesses } from '../server/processes.ts';
import { parseInline, parseMarkdown } from '../src/markdown.ts';
import { firstChoice } from '../server/brain.ts';
import { askedToDelete, isYes } from '../server/session.ts';
import { SentenceSplitter, cleanForSpeech, isEcho, mentionsWake, stripWake } from '../server/text.ts';
import { evaluate } from '../server/tools/calculate.ts';
import { convert } from '../server/tools/convert-units.ts';
import { TOOLS, toolByName, validateArgs } from '../server/tools/index.ts';
import { safeUrl } from '../server/tools/open-website.ts';
import { downsample, encodeWav } from '../src/audio.ts';

const split = (text: string, size = 3) => {
  const s = new SentenceSplitter();
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)));
  return [...out, ...s.flush()];
};

test('sentences are split without breaking numbers, titles or initials', () => {
  assert.deepEqual(split('Always, sir. What do you need?'), ['Always, sir.', 'What do you need?']);
  assert.deepEqual(split('It is 3.5 degrees. Dr. Banner is waiting in the laboratory.'), ['It is 3.5 degrees.', 'Dr. Banner is waiting in the laboratory.']);
  assert.deepEqual(split('J.A.R.V.I.S. is online. All systems are functioning normally.').length, 2);
  for (const size of [1, 2, 7, 50]) assert.equal(split('One thing first. Then another, much longer thing follows it! Done?', size).join(' '), 'One thing first. Then another, much longer thing follows it! Done?');
  assert.ok(split('word '.repeat(200)).every((s) => s.length <= 241));
});

test('speech text loses markdown, links, code and emoji but keeps numbers', () => {
  assert.equal(cleanForSpeech('**Bold** and [a link](https://x.com), see https://a.b/c now'), 'Bold and a link, see now');
  assert.equal(cleanForSpeech('It is 21 degrees \u{1F600}\u{2600}\u{FE0F}, sir.'), 'It is 21 degrees, sir.');
  assert.equal(cleanForSpeech('Note added, sir.Anything else?'), 'Note added, sir. Anything else?');
  assert.equal(cleanForSpeech('Run ```rm -rf``` this'), 'Run this');
  assert.equal(cleanForSpeech('- first\n- second'), 'first second');
});

test('wake word and echo detection', () => {
  assert.equal(stripWake("Hey Jarvis, what's the time?"), "what's the time?");
  assert.equal(stripWake('Jarvis.'), '');
  assert.equal(stripWake('Tell me who Jarvis is'), 'Tell me who Jarvis is');
  assert.ok(mentionsWake('okay jarvis go') && !mentionsWake('travis called'));
  assert.ok(isEcho('the second half appears to rely', 'The second half appears to rely on luck.'));
  assert.ok(!isEcho('stop, tell me the weather instead', 'The second half appears to rely on luck.'));
});

test('only a clear yes counts as confirmation', () => {
  for (const s of ['Yes.', 'yes please, go ahead', 'Do it', 'Confirmed.']) assert.ok(isYes(s), s);
  for (const s of ['No', "don't do it", 'yes, actually wait', 'what is the weather', 'not sure', 'delete all my notes']) assert.ok(!isYes(s), s);
});

test('a spoken question counts only for exactly what it named', () => {
  const all = 'That would remove every note permanently, sir. Shall I proceed?';
  assert.ok(askedToDelete(all, 'all 3 notes'));
  assert.ok(!askedToDelete(all, 'all 3 memories'));
  assert.ok(!askedToDelete(all, 'the note "buy milk"'));
  assert.ok(!askedToDelete('Shall I read all your notes?', 'all 3 notes'));
  const one = 'Shall I delete the note about the garage door being open, sir?';
  assert.ok(askedToDelete(one, 'the note "the garage door is open"'));
  assert.ok(!askedToDelete(one, 'the note "call the bank tomorrow"'));
  assert.ok(!askedToDelete(one, 'all 3 notes'));
});

test('documents are read as data, and unsafe links lose their address', () => {
  const [intro, first] = parseMarkdown('Hello\n\n## One\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```\n# not a heading\n```');
  assert.equal(intro!.title, '');
  assert.deepEqual(first!.blocks.map((b) => b.kind), ['list', 'table', 'code']);
  assert.deepEqual(parseInline('**a** [b](javascript:alert) [c](https://x.org)').map((p) => p.kind), ['bold', 'text', 'text', 'text', 'link']);
});

test('Windows, security software and odd names can never be closed', () => {
  for (const name of ['explorer.exe', 'svchost', 'MsMpEng', 'lsass.exe', 'node', 'a & del', '..\\x', '*']) assert.throws(() => closableName(name));
  assert.equal(closableName('chrome.exe'), 'chrome');
});

test('running programs can be read', { skip: process.platform !== 'win32' }, async () => {
  const report = await readProcesses(AbortSignal.timeout(35_000));
  assert.ok(report.rows.length > 5 && report.rows.every((r) => r.cpu >= 0 && r.memoryMb >= 0));
  assert.ok(!report.rows.some((r) => r.canClose && r.name.toLowerCase() === 'explorer'));
});

test('talk and commands go to Groq, written work to Gemini', () => {
  for (const q of ['Good evening', 'What time is it?', 'Add milk to my list', 'Set a timer for 5 minutes', 'Yes, go ahead']) assert.equal(firstChoice(q), 'groq', q);
  for (const q of ['Explain black holes', 'Summarise the French Revolution', 'How does a heat pump work?', 'Compare tea and coffee', 'Write me a short story']) assert.equal(firstChoice(q), 'gemini', q);
});

test('calculator', () => {
  const cases: [string, number][] = [['2+3*4', 14], ['(2+3)*4', 20], ['2^3^2', 512], ['-2^2', -4], ['15% * 80', 12], ['200*10%', 20], ['17 % 5', 2], ['sqrt(2)^2', 2], ['1,234 + 1', 1235], ['0.1+0.2', 0.3], ['10 \u00f7 4', 2.5]];
  for (const [e, v] of cases) assert.equal(evaluate(e), v, e);
  for (const bad of ['', '2+', '1/0', 'process.exit()', 'constructor(1)', '2 3', '('.repeat(5000)]) assert.throws(() => evaluate(bad), Error, bad.slice(0, 20));
});

test('unit conversion', () => {
  assert.equal(convert(100, 'celsius', 'F'), 212);
  assert.equal(convert(1, 'miles', 'km'), 1.609344);
  assert.equal(convert(6, 'feet', 'centimeters'), 182.88);
  assert.equal(convert(1, 'kilograms', 'lbs'), 2.2046226);
  assert.equal(convert(36, 'km/h', 'meters per second'), 10);
  assert.throws(() => convert(1, 'kg', 'miles'));
  assert.throws(() => convert(1, 'constructor', 'km'));
});

test('tool arguments are validated', () => {
  const notes = toolByName('notes')!;
  assert.deepEqual(validateArgs(notes, '{"action":"delete","id":"3"}'), { action: 'delete', id: 3 });
  for (const bad of ['{"action":"explode"}', '{}', 'nope', '[]', '{"action":"add","extra":1}', '{"action":"delete","id":1.5}', '{"action":"list","__proto__":{"a":1}}'])
    assert.throws(() => validateArgs(notes, bad), Error, bad);
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
});

test('only web addresses can be opened', () => {
  assert.equal(safeUrl('github.com'), 'https://github.com/');
  for (const bad of ['file:///C:/Windows', 'javascript:alert(1)', 'ms-settings:privacy', 'calc', 'https://a:b@c.com']) assert.throws(() => safeUrl(bad), Error, bad);
});

test('data survives a restart, and the most relevant memories come first', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-'));
  const a = new Store(dir);
  assert.equal(a.recentMessages().length, 0);
  a.add('memories', 'Prefers Earl Grey tea');
  for (let i = 0; i < 20; i++) a.add('memories', `Unrelated fact ${i}`);
  a.addReminder('reminder', 'call home', Date.now() - 5);
  a.db.close();
  const b = new Store(dir);
  assert.equal(b.relevantMemories('which tea do I like?')[0]!.text, 'Prefers Earl Grey tea');
  assert.equal(b.dueReminders()[0]!.text, 'call home');
  b.markFired(1);
  assert.equal(b.dueReminders().length, 0);
  b.db.close();
  fs.rmSync(dir, { recursive: true });
});

test('audio is resampled and wrapped as a valid WAV', () => {
  const wav = new DataView(encodeWav(downsample(new Float32Array(48_000).fill(0.5), 48_000, 16_000), 16_000));
  assert.equal(wav.byteLength, 44 + 32_000);
  assert.equal(wav.getUint32(24, true), 16_000);
  assert.equal(wav.getInt16(44, true), 16383);
});

test('messages stored before privacy marks existed count as private', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-old-'));
  const old = new DatabaseSync(path.join(dir, 'jarvis.db'));
  old.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL); INSERT INTO messages VALUES (1, 'user', 'old', 1)");
  old.close();
  const s = new Store(dir);
  s.addMessage('user', 'new');
  assert.deepEqual(s.recentMessages().map((m) => [m.content, m.private]), [['old', 1], ['new', 0]]);
  s.db.close();
});
