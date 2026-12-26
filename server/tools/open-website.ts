import { spawn } from 'node:child_process';
import { ToolError, defineTool, text } from './types.ts';

/** Accepts web addresses only: no file:, javascript: or custom schemes, and no embedded credentials. */
export function safeUrl(input: string): string {
  const withScheme = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(input) ? input : `https://${input}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ToolError('That is not a valid web address.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new ToolError('I only open http and https addresses.');
  if (url.username || url.password) throw new ToolError('I will not open an address containing credentials.');
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') throw new ToolError('That is not a complete web address.');
  return url.href;
}

export default defineTool({
  name: 'open_website',
  description: "Open a web page in the user's default browser, only when they ask for it.",
  region: 'globe',
  guarded: (args) => `open ${String(args.url ?? '')}`,
  properties: { url: { type: 'string', maxLength: 500 } },
  required: ['url'],
  async run(args) {
    const url = safeUrl(text(args, 'url'));
    if (process.env.JARVIS_DRY_RUN) return { opened: url };
    // A fixed program with the address as a single argument. No shell is involved.
    const [cmd, argv]: [string, string[]] =
      process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, argv, { stdio: 'ignore', detached: true });
      child.on('error', () => reject(new ToolError('The browser could not be opened.')));
      child.on('spawn', () => { child.unref(); resolve(); });
    });
    return { opened: url };
  },
});
