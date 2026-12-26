import { ToolError, defineTool, id, text } from './types.ts';

export default defineTool({
  name: 'todos',
  description: "The user's to-do list. List first to find an id. Use all=true with delete only to clear the list.",
  region: 'chatPanel',
  when: /to-?dos?\b|tasks?\b|\blist\b|\badd\b|done|finish|complete|shopping|chore|delete|remove/i,
  properties: {
    action: { type: 'string', enum: ['add', 'list', 'complete', 'delete'] },
    text: { type: 'string', maxLength: 500 },
    id: { type: 'integer' },
    all: { type: 'boolean' },
  },
  required: ['action'],
  confirm: (args, { store }) => {
    if (args.action !== 'delete') return null;
    const todos = store.todos();
    if (args.all) return `all ${todos.length} to-do items`;
    const t = todos.find((x) => x.id === id(args));
    if (!t) throw new ToolError('There is no to-do with that id.');
    return `the to-do "${t.text}"`;
  },
  run(args, { store }) {
    if (args.action === 'add') return { id: store.add('todos', text(args)), saved: true };
    if (args.action === 'complete') {
      if (!store.completeTodo(id(args))) throw new ToolError('There is no to-do with that id.');
      return { completed: true };
    }
    if (args.action === 'delete') return { deleted: args.all ? store.clear('todos') : store.remove('todos', id(args)) };
    return store.todos().slice(0, 40).map((t) => ({ id: t.id, text: t.text, done: !!t.done }));
  },
});
