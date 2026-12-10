/*
 * Task 1 · step 1: searching the collected text. A search is a few words ("quoted phrases" stay together); an item
 * matches when every word appears, in any letter case (a straight or curly apostrophe both match: Kha'Zix, Kha’Zix).
 * The page marks every match and, in a long text, shows the part around the first one.
 */

/** the words of a search, lower case, each once */
export function searchTerms(q: string): string[] {
  const out: string[] = [];
  for (const m of q.matchAll(/"([^"]+)"|(\S+)/g)) {
    const t = (m[1] ?? m[2] ?? '').trim().toLowerCase();
    if (t) out.push(t);
  }
  return [...new Set(out)];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]");

/** one expression matching any of the words (longest first, so "azir blackthorn" wins over "azir") */
export function termsRegex(terms: string[]): RegExp | null {
  if (!terms.length) return null;
  return new RegExp([...terms].sort((a, b) => b.length - a.length).map(esc).join('|'), 'gi');
}

/** every word appears somewhere in the text */
export function matchesAll(text: string, terms: string[]): boolean {
  return terms.every((t) => new RegExp(esc(t), 'i').test(text));
}

/** where the words sit in the text: [start, end) ranges, in order, overlapping ones merged */
export function hitRanges(text: string, terms: string[]): [number, number][] {
  const re = termsRegex(terms);
  if (!re) return [];
  const raw: [number, number][] = [];
  for (const m of text.matchAll(re)) if (m[0].length) raw.push([m.index!, m.index! + m[0].length]);
  raw.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of raw) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** about `len` characters of the text: around the first match (cut at word edges, … where cut), else its start */
export function snippet(text: string, terms: string[], len = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= len) return flat;
  const first = hitRanges(flat, terms)[0];
  let start = first ? Math.max(0, first[0] - Math.floor(len / 3)) : 0;
  if (start + len > flat.length) start = Math.max(0, flat.length - len);
  if (start > 0) {
    const sp = flat.indexOf(' ', start);
    if (sp > 0 && sp < (first ? first[0] : start + 20)) start = sp + 1;
  }
  let end = Math.min(flat.length, start + len);
  if (end < flat.length) {
    const sp = flat.lastIndexOf(' ', end);
    if (sp > start + len / 2 && (!first || sp >= first[1])) end = sp;
  }
  return `${start > 0 ? '… ' : ''}${flat.slice(start, end)}${end < flat.length ? ' …' : ''}`;
}
