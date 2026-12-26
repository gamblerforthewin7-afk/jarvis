import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { defineTool } from './types.ts';

const cpuTimes = () => {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
};

export default defineTool({
  name: 'system_status',
  description: "This computer's real processor load, memory use and uptime.",
  region: 'systemPanel',
  when: /system|status|report|cpu|processor|\bram\b|memory|battery|disk|uptime|computer|\bpc\b|laptop|slow|diagnos/i,
  properties: {},
  async run(_args, { signal }) {
    const a = cpuTimes();
    await sleep(400, undefined, { signal });
    const b = cpuTimes();
    const gb = (n: number) => Number((n / 1024 ** 3).toFixed(1));
    const up = os.uptime();
    return {
      cpu_percent: Math.round(100 * (1 - (b.idle - a.idle) / Math.max(1, b.total - a.total))),
      cpu_threads: os.cpus().length,
      memory_percent: Math.round(100 * (1 - os.freemem() / os.totalmem())),
      memory_used_gb: gb(os.totalmem() - os.freemem()),
      memory_total_gb: gb(os.totalmem()),
      uptime: `${Math.floor(up / 86400)} days, ${Math.floor((up % 86400) / 3600)} hours, ${Math.floor((up % 3600) / 60)} minutes`,
    };
  },
});
