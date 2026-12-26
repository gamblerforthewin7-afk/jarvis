/** Listens for "Jarvis" with the browser's own speech recognition (Chrome and Edge). */
export class WakeWord {
  onWake: () => void = () => {};
  /** Called when the browser turns out not to support this, so another method can take over. */
  onUnavailable: () => void = () => {};

  private rec: any = null;
  private wanted = false;
  private failures = 0;
  private language: string;

  constructor(language: string) {
    this.language = language === 'auto' ? navigator.language : language === 'en' ? 'en-GB' : language;
  }

  static get supported() {
    return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
  }

  listen(on: boolean) {
    this.wanted = on;
    if (on) this.start();
    else this.rec?.abort();
  }

  private start() {
    if (this.rec || !this.wanted) return;
    const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    const rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 3;
    rec.lang = this.language;
    let heard = false;
    rec.onresult = (e: any) => {
      this.failures = 0;
      for (let i = e.resultIndex; i < e.results.length && !heard; i++)
        for (const alternative of e.results[i])
          if (/\b(?:jarvis|jervis|jarvus)\b/i.test(alternative.transcript)) {
            heard = true;
            rec.abort(); // A fresh session, so the same words cannot trigger twice.
            if (this.wanted) this.onWake();
            break;
          }
    };
    rec.onerror = (e: any) => {
      if (['not-allowed', 'service-not-allowed', 'language-not-supported'].includes(e.error)) this.failures = 99;
      else if (['network', 'audio-capture'].includes(e.error)) this.failures++;
    };
    rec.onend = () => {
      this.rec = null;
      if (this.failures >= 3) {
        this.wanted = false;
        this.onUnavailable();
      } else if (this.wanted) setTimeout(() => this.start(), 250 * (1 + this.failures * 4));
    };
    this.rec = rec;
    try {
      rec.start();
    } catch {
      this.rec = null;
    }
  }
}
