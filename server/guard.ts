import fs from 'node:fs';
import path from 'node:path';
import { env } from './config.ts';
import { ToolError } from './tools/types.ts';

/** The rules every build must obey. They are plain code, so nothing Claude or JARVIS says can talk its way past them. */

export const MAX_FILE = 200_000;
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;
/** Keys, sign-ins, and folders that can change how other programs behave. */
const OFF_LIMITS = /^(?:\.env.*|\.git|\.claude|\.mcp\.json|\.npmrc|\.ssh|\.vscode|\.idea|node_modules|id_(?:rsa|dsa|ecdsa|ed25519).*|.*\.(?:pem|key|pfx|p12))$/i;

export const buildsDir = () => path.resolve(env('BUILD_DIR'));

/** Turns a spoken name such as "Coffee Timer" into a safe folder name. */
export function projectName(input: string): string {
  const name = input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  if (!name || RESERVED.test(name)) throw new ToolError('That cannot be used as a project name. Ask the user for a short, simple name.');
  return name;
}

const within = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** Returns the path relative to the project, or throws with the reason it is refused. */
export function insideProject(root: string, file: string): string {
  if (!file || file.includes('\0') || /^[\\/]{2}/.test(file)) throw new ToolError('That is not an ordinary file path.');
  const target = path.resolve(root, file);
  if (!within(root, target)) throw new ToolError('Only files inside the project folder may be used.');
  const rel = path.relative(root, target);
  const real = realPath(target);
  // A link inside the project must not lead out of it.
  if (!within(fs.realpathSync.native(root), real)) throw new ToolError('That path leads outside the project folder.');
  for (const part of [...rel.split(path.sep), ...path.relative(fs.realpathSync.native(root), real).split(path.sep)]) {
    // Windows ignores trailing dots and spaces, and a colon addresses hidden data attached to a file.
    if (/[:*?"<>|]/.test(part) || /[. ]$/.test(part)) throw new ToolError('That file name is not allowed.');
    if (OFF_LIMITS.test(part)) throw new ToolError(`${part} is off limits: it can hold keys or change how other programs behave.`);
  }
  return rel.split(path.sep).join('/');
}

/** The true location, following links, even when the last parts do not exist yet. */
function realPath(target: string): string {
  const missing: string[] = [];
  for (let at = target; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...missing);
    } catch (e) {
      // A link to nowhere, or a folder that cannot be read, is refused rather than guessed at.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || fs.lstatSync(at, { throwIfNoEntry: false }) || path.dirname(at) === at)
        throw new ToolError('That path cannot be checked.');
      missing.unshift(path.basename(at));
    }
  }
}

/** Creates the project folder if needed and returns its true location. */
export function openProject(name: string): string {
  const base = buildsDir();
  fs.mkdirSync(base, { recursive: true });
  const root = path.join(base, name);
  fs.mkdirSync(root, { recursive: true });
  const real = fs.realpathSync.native(root);
  if (path.relative(path.join(fs.realpathSync.native(base), name), real)) throw new ToolError('That project folder is a link to somewhere else, so it will not be used.');
  return real;
}

/** Throws unless this tool call obeys the rules. Anything not listed here is refused. */
export function checkCall(root: string, tool: string, input: Record<string, unknown>): 'read' | 'write' {
  const str = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '');
  switch (tool) {
    case 'Read':
      insideProject(root, str('file_path'));
      return 'read';
    case 'Glob':
      if (str('path')) insideProject(root, str('path'));
      if (/\.\.|^[\\/~]|:/.test(str('pattern'))) throw new ToolError('Search only inside the project folder.');
      return 'read';
    case 'Write':
    case 'Edit':
      if (!insideProject(root, str('file_path'))) throw new ToolError('A file name is needed.');
      if (str('content').length + str('new_string').length > MAX_FILE) throw new ToolError('That is too large to review. Use smaller files.');
      return 'write';
    default:
      throw new ToolError(`${tool} is not allowed here. Only reading, creating and editing files in the project is.`);
  }
}

export interface DiffLine { mark: ' ' | '-' | '+'; text: string }

/** What would change, with a little unchanged text around it. */
export function diff(before: string, after: string): DiffLine[] {
  const lines = (s: string) => (s ? s.split(/\r?\n/) : []);
  const a = lines(before);
  const b = lines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const mark = (m: DiffLine['mark'], part: string[]) => part.map((text) => ({ mark: m, text }));
  return [
    ...mark(' ', a.slice(Math.max(0, head - 3), head)),
    ...mark('-', a.slice(head, a.length - tail)),
    ...mark('+', b.slice(head, b.length - tail)),
    ...mark(' ', a.slice(a.length - tail, a.length - tail + 3)),
  ];
}

export interface Change { file: string; action: 'create' | 'update'; lines: DiffLine[] }

/** Describes exactly what a Write or Edit would do, for the user to review. */
export function describeChange(root: string, tool: string, input: Record<string, unknown>): Change {
  const file = insideProject(root, String(input.file_path));
  const full = path.join(root, file);
  const exists = fs.existsSync(full);
  const before = exists ? fs.readFileSync(full, 'utf8') : '';
  if (tool === 'Write') return { file, action: exists ? 'update' : 'create', lines: diff(before, String(input.content ?? '')) };
  const from = String(input.old_string ?? '');
  const to = String(input.new_string ?? '');
  const text = before.replaceAll('\r\n', '\n');
  // If the text cannot be found exactly, show what was asked for instead of guessing where it belongs.
  if (!from || !text.includes(from)) return { file, action: exists ? 'update' : 'create', lines: diff(from, to) };
  return { file, action: 'update', lines: diff(text, input.replace_all ? text.split(from).join(to) : text.replace(from, () => to)) };
}
