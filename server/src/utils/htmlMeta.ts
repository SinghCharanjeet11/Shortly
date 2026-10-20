/**
 * Title extraction from an HTML document, for link previews.
 *
 * ## Why regular expressions and not an HTML parser
 *
 * We read exactly two things from `<head>`: a couple of `<meta>` tags and the
 * `<title>`. A full parser (cheerio, parse5) is a large dependency for that, and
 * it would happily build a DOM for a 256 KB hostile document. Tag-level regexes
 * over an already size-capped head are adequate for this narrow job — and the
 * output is treated as untrusted text either way: decoded, whitespace-collapsed,
 * stripped of control characters, and length-capped before it is stored.
 *
 * React escapes it on render, so nothing here needs to defend against markup in
 * the *output*; this module's job is to produce a clean, short, human string.
 */

import { MAX_TITLE_LENGTH } from '@shortly/shared';

/**
 * Meta tags that carry a better title than `<title>`, in priority order.
 *
 * `og:title` is usually the bare article name, where `<title>` tends to append
 * " | Site Name — Tagline". It is what Slack and iMessage show, for that reason.
 */
const TITLE_META_KEYS = ['og:title', 'twitter:title'];

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
};

/** Decodes the entities that actually appear in titles; unknown ones pass through. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#')) {
      const isHex = entity[1]?.toLowerCase() === 'x';
      const code = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      // Out-of-range and surrogate code points would throw or produce garbage.
      const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
      return valid ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** Parses a tag's attributes into a lowercase-keyed map. */
function attributes(tag: string): Map<string, string> {
  const result = new Map<string, string>();
  const pattern = /([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
  for (const match of tag.matchAll(pattern)) {
    const [, name, doubleQuoted, singleQuoted, bare] = match;
    if (name) result.set(name.toLowerCase(), doubleQuoted ?? singleQuoted ?? bare ?? '');
  }
  return result;
}

/** Turns raw extracted text into something fit to store and display. */
function clean(raw: string): string | null {
  const text = decodeEntities(raw)
    // Control characters (including the C1 range) have no place in a title.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return null;
  if (text.length <= MAX_TITLE_LENGTH) return text;

  // Truncate on a code-point boundary, so an emoji is never cut in half.
  const chars = Array.from(text);
  return chars.length <= MAX_TITLE_LENGTH
    ? text
    : `${chars
        .slice(0, MAX_TITLE_LENGTH - 1)
        .join('')
        .trimEnd()}…`;
}

/**
 * The best available title for a page, or null if it has none.
 *
 * Only the head is searched. A `<title>` inside an inline SVG in the body is a
 * tooltip, not the page title, and stopping at `</head>` avoids picking it up.
 */
export function extractTitle(html: string): string | null {
  const headEnd = html.search(/<\/head\s*>/i);
  const head = headEnd === -1 ? html : html.slice(0, headEnd);

  const candidates = new Map<string, string>();
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const key = (attrs.get('property') ?? attrs.get('name'))?.toLowerCase();
    const content = attrs.get('content');
    if (key && content && TITLE_META_KEYS.includes(key) && !candidates.has(key)) {
      candidates.set(key, content);
    }
  }

  for (const key of TITLE_META_KEYS) {
    const value = candidates.get(key);
    const title = value === undefined ? null : clean(value);
    if (title) return title;
  }

  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1];
  return titleTag === undefined ? null : clean(titleTag);
}
