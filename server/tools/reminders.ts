import { ToolError, defineTool, id, text, when } from './types.ts';

const MAX_AHEAD = 5 * 365 * 86_400_000;

export default defineTool({
  name: 'reminders',
  description: 'Timers and reminders, announced aloud when due. For create give either in_seconds or at.',
  region: 'statusBar',
  when: /remind|timer|alarm|minutes?\b|hours?\b|seconds?\b|\bwake\b|later|tomorrow|tonight|\bat \d|o'clock/i,
  properties: {
    action: { type: 'string', enum: ['create', 'list', 'delete'] },
    text: { type: 'string', description: 'What it is for, e.g. "the tea" or "call the bank"', maxLength: 300 },
    in_seconds: { type: 'integer', minimum: 1, description: 'Delay from now. Makes a timer.' },
    at: { type: 'string', description: 'Local date and time, YYYY-MM-DDTHH:MM', maxLength: 25 },
    id: { type: 'integer' },
  },
  required: ['action'],
  confirm: (args, { store }) => {
    if (args.action !== 'delete') return null;
    const r = store.reminders().find((x) => x.id === id(args));
    if (!r) throw new ToolError('There is no pending timer or reminder with that id.');
    return `the ${r.kind} "${r.text}" due ${when(r.due_at)}`;
  },
  run(args, { store }) {
    if (args.action === 'list')
      return store.reminders().map((r) => ({
        id: r.id, kind: r.kind, text: r.text, due: when(r.due_at), seconds_left: Math.max(0, Math.round((r.due_at - Date.now()) / 1000)),
      }));
    if (args.action === 'delete') return { deleted: store.remove('reminders', id(args)) };

    const now = Date.now();
    const isTimer = typeof args.in_seconds === 'number';
    if (!isTimer && !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(String(args.at ?? '')))
      throw new ToolError('Give in_seconds, or at as YYYY-MM-DDTHH:MM in local time.');
    const due = isTimer ? now + Number(args.in_seconds) * 1000 : new Date(String(args.at)).getTime();
    if (!Number.isFinite(due)) throw new ToolError('That is not a valid date and time.');
    if (due <= now) throw new ToolError('That time has already passed.');
    if (due > now + MAX_AHEAD) throw new ToolError('That is more than five years away.');
    const label = isTimer && !args.text ? 'timer' : text(args);
    return { id: store.addReminder(isTimer ? 'timer' : 'reminder', label, due), text: label, due: when(due) };
  },
});
