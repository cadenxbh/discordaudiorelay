/**
 * The guide's Markdown, as the rich text Qt's labels take. Only what the guide uses: headings,
 * paragraphs, lists, tables, code, quotes, bold, italics, links, and pictures on a line of their own.
 */
export type Block =
  /** `anchor`: what a link to this heading ends in, as on GitHub. */
  | { kind: 'text'; html: string; anchor?: string }
  | { kind: 'picture'; file: string; alt: string; width?: number };

export interface MarkdownColors {
  header: string;
  muted: string;
  accent: string;
  field: string;
  border: string;
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Bold, italics, code and links within a line. */
function inline(text: string, c: MarkdownColors): string {
  // Code first, so nothing in it is taken for something else.
  return text.split(/(`[^`]+`)/).map((part) => {
    if (/^`.+`$/.test(part)) return `<span style="font-family:Consolas,Menlo,monospace; background-color:${c.field}">&nbsp;${escape(part.slice(1, -1))}&nbsp;</span>`;
    return escape(part)
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, `<a href="$2" style="color:${c.accent}; text-decoration:none">$1</a>`)
      .replace(/\*\*(.+?)\*\*/g, `<b style="color:${c.header}">$1</b>`)
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  }).join('');
}

const PICTURE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
const PICTURE_TAG = /^<img\s[^>]*>$/;
const ITEM = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

export function parseMarkdown(source: string, c: MarkdownColors): Block[] {
  const lines = source.replace(/\r/g, '').split('\n');
  const out: Block[] = [];
  const text = (html: string, anchor?: string) => out.push({ kind: 'text', html, anchor });
  let i = 0;
  /** The lines from here on that are part of the same thing. */
  const take = (on: (line: string) => boolean): string[] => {
    const from = i;
    while (i < lines.length && on(lines[i])) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }
    const picture = PICTURE.exec(line);
    if (picture || PICTURE_TAG.test(line)) {
      const attribute = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(line)?.[1];
      out.push(picture ? { kind: 'picture', file: picture[2], alt: picture[1] }
        : { kind: 'picture', file: attribute('src') ?? '', alt: attribute('alt') ?? '', width: Number(attribute('width')) || undefined });
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const size = [15, 11, 10, 9][heading[1].length - 1];
      text(`<span style="font-size:${size}pt; font-weight:600; color:${c.header}">${inline(heading[2], c)}</span>`,
        heading[2].toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-'));
      i++;
      continue;
    }
    if (line.startsWith('```')) {
      i++;
      const code = take((l) => !l.trim().startsWith('```'));
      i++;
      text(`<table cellspacing="0" cellpadding="6" width="100%"><tr><td style="background-color:${c.field}"><pre style="font-family:Consolas,Menlo,monospace">${escape(code.join('\n'))}</pre></td></tr></table>`);
      continue;
    }
    if (line.startsWith('|')) {
      text(table(take((l) => l.trim().startsWith('|')), c));
      continue;
    }
    if (line.startsWith('>')) {
      const said = take((l) => l.trim().startsWith('>')).map((l) => l.trim().replace(/^>\s?/, '')).join(' ');
      text(`<table cellspacing="0" cellpadding="6" width="100%"><tr><td width="3" style="background-color:${c.accent}"></td><td style="background-color:${c.field}">${inline(said, c)}</td></tr></table>`);
      continue;
    }
    if (ITEM.test(lines[i])) {
      text(list(take((l) => ITEM.test(l) || /^\s{2,}\S/.test(l)), c));
      continue;
    }
    const said = take((l) => !!l.trim() && !/^\s*(#{1,4}\s|```|\||>|!\[|<img\s)/.test(l) && !ITEM.test(l));
    if (!said.length) said.push(lines[i++]); // looks like something it is not
    text(inline(said.map((l) => l.trim()).join(' '), c));
  }
  return out;
}

function table(rows: string[], c: MarkdownColors): string {
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
  const [head, , ...body] = rows.map(cells);
  const row = (of: string[], tag: string) => `<tr>${of.map((cell) =>
    `<${tag} align="left" style="border:1px solid ${c.border}; padding:4px 8px">${inline(cell, c)}</${tag}>`).join('')}</tr>`;
  return `<table cellspacing="0" style="border-collapse:collapse">${head.some(Boolean) ? row(head, 'th') : ''}${body.map((r) => row(r, 'td')).join('')}</table>`;
}

/** A list, with the lists in it (two or more spaces in). */
function list(lines: string[], c: MarkdownColors): string {
  const items: { deep: boolean; numbered: boolean; text: string }[] = [];
  for (const l of lines) {
    const m = ITEM.exec(l);
    if (m) items.push({ deep: m[1].length > 1, numbered: /\d/.test(m[2]), text: m[3] });
    else if (items.length) items[items.length - 1].text += ` ${l.trim()}`;
  }
  const open = (numbered: boolean) => (numbered ? '<ol style="margin:0; -qt-list-indent:1">' : '<ul style="margin:0; -qt-list-indent:1">');
  const close = (numbered: boolean) => (numbered ? '</ol>' : '</ul>');
  let html = open(items[0].numbered), inner: boolean | undefined;
  for (const item of items) {
    if (item.deep && inner === undefined) html += open(inner = item.numbered);
    if (!item.deep && inner !== undefined) {
      html += close(inner);
      inner = undefined;
    }
    html += `<li style="margin-bottom:3px">${inline(item.text, c)}</li>`;
  }
  if (inner !== undefined) html += close(inner);
  return html + close(items[0].numbered);
}

/** Only its words, to search in. */
export const plainText = (source: string) => source.replace(/<img[^>]*alt="([^"]*)"[^>]*>/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`#>|]/g, ' ').replace(/\s+/g, ' ');
