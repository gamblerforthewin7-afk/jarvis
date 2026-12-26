import type { Store } from '../db.ts';
import type { ProcessReport } from '../processes.ts';

export interface Property {
  type: 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
}
export type Args = Record<string, string | number | boolean | undefined>;
export interface Source { title: string; url: string }
/** What the display can show. */
export type Panel =
  | { kind: 'document'; title: string; markdown: string; sources?: Source[] }
  | { kind: 'image'; title: string; src: string; prompt: string }
  | { kind: 'list'; title: string; items: { title: string; subtitle: string; body: string }[] }
  | ({ kind: 'processes'; title: string; sort: 'cpu' | 'memory' } & ProcessReport);

export interface ToolContext {
  store: Store;
  signal: AbortSignal;
  /** Puts something on the display. */
  show(panel: Panel): void;
  /** Asks the user to share one still picture of a screen or window of their choice. */
  capture(): Promise<Buffer>;
  /** Work done by Claude Code, which continues in the background. */
  build: { start(project: string, task: string): void; stop(): boolean; status(): object };
  /** Says this and ends the reply, saving a second request to the model. */
  finish(line: string): void;
}

export interface Permission {
  /** private: reads something personal. action: changes something. delete: cannot be undone. */
  kind: 'private' | 'action' | 'delete';
  /** Completes "May I ...?" */
  what: string;
  note?: string;
}

export interface Tool {
  name: string;
  description: string;
  /** The region of the interface image that glows while this runs. */
  region: 'globe' | 'systemPanel' | 'chatPanel' | 'statusBar' | 'waveform';
  properties: Record<string, Property>;
  required?: string[];
  /** Return a short description of what would be lost to require the user's confirmation first. */
  confirm?(args: Args, ctx: ToolContext): string | null;
  /** Return what the user must allow before this may run. The server enforces it; the model cannot skip it. */
  permission?(args: Args, ctx: ToolContext): Permission | null;
  /** Offer this tool only when the recent conversation matches, which keeps requests small. */
  when?: RegExp;
  /** The result contains text written by strangers (web pages, emails). */
  untrusted?: 'web' | 'private';
  /** The result is personal, so it and the talk that follows must stay with Groq. Implied by untrusted: 'private'. */
  private?: boolean;
  /** Ask first if such text was read recently, so that it cannot trigger this by itself. Empty means no need. */
  guarded?(args: Args, source: 'web' | 'private'): string;
  run(args: Args, ctx: ToolContext): unknown | Promise<unknown>;
}

/** A failure JARVIS should report honestly, in his own words. */
export class ToolError extends Error {}
export const defineTool = (t: Tool) => t;

export const text = (args: Args, key = 'text') => {
  const v = String(args[key] ?? '').trim();
  if (!v) throw new ToolError(`"${key}" is required for this action.`);
  return v;
};
export const id = (args: Args) => {
  if (typeof args.id !== 'number') throw new ToolError('"id" is required. List the items first to find it.');
  return args.id;
};
export const when = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
