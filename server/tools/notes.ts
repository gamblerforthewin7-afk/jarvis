import { ToolError, defineTool, id, text } from './types.ts';

export default defineTool({
  name: 'notes',
  description: "The user's notes. List first to find an id. Use all=true with delete only to remove every note.",
  region: 'chatPanel',
  when: /note|jot|write (?:this|that|it|down)|record|\bsave\b|delete|remove|erase/i,
  properties: {
    action: { type: 'string', enum: ['add', 'list', 'delete'] },
    text: { type: 'string', maxLength: 2000 },
    id: { type: 'integer' },
    all: { type: 'boolean' },
  },
  required: ['action'],
  confirm: (args, { store }) => {
    if (args.action !== 'delete') return null;
    const notes = store.list('notes');
    if (args.all) return `all ${notes.length} notes`;
    const n = notes.find((x) => x.id === id(args));
    if (!n) throw new ToolError('There is no note with that id.');
    return `the note "${n.text}"`;
  },
  run(args, { store }) {
    if (args.action === 'add') return { id: store.add('notes', text(args)), saved: true };
    if (args.action === 'delete') return { deleted: args.all ? store.clear('notes') : store.remove('notes', id(args)) };
    return store.list('notes').slice(0, 30).map((n) => ({ id: n.id, text: n.text.slice(0, 300) }));
  },
});
