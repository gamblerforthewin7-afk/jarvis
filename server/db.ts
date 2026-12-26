import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface Row { id: number; text: string; created_at: number }
export interface Todo extends Row { done: number }
export interface Reminder extends Row { kind: 'timer' | 'reminder'; due_at: number; fired: number }
export interface Message { id: number; role: 'user' | 'assistant'; content: string; created_at: number; /** 1 when it may repeat an email, event, screen or program list. */ private: number }

export const KINDS = ['memories', 'notes', 'todos', 'reminders', 'messages'] as const;
export type Kind = (typeof KINDS)[number];

const STOP = new Set('the a an and or of to in is are was my me i you it for on at what do does did how can that this with have has'.split(' '));
const keywords = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !STOP.has(w));

export class Store {
  readonly db: DatabaseSync;

  constructor(dir: string) {
    if (dir !== ':memory:') fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dir === ':memory:' ? dir : path.join(dir, 'jarvis.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memories (id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY, text TEXT NOT NULL, kind TEXT NOT NULL, due_at INTEGER NOT NULL, fired INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    `);
    // Messages from before this column existed are treated as private, because nobody checked them.
    if (!this.all<{ name: string }>('PRAGMA table_info(messages)').some((c) => c.name === 'private'))
      this.db.exec('ALTER TABLE messages ADD COLUMN private INTEGER NOT NULL DEFAULT 0; UPDATE messages SET private = 1;');
  }

  private all<T>(sql: string, ...args: (string | number)[]) {
    return this.db.prepare(sql).all(...args) as unknown as T[];
  }
  private insert(sql: string, ...args: (string | number)[]) {
    return Number(this.db.prepare(sql).run(...args).lastInsertRowid);
  }

  addMessage(role: Message['role'], content: string, isPrivate = false) {
    return this.insert('INSERT INTO messages (role, content, created_at, private) VALUES (?, ?, ?, ?)', role, content, Date.now(), Number(isPrivate));
  }
  markPrivate(id: number) {
    this.db.prepare('UPDATE messages SET private = 1 WHERE id = ?').run(id);
  }
  updateMessage(id: number, content: string) {
    this.db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, id);
  }
  /** Latest messages, oldest first, within a character budget (Groq's free tier is tight on tokens). */
  recentMessages(limit = 20, maxChars = 8000): Message[] {
    const out: Message[] = [];
    let used = 0;
    for (const m of this.all<Message>('SELECT * FROM messages ORDER BY id DESC LIMIT ?', limit)) {
      used += m.content.length;
      if (used > maxChars && out.length) break;
      out.unshift(m);
    }
    return out;
  }

  add(kind: 'notes' | 'todos' | 'memories', text: string) {
    return this.insert(`INSERT INTO ${kind} (text, created_at) VALUES (?, ?)`, text, Date.now());
  }
  list(kind: 'notes' | 'memories'): Row[] {
    return this.all<Row>(`SELECT * FROM ${kind} ORDER BY id DESC LIMIT 200`);
  }
  todos(): Todo[] {
    return this.all<Todo>('SELECT * FROM todos ORDER BY done, id LIMIT 200');
  }
  completeTodo(id: number) {
    return this.db.prepare('UPDATE todos SET done = 1 WHERE id = ?').run(id).changes > 0;
  }

  addReminder(kind: Reminder['kind'], text: string, dueAt: number) {
    return this.insert('INSERT INTO reminders (text, kind, due_at, created_at) VALUES (?, ?, ?, ?)', text, kind, dueAt, Date.now());
  }
  reminders(): Reminder[] {
    return this.all<Reminder>('SELECT * FROM reminders WHERE fired = 0 ORDER BY due_at');
  }
  dueReminders(now = Date.now()): Reminder[] {
    return this.all<Reminder>('SELECT * FROM reminders WHERE fired = 0 AND due_at <= ? ORDER BY due_at LIMIT 5', now);
  }
  markFired(id: number) {
    this.db.prepare('UPDATE reminders SET fired = 1 WHERE id = ?').run(id);
  }

  has(kind: Kind, id: number) {
    return this.all(`SELECT id FROM ${kind} WHERE id = ?`, id).length > 0;
  }
  remove(kind: Kind, id: number) {
    return this.db.prepare(`DELETE FROM ${kind} WHERE id = ?`).run(id).changes > 0;
  }
  clear(kind: Kind) {
    return Number(this.db.prepare(`DELETE FROM ${kind}`).run().changes);
  }

  /** All memories when there are few; otherwise the best keyword matches, then the newest. */
  relevantMemories(query: string, limit = 12): Row[] {
    const rows = this.list('memories');
    if (rows.length <= limit) return rows;
    const q = new Set(keywords(query));
    return rows
      .map((row) => ({ row, score: keywords(row.text).filter((w) => q.has(w)).length }))
      .sort((a, b) => b.score - a.score || b.row.id - a.row.id)
      .slice(0, limit)
      .map((x) => x.row);
  }
}