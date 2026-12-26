import { listProjects, requireClaude } from '../builder.ts';
import { projectName } from '../guard.ts';
import { defineTool, text } from './types.ts';

export default defineTool({
  name: 'build_project',
  description: 'Have Claude Code create or change real files on this computer: a website, app, game, script. Also lists projects, reports progress or stops the build. To change or continue a project, use build with its existing name. Not for merely showing or explaining code.',
  region: 'systemPanel',
  when: /build|creat|\bmake|cod(?:e|ing)|\bapps?\b|web ?(?:site|page)|project|program|script|\bgame|claude|stop|cancel|progress|continue|chang|\bfix|\badd\b/i,
  properties: {
    action: { type: 'string', enum: ['build', 'list', 'status', 'stop'] },
    project: { type: 'string', description: 'For build: a short name; the existing one to change a project', maxLength: 60 },
    task: { type: 'string', description: 'For build: a complete description of what is wanted, with every detail the user gave. Claude does not see this conversation.', maxLength: 4000 },
  },
  required: ['action'],
  permission(args) {
    if (args.action !== 'build') return null;
    requireClaude();
    const name = projectName(text(args, 'project'));
    return {
      kind: 'action',
      what: `have Claude ${listProjects().includes(name) ? 'change the existing' : 'start a new'} project "${name}"`,
      note: `Task sent to Anthropic: ${text(args, 'task')}\n\nThis uses your Anthropic credit. You will be asked again before each file is created or changed.`,
    };
  },
  run(args, { build }) {
    if (args.action === 'list') return { projects: listProjects() };
    if (args.action === 'status') return build.status();
    if (args.action === 'stop') return { stopped: build.stop() };
    build.start(projectName(text(args, 'project')), text(args, 'task'));
    return { started: true, note: 'It works in the background. Nothing is made yet. Each file waits for the user to press Allow on the screen; speaking cannot approve one.' };
  },
});
