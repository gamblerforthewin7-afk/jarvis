const ABBREVIATIONS = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|etc|approx|No|e\.g|i\.e|a\.m|p\.m)|\b[A-Z])\.$/;
const FIRST_MIN = 4;
const LATER_MIN = 24;
const MAX = 240;

/** Turns streamed text into complete sentences as early as it safely can. */
export class SentenceSplitter {
  private buf = '';
  private emitted = 0;

  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (let cut = this.findCut(); cut > 0; cut = this.findCut()) {
      const s = this.buf.slice(0, cut).trim();
      this.buf = this.buf.slice(cut);
      if (s) {
        out.push(s);
        this.emitted++;
      }
    }
    return out;
  }

  flush(): string[] {
    const s = this.buf.trim();
    this.buf = '';
    return s ? [s] : [];
  }

  private findCut(): number {
    const min = this.emitted ? LATER_MIN : FIRST_MIN;
    // Whitespace after the mark is required, so "3.5" and a half-received "J.A." never split.
    const re = /[.!?\u2026]+["'\u201d\u2019)]*(?=\s)|\n+/g;
    for (let m = re.exec(this.buf); m; m = re.exec(this.buf)) {
      const end = m.index + m[0].length;
      const head = this.buf.slice(0, end);
      if (head.trim().length < min || ABBREVIATIONS.test(head)) continue;
      return end;
    }
    if (this.buf.length > MAX) {
      const soft = Math.max(this.buf.lastIndexOf(', ', MAX), this.buf.lastIndexOf('; ', MAX));
      return soft > 60 ? soft + 1 : Math.max(this.buf.lastIndexOf(' ', MAX), 0);
    }
    return 0;
  }
}

/** Removes everything a voice should not read out. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/【[^】]*】/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/^\s*(?:#{1,6}|[-*\u2022]|\d+\.)\s+/gm, '')
    .replace(/[*_~#|<>[\]{}]+/g, ' ')
    .replace(/(?![\d#*])\p{Emoji}[\uFE0F\u200D\u{1F3FB}-\u{1F3FF}]*/gu, '')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([a-z][.!?])(?=[A-Z][a-z])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

const WAKE = /^\W*(?:(?:hey|ok|okay|hi|hello|yo|good (?:morning|afternoon|evening))\W+)?(?:jarvis|jervis|jarvus)\b[\s,.!?:;-]*/i;
export const mentionsWake = (s: string) => /\b(?:jarvis|jervis|jarvus)\b/i.test(s);
export const stripWake = (s: string) => s.replace(WAKE, '').trim();

/** True when a transcript is mostly words JARVIS has just said: his own echo. */
export function isEcho(transcript: string, spoken: string): boolean {
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const heard = words(transcript);
  if (heard.length < 3) return false;
  const said = new Set(words(spoken));
  return heard.filter((w) => said.has(w)).length / heard.length >= 0.85;
}