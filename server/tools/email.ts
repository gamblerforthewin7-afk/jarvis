import { google, requireGoogle } from '../google.ts';
import { ToolError, defineTool } from './types.ts';

const DEFAULT_QUERY = 'in:inbox is:unread newer_than:7d';
const header = (m: any, name: string) => String(m.payload?.headers?.find((h: any) => h.name.toLowerCase() === name)?.value ?? '');
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => entities[e]!);

/** Names of messages already listed, so the permission request can say which one it means. */
const listed = new Map<string, string>();

export function bodyText(part: any): string {
  const parts: any[] = [];
  const walk = (p: any) => { if (p) { parts.push(p); p.parts?.forEach(walk); } };
  walk(part);
  const read = (type: string) => parts.filter((p) => p.mimeType === type && p.body?.data && !p.filename)
    .map((p) => Buffer.from(p.body.data, 'base64url').toString('utf8')).join('\n');
  return (read('text/plain') || decode(read('text/html').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))).replace(/[ \t\r]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

export default defineTool({
  name: 'email',
  description: "The user's Gmail, read-only. search gives senders, subjects and previews; read opens one message by id. Cannot send.",
  region: 'globe',
  when: /e-?mails?|gmail|inbox|\bmails?\b|messages?\b|unread|wrote|sender/i,
  untrusted: 'private',
  properties: {
    action: { type: 'string', enum: ['search', 'read'] },
    query: { type: 'string', description: `Gmail search. Default: ${DEFAULT_QUERY}`, maxLength: 200 },
    id: { type: 'string', maxLength: 40 },
  },
  required: ['action'],
  permission(args) {
    requireGoogle();
    const note = 'The text goes to Groq so JARVIS can summarise it. Nothing in your mailbox is changed.';
    if (args.action === 'read') return { kind: 'private', what: 'open and read one email in full', note: `${listed.get(String(args.id)) ?? 'This message was not in a list you have seen.'} ${note}` };
    return { kind: 'private', what: `read previews of up to 8 emails matching "${args.query || DEFAULT_QUERY}"`, note };
  },
  async run(args, { signal, show }) {
    if (args.action === 'read') {
      const id = String(args.id ?? '');
      if (!/^[\w-]+$/.test(id)) throw new ToolError('Search first to find the message id.');
      const m = await google('gmail', `/users/me/messages/${id}?format=full`, signal);
      return { from: header(m, 'from'), subject: header(m, 'subject'), date: header(m, 'date'), text: bodyText(m.payload).slice(0, 4000) };
    }
    const q = String(args.query || DEFAULT_QUERY);
    const list = await google('gmail', `/users/me/messages?maxResults=8&q=${encodeURIComponent(q)}`, signal);
    const messages = await Promise.all((list.messages ?? []).map((m: any) =>
      google('gmail', `/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`, signal)));
    const found = messages.map((m) => ({ id: m.id, from: header(m, 'from'), subject: header(m, 'subject') || '(no subject)', date: header(m, 'date'), preview: decode(String(m.snippet ?? '')).slice(0, 200) }));
    if (listed.size > 200) listed.clear();
    found.forEach((f) => listed.set(f.id, `"${f.subject.slice(0, 120)}" from ${f.from.slice(0, 80)}.`));
    show({ kind: 'list', title: 'Email', items: found.map((f) => ({ title: f.subject, subtitle: `${f.from}, ${f.date}`, body: f.preview })) });
    return { found, shown_on_display: true };
  },
});
