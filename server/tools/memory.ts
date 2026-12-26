import { ToolError, defineTool, id, text } from './types.ts';

export default defineTool({
  name: 'memory',
  description: 'Lasting facts about the user. Remember when asked, or when they state a lasting preference. Never store passwords or keys.',
  region: 'chatPanel',
  guarded: (args) => (args.action === 'remember' ? `remember "${String(args.text ?? '')}"` : ''),
  properties: {
    action: { type: 'string', enum: ['remember', 'recall', 'forget'] },
    text: { type: 'string', description: 'The fact to remember, or what to recall', maxLength: 500 },
    id: { type: 'integer' },
    all: { type: 'boolean', description: 'With forget: erase every memory' },
  },
  required: ['action'],
  confirm: (args, { store }) => {
    if (args.action !== 'forget') return null;
    const all = store.list('memories');
    if (args.all) return `all ${all.length} memories`;
    const m = all.find((x) => x.id === id(args));
    if (!m) throw new ToolError('There is no memory with that id. Recall first to find it.');
    return `the memory "${m.text}"`;
  },
  run(args, { store }) {
    if (args.action === 'remember') {
      const fact = text(args);
      const same = store.list('memories').find((m) => m.text.toLowerCase() === fact.toLowerCase());
      return { id: same?.id ?? store.add('memories', fact), saved: true };
    }
    if (args.action === 'forget') return { forgotten: args.all ? store.clear('memories') : store.remove('memories', id(args)) };
    return store.relevantMemories(String(args.text ?? ''), 25).map((m) => ({ id: m.id, text: m.text }));
  },
});
