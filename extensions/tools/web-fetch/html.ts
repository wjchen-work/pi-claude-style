/**
 * Minimal dependency-free HTML -> Markdown conversion for `WebFetch`.
 *
 * Claude Code uses `turndown` + `domino` (~1.4MB retained heap) to convert
 * fetched HTML. This project loads extensions directly without a build step
 * and keeps runtime dependencies at zero, so the conversion is a small
 * regex-based pass over the common structural tags (headings, paragraphs,
 * links, images, lists, code blocks, tables, blockquotes, emphasis).
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  rarr: "→",
  larr: "←",
  uarr: "↑",
  darr: "↓",
  times: "×",
  divide: "÷",
  deg: "°",
  sect: "§",
  para: "¶",
  yen: "¥",
  euro: "€",
  pound: "£",
  cent: "¢",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]+));/g, (match, dec, hex, name) => {
    if (dec !== undefined) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[String(name).toLowerCase()] ?? match;
  });
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

function collapseWhitespace(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n");
}

function inlineFormat(text: string): string {
  let out = text;
  // Images before links so a linked image does not swallow its markdown.
  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!src) return "";
    const source = src[1] ?? src[2] ?? src[3] ?? "";
    const label = (alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? "").trim();
    return `![${label}](${source})`;
  });
  out = out.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_match, dq: string | undefined, sq: string | undefined, bare: string | undefined, inner: string) => {
      const href = dq ?? sq ?? bare ?? "";
      const label = inner.replace(/<[^>]*>/g, "").trim() || href;
      return `[${label}](${href})`;
    },
  );
  out = out.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner: string) => {
    const body = inner.trim();
    return body ? `**${body}**` : "";
  });
  out = out.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner: string) => {
    const body = inner.trim();
    return body ? `*${body}*` : "";
  });
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const body = stripTags(inner).trim();
    return body ? `\`${body.replace(/`/g, "'")}\`` : "";
  });
  return out;
}

/**
 * Convert an HTML document or fragment to Markdown text. Script, style and
 * head content are dropped; unknown tags are stripped while their text is
 * kept. Code blocks are extracted first so their contents are not mangled by
 * the inline formatting rules.
 */
export function htmlToMarkdown(html: string): string {
  if (!html) return "";

  let out = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(out);
  if (bodyMatch?.[1]) out = bodyMatch[1];

  // Extract fenced code blocks before inline formatting can touch their content.
  const codeBlocks: string[] = [];
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_match, inner: string) => {
    const classMatch = /class\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(inner);
    const classText = classMatch?.[1] ?? classMatch?.[2] ?? "";
    const langMatch = /\b(?:language|lang)-([\w+#.-]+)/i.exec(classText);
    const source = decodeHtmlEntities(stripTags(inner)).replace(/^\n+|\n+$/g, "");
    const fence = source.includes("```") ? "````" : "```";
    const block = `${fence}${langMatch?.[1] ?? ""}\n${source}\n${fence}`;
    const index = codeBlocks.push(block) - 1;
    const placeholder = `@@PI_WEBFETCH_CODE_BLOCK_${index}@@`;
    return `\n\n${placeholder}\n\n`;
  });

  out = inlineFormat(out);

  // Headings.
  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level: string, inner: string) => {
    const text = inner.replace(/<[^>]*>/g, "").trim();
    return text ? `\n\n${"#".repeat(Number(level))} ${text}\n\n` : "\n\n";
  });

  // Blockquotes: prefix every line with "> ".
  out = out.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const body = collapseWhitespace(inner.replace(/<[^>]*>/g, "\n")).trim();
    if (!body) return "\n\n";
    const quoted = body
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    return `\n\n${quoted}\n\n`;
  });

  // Lists: flatten list items into "- " lines.
  out = out.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => {
    const text = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    return text ? `\n- ${text}` : "";
  });
  out = out.replace(/<\/?(?:ul|ol|dl|dt|dd)\b[^>]*>/gi, "\n");

  // Tables: cells separated by pipes, rows on their own lines.
  out = out.replace(/<(?:td|th)\b[^>]*>/gi, "| ");
  out = out.replace(/<\/(?:td|th)>/gi, " ");
  out = out.replace(/<\/tr>/gi, " |\n");
  out = out.replace(/<\/?table\b[^>]*>/gi, "\n");

  // Line breaks and horizontal rules.
  out = out.replace(/<br\s*\/?>/gi, "\n");
  out = out.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");

  // Block boundaries become paragraph breaks.
  out = out.replace(
    /<\/?(?:p|div|section|article|header|footer|main|aside|nav|figure|figcaption|details|summary|address|caption)\b[^>]*>/gi,
    "\n\n",
  );

  // Drop all remaining tags while keeping their text.
  out = out.replace(/<[^>]+>/g, "");

  out = decodeHtmlEntities(out);
  out = collapseWhitespace(out);
  out = out.replace(/\n{3,}/g, "\n\n").trim();

  // Restore code blocks.
  out = out.replace(/@@PI_WEBFETCH_CODE_BLOCK_(\d+)@@/g, (_m, index: string) => {
    const block = codeBlocks[Number(index)];
    return block ? `\n\n${block}\n\n` : "";
  });

  return out.replace(/\n{3,}/g, "\n\n").trim();
}
