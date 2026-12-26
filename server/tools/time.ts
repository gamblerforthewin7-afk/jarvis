import { ToolError, defineTool } from './types.ts';

export default defineTool({
  name: 'get_time',
  description: 'Current time and date, here or in another time zone.',
  region: 'statusBar',
  properties: { timezone: { type: 'string', description: 'IANA zone, e.g. Asia/Tokyo. Omit for local time.', maxLength: 60 } },
  run({ timezone }) {
    try {
      return {
        now: new Date().toLocaleString('en-GB', {
          dateStyle: 'full', timeStyle: 'short', ...(timezone ? { timeZone: String(timezone) } : {}),
        }),
        timezone: timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    } catch {
      throw new ToolError(`"${timezone}" is not a time zone I recognise.`);
    }
  },
});
