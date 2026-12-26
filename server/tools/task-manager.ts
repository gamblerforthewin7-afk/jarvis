import { busiest, closableName, closeProgram, readProcesses } from '../processes.ts';
import { defineTool, text } from './types.ts';

export default defineTool({
  name: 'task_manager',
  description: 'Analyse running programs: what uses the processor or memory, what slows the computer. Shows a table. Can ask a program to close.',
  region: 'systemPanel',
  private: true,
  when: /task manager|process|program|\bapps?\b|slow|lag|cpu|\bram\b|memory|computer|\bpc\b|laptop|running|clos(?:e|ing)|quit/i,
  properties: {
    action: { type: 'string', enum: ['analyse', 'close'] },
    sort: { type: 'string', enum: ['cpu', 'memory'] },
    name: { type: 'string', description: 'For close: exact program name from the analysis', maxLength: 80 },
  },
  required: ['action'],
  permission: (args) => (args.action === 'close'
    ? { kind: 'action', what: `close ${closableName(text(args, 'name'))}`, note: 'It is closed politely, so it can still offer to save your work.' } : null),
  async run(args, { signal, show }) {
    if (args.action === 'close') return closeProgram(closableName(text(args, 'name')), signal);
    const report = await readProcesses(signal);
    const by = args.sort === 'cpu' ? 'cpu' : 'memory';
    show({ kind: 'processes', title: 'Task Manager', ...report, rows: busiest(report.rows, by, 25), sort: by });
    const brief = (sort: 'cpu' | 'memory') => busiest(report.rows, sort, 7).map((r) => `${r.name}: ${r.cpu}% cpu, ${r.memoryMb} MB${r.canClose ? '' : ' (cannot be closed)'}`);
    return {
      cpu_percent: report.cpu, memory_used_gb: report.memoryUsedGb, memory_total_gb: report.memoryTotalGb, processes: report.total,
      most_memory: brief('memory'), most_cpu: brief('cpu'), shown_on_display: true,
    };
  },
});
