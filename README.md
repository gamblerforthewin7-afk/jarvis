# J.A.R.V.I.S.

A real-time voice assistant. Your image is the interface; the animations are light added on top of it.

## Setup

1. Install [Node.js](https://nodejs.org) 24 or newer, then run `npm install` in this folder.
2. Put your keys in `.env` (copy `.env.example` if it does not exist):

   | Variable | Where to get it |
   |---|---|
   | `GROQ_API_KEY` | https://console.groq.com/keys |
   | `FISH_API_KEY` | https://fish.audio/app/api-keys |
   | `FISH_VOICE_MODEL_ID` | Open the voice on fish.audio. It is the last part of the address: `fish.audio/m/<this>` |

   Optional: `GEMINI_API_KEY` from https://aistudio.google.com/apikey shares the work between Gemini and Groq.

3. Test them with `npm run check-keys`. This names any key that fails and never prints one.
4. Run `npm run dev` and open http://localhost:5173 in Chrome or Edge.

If PowerShell says scripts are disabled, type `npm.cmd` in place of `npm`.
Saving `.env` takes effect at once; no restart is needed. Keys stay on the server and never reach the browser.

## Using it

- **Talk**: click the core, hold Space, or say "Jarvis". After a reply it keeps listening for 8 seconds.
- **Interrupt**: start speaking, click the core, or press Escape.
- **Type**: use the prompt in the left panel.
- **Display**: explanations, search results, pictures and Task Manager appear on the right. The Display button brings the last one back.
- **Archive** (button, or click the globe): view and erase memories, notes, to-dos, reminders and history.
- **Mute**: the Mic button, or click the waveform panel.

## Permission

JARVIS asks before he:

- reads your email or calendar, each time
- adds a calendar event, or closes a program
- starts a build with Claude Code, and again before each file is created or changed
- looks at your screen (you pick the window or screen; he gets one still picture)
- deletes anything

Say yes, or press the button. Permission covers exactly what was described, once. The server enforces this, so the AI cannot skip it. For a few requests after reading a web page, email, calendar or your screen, he also asks before opening a website or remembering something; after anything private, before searching the web or creating a picture too. That way, text written by a stranger cannot make him act.

He cannot send, change or delete email, edit or delete calendar events, or force a program to close.

## Pictures

1. Create a free account at https://dash.cloudflare.com and open **Workers AI**.
2. Choose **Use REST API**, then **Create a Workers AI API Token**, **Create API Token** and **Copy API Token**.
3. Put the token in `.env` as `CLOUDFLARE_API_TOKEN`, and the **Account ID** from the same page as `CLOUDFLARE_ACCOUNT_ID`.

Your picture descriptions are sent to Cloudflare.

## Google

1. Open https://console.cloud.google.com/auth/overview/personal and sign in. This "Personal mode" makes an app only you can use.
2. Choose **Desktop app** as the application type, accept the terms and press **Continue**.
3. Copy the **Client ID** and **Client secret** into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Google shows the secret only once.
4. In the same project, enable **Gmail API** and **Google Calendar API** at https://console.cloud.google.com/apis/library.
5. In JARVIS, open **Archive**, **Accounts**, **Connect Google**, and approve on Google's page.

The sign-in is kept in `.jarvis/google.json` in your Windows user folder, outside this project. **Disconnect Google** removes it and withdraws access.

## Building with Claude Code

Say or type, for example, "Build me a coffee timer web page". JARVIS hands the work to Claude Code, which runs in the background.

1. Create a key at https://platform.claude.com/settings/keys. It needs a Claude Console account with credit; this is billed separately from a claude.ai plan.
2. Put it in `.env` as `ANTHROPIC_API_KEY`.

Projects are saved in the `projects` folder. To change one, ask by its name: "In coffee timer, make the button green".

**What protects you**

- JARVIS asks before starting, and shows the exact task that will be sent.
- Every file Claude wants to create or change is shown first, with added and removed lines. Only the **Allow this change** button approves it. Speech cannot, and there is no "allow everything".
- Claude can read, create and edit files inside that one project folder. It cannot run commands, install packages, delete files, use the internet or touch JARVIS himself.
- `.env` files, keys, `.git`, `.claude`, `.vscode` and `node_modules` are off limits even inside the project.
- Each build stops at `BUILD_BUDGET_USD`. **Stop** at the top of the screen, or "stop the build", ends it at once. So does closing or reloading the page. Files already approved are kept.

These rules are enforced by the server (`server/guard.ts`), not by asking the AI to behave. Approved changes overwrite the old file and there is no undo, so read them first. Claude does not run what it makes, so try it yourself.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `BRAIN` | `split` | `split`: Groq handles talk and commands, Gemini handles explanations and longer writing. `groq` or `gemini` always puts that one first. Each covers for the other |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini's model, used when `GEMINI_API_KEY` is set |
| `GROQ_LLM_MODEL` | `openai/gpt-oss-120b` | Groq's main model |
| `GROQ_BACKUP_MODEL` | `openai/gpt-oss-20b,qwen/qwen3.8-27b` | Take over, in order, when the main model reaches its rate limit; `off` disables them |
| `GROQ_VISION_MODEL` | `qwen/qwen3.8-27b` | Reads a screen picture you share |
| `GROQ_STT_MODEL` | `whisper-large-v3-turbo` | Speech to text |
| `FISH_TTS_MODEL` | `s2.1-pro-free` | The speech engine, not the voice |
| `CLAUDE_MODEL` | `claude-opus-5-6` | Claude's model for building |
| `BUILD_BUDGET_USD` | `2` | Most one build may spend, in dollars. An estimate, so it can go slightly over |
| `BUILD_DIR` | `projects` in this folder | Where projects are saved (full path) |
| `USER_TITLE`, `USER_NAME` | `sir`, empty | How you are addressed |
| `STT_LANGUAGE` | `en` | Language code, or `auto` |
| `WAKE_WORD` | `auto` | See below |

The personality is in `prompts/jarvis.md`. Edits apply to the next message.

**Speech engine.** Fish Audio's live WebSocket does not accept `s2.1-pro-free` (it would silently bill a paid model instead), so that engine uses HTTP streaming. `s3-pro-free` is also free and works on the WebSocket. JARVIS picks the right route and falls back to HTTP if the WebSocket fails.

### Wake word

Only in standby, and only while the microphone is on:

- `browser`: the browser's built-in recognition listens for "Jarvis". Chrome and Edge do this by sending audio to Google or Microsoft.
- `groq`: every short burst of speech is sent to Groq to check for the name. This uses up your Groq quota.
- `auto`: `browser`, changing to `groq` if the browser cannot do it.
- `off`: nothing leaves the computer until you click the core or hold Space.

## Calibration

Press `Ctrl+Shift+D` (or open `/?calibrate`). Drag boxes to move them and corners to resize them. **Save** writes `interface.config.json`; **Export** downloads a copy. All positions are percentages of the image. Ring and line positions (`rings`, `paths`) are edited in the file.

## Adding a tool

1. Create `server/tools/my-tool.ts`:

   ```ts
   import { defineTool, text } from './types.ts';

   export default defineTool({
     name: 'my_tool',
     description: 'What it does, written for the model.',
     region: 'globe', // the part of the image that glows while it runs
     properties: { topic: { type: 'string', maxLength: 100 } },
     required: ['topic'],
     run: async (args) => ({ answer: `Something about ${text(args, 'topic')}` }),
   });
   ```

2. Import it in `server/tools/index.ts` and add it to `TOOLS`.

Arguments are validated against `properties` before `run` is called. An optional `when` pattern offers the tool only when the conversation mentions something relevant, which saves Groq quota. Throw `ToolError` for failures JARVIS should explain. Give anything destructive a `confirm` function: the server then refuses to run it until you say yes. Give anything private or that changes something a `permission` function, and mark tools that return other people's text as `untrusted`.

## Data and privacy

**Gemini and Groq.** With a Gemini key, explanations, longer writing, and anything Groq has no allowance left for go to Gemini, together with recent conversation, relevant memories and any notes or lists involved. On Google's free tier, Google may use that to improve its products and people may review it. Speech recognition, web search and screen pictures always use Groq. Email, calendar entries, screen contents and program lists are never sent to Gemini: once JARVIS reads one, that reply and the next three requests stay with Groq, and those messages are left out of anything sent to Gemini later. If you repeat private details yourself after that, they are ordinary conversation.

Everything is stored in `data/jarvis.db` on this computer. Your speech, recent conversation and relevant memories go to Groq; replies go to Fish Audio; city names go to Open-Meteo. Web searches, and any email, calendar entries or screen picture you allow him to read, go to Groq; picture descriptions go to Cloudflare. Build tasks, and the project files Claude reads, go to Anthropic. Asking about Task Manager sends the names and usage of the busiest programs to Groq. What JARVIS says about them stays in the conversation history until you erase it. The server accepts connections from this computer only.

## Development

- `npm test`: unit and integration tests, using local stand-ins for every online service
- `npm run build`, then `npm start`: production build at http://localhost:8787
- Response times for each stage are printed in the terminal as `[timing]`
