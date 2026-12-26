import { google, requireGoogle } from '../google.ts';
import { ToolError, defineTool, text, when } from './types.ts';

const DAY = 86_400_000;

function start(args: { start?: unknown }): Date {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(String(args.start ?? ''))) throw new ToolError('"start" must be local time as YYYY-MM-DDTHH:MM.');
  const d = new Date(String(args.start));
  if (Number.isNaN(d.getTime())) throw new ToolError('That is not a valid date.');
  return d;
}
function range(args: { date?: unknown; days?: unknown }): [Date, Date] {
  const from = args.date ? new Date(`${args.date}T00:00`) : new Date();
  if (Number.isNaN(from.getTime())) throw new ToolError('"date" must be YYYY-MM-DD.');
  const end = new Date(from);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + Number(args.days ?? 1));
  return [from, end];
}

export default defineTool({
  name: 'calendar',
  description: "The user's Google Calendar: list events or add one. Cannot edit or delete events, or invite people.",
  region: 'statusBar',
  when: /calendar|schedule|meeting|appointment|event|agenda|\bbusy\b|\bfree\b|\bplans?\b|book|today|tomorrow|week/i,
  untrusted: 'private',
  properties: {
    action: { type: 'string', enum: ['list', 'add'] },
    date: { type: 'string', description: 'For list: first day, YYYY-MM-DD. Default today', maxLength: 10 },
    days: { type: 'integer', minimum: 1, maximum: 31 },
    title: { type: 'string', maxLength: 200 },
    start: { type: 'string', description: 'For add: local time, YYYY-MM-DDTHH:MM', maxLength: 20 },
    minutes: { type: 'integer', minimum: 5, maximum: 1440, description: 'Length, default 60' },
    location: { type: 'string', maxLength: 200 },
  },
  required: ['action'],
  permission(args) {
    requireGoogle();
    if (args.action === 'add')
      return { kind: 'action', what: `add "${text(args, 'title')}" to your calendar on ${when(start(args).getTime())}, for ${args.minutes ?? 60} minutes${args.location ? ` at ${args.location}` : ''}` };
    const [from, to] = range(args);
    const last = new Date(to.getTime() - DAY / 2);
    const day = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    return { kind: 'private', what: `read your calendar for ${day(from)}${day(last) === day(from) ? '' : ` to ${day(last)}`}`, note: 'Event names and times go to Groq so JARVIS can tell you about them.' };
  },
  async run(args, { signal, show }) {
    if (args.action === 'add') {
      const from = start(args);
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const e = await google('calendar', '/calendars/primary/events?sendUpdates=none', signal, {
        summary: text(args, 'title'), ...(args.location ? { location: args.location } : {}),
        start: { dateTime: from.toISOString(), timeZone },
        end: { dateTime: new Date(from.getTime() + Number(args.minutes ?? 60) * 60_000).toISOString(), timeZone },
      });
      return { added: true, title: e.summary, starts: when(from.getTime()) };
    }
    const [from, to] = range(args);
    const data = await google('calendar', `/calendars/primary/events?${new URLSearchParams({
      timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '30',
    })}`, signal);
    const events = (data.items ?? []).map((e: any) => ({
      title: String(e.summary ?? '(untitled)').slice(0, 200), location: e.location ? String(e.location).slice(0, 150) : undefined,
      starts: e.start?.dateTime ? when(Date.parse(e.start.dateTime)) : `${e.start?.date}, all day`,
      ends: e.end?.dateTime ? when(Date.parse(e.end.dateTime)) : undefined,
    }));
    show({ kind: 'list', title: 'Calendar', items: events.map((e: any) => ({ title: e.title, subtitle: e.starts, body: e.location ?? '' })) });
    return { events, shown_on_display: true };
  },
});
