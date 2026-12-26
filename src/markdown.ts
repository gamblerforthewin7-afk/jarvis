/** A small Markdown reader. It produces plain data, never HTML, so nothing in a document can run. */
export type Inline = { kind: 'text' | 'bold' | 'italic' | 'code'; text: string } | { kind: 'link'; text: string; url: string };
export type Block =
  | { kind: 'paragraph'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] };
export interface Section { title: string; blocks: Block[] }

const LIST = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));

/** Splits a document at its top headings. Text before the first heading has an empty title. */
export function parseMarkdown(source: string): Section[] {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const sections: Section[] = [{ title: '', blocks: [] }];
  const add = (b: Block) => void sections.at(-1)!.blocks.push(b);
  const special = (i: number) => /^\s*(?:#{1,6}\s|```|(?:-{3,}|\*{3,})\s*$)/.test(lines[i]!) || LIST.test(lines[i]!) || isTable(i);
  const isTable = (i: number) => lines[i]!.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('|');

  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (!line.trim() || /^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) i++;
    else if (/^\s*```/.test(line)) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      add({ kind: 'code', text: body.join('\n') });
    } else if (heading) {
      i++;
      if (heading[1]!.length <= 2) sections.push({ title: heading[2]!, blocks: [] });
      else add({ kind: 'heading', text: heading[2]! });
    } else if (isTable(i)) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) rows.push(head.map((_, c) => cells(lines[i]!)[c] ?? ''));
      add({ kind: 'table', head, rows });
    } else if (LIST.test(line)) {
      const ordered = !LIST.exec(line)![1];
      const items: string[] = [];
      for (; i < lines.length && lines[i]!.trim(); i++) {
        const m = LIST.exec(lines[i]!);
        if (m) items.push(m[2]!);
        else if (/^\s+\S/.test(lines[i]!)) items[items.length - 1] += ` ${lines[i]!.trim()}`;
        else break;
      }
      add({ kind: 'list', ordered, items });
    } else {
      const body = [line.trim()];
      for (i++; i < lines.length && lines[i]!.trim() && !special(i); i++) body.push(lines[i]!.trim());
      add({ kind: 'paragraph', text: body.join(' ') });
    }
  }
  return sections.filter((s) => s.title || s.blocks.length);
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let from = 0;
  for (const m of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)|!?\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    if (m.index > from) out.push({ kind: 'text', text: text.slice(from, m.index) });
    if (m[1]) out.push({ kind: 'code', text: m[1] });
    else if (m[2]) out.push({ kind: 'bold', text: m[2] });
    else if (m[3]) out.push({ kind: 'italic', text: m[3] });
    else if (/^https?:\/\//i.test(m[5]!)) out.push({ kind: 'link', text: m[4]!, url: m[5]! });
    else out.push({ kind: 'text', text: m[4]! });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ kind: 'text', text: text.slice(from) });
  return out;
}
