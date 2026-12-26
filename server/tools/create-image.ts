import { env } from '../config.ts';
import { ToolError, defineTool, text } from './types.ts';

export default defineTool({
  name: 'create_image',
  description: 'Create a picture with AI and show it on the display.',
  region: 'globe',
  when: /picture|image|draw|paint|illustrat|photo|logo|wallpaper|poster|\bart\b|artwork|sketch|generate|visuali[sz]e/i,
  guarded: (args, source) => (source === 'private' ? `send this picture description to Cloudflare: "${String(args.prompt ?? '')}"` : ''),
  properties: { prompt: { type: 'string', description: 'Vivid, detailed description: subject, style, light, composition', maxLength: 1500 } },
  required: ['prompt'],
  async run(args, { signal, show, finish }) {
    const account = env('CLOUDFLARE_ACCOUNT_ID');
    const token = env('CLOUDFLARE_API_TOKEN');
    if (!account || !token) throw new ToolError('Pictures are not set up yet. CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are missing from the .env file; the README explains how to get them free.');
    if (!/^[a-f\d]{32}$/i.test(account)) throw new ToolError('CLOUDFLARE_ACCOUNT_ID does not look right. It is 32 letters and digits.');
    const prompt = text(args, 'prompt');
    let res: Response;
    try {
      res = await fetch(`${env('CLOUDFLARE_BASE_URL')}/accounts/${account}/ai/run/@cf/black-forest-labs/flux-1-schnell`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, steps: 6 }), signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new ToolError('The picture service could not be reached.');
    }
    const data = (await res.json().catch(() => ({}))) as { result?: { image?: string }; errors?: { message?: string }[] };
    if (!res.ok || !data.result?.image) {
      console.error(`[image] HTTP ${res.status}: ${String(data.errors?.[0]?.message ?? '').slice(0, 200)}`);
      if (res.status === 401 || res.status === 403) throw new ToolError('Cloudflare rejected CLOUDFLARE_API_TOKEN, or it lacks the Workers AI permission.');
      if (res.status === 429) throw new ToolError("Today's free picture allowance has been used, or pictures were requested too quickly.");
      throw new ToolError('The picture could not be created. A different description may work.');
    }
    show({ kind: 'image', title: prompt.slice(0, 80), src: `data:image/jpeg;base64,${data.result.image}`, prompt });
    finish(`Your picture is on the display, ${env('USER_TITLE')}.`);
    return { created: true, shown_on_display: true };
  },
});
