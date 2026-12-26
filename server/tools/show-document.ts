import { defineTool, text } from './types.ts';

export default defineTool({
  name: 'show_document',
  description: 'Put a written explanation, summary, guide, comparison table or documentation on the display. Use for anything longer than a few sentences.',
  region: 'chatPanel',
  properties: {
    title: { type: 'string', maxLength: 120 },
    markdown: { type: 'string', description: 'Markdown with ## sections; tables, lists and code allowed', maxLength: 14_000 },
    say: { type: 'string', description: 'One short sentence to speak about it, in character', maxLength: 300 },
  },
  required: ['title', 'markdown', 'say'],
  run(args, { show, finish }) {
    show({ kind: 'document', title: text(args, 'title'), markdown: text(args, 'markdown') });
    finish(text(args, 'say'));
    return { shown: true };
  },
});
