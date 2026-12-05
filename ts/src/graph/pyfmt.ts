/**
 * The few Python behaviours the graph drawings depend on, so the TypeScript layout and
 * text come out exactly as Python's: `textwrap.wrap`, `round`, `f"{x:.0f}"`, the 3.12
 * compensated `sum` of floats, and `html.escape`.
 */

/** Python 3.12+ `sum()` of floats (Neumaier compensated summation, as CPython does). */
export function pysum(xs: readonly number[]): number {
  let s = 0;
  let c = 0;
  for (const x of xs) {
    const t = s + x;
    if (Math.abs(s) >= Math.abs(x)) c += s - t + x;
    else c += x - t + s;
    s = t;
  }
  return c && Number.isFinite(c) ? s + c : s;
}

/** Python `round(x)`: to the nearest integer, ties to even. */
export function pyround(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Python `f"{x:.0f}"`. */
export function fmt0(x: number): string {
  const r = pyround(x);
  return r === 0 && (x < 0 || Object.is(x, -0)) ? "-0" : String(r);
}

/** Python `html.escape(s, quote=True)`. */
export function escape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

// ---------------------------------------------------------------- textwrap
const WS = "[\\t\\n\\x0b\\x0c\\r ]";
const NWS = "[^\\t\\n\\x0b\\x0c\\r ]";
const WP = "[\\p{L}\\p{N}_!\"'&.,?]"; // word_punct: [\w!"'&.,?]
const LT = "[\\p{L}\\p{Nl}\\p{No}_]"; // letter: [^\d\W]
const W = "[\\p{L}\\p{N}_]";
/** textwrap.TextWrapper.wordsep_re (CPython 3.12). */
const WORDSEP = new RegExp(
  `(${WS}+` +
    `|(?<=${WP})-{2,}(?=${W})` +
    `|${NWS}+?(?:-(?:(?<=${LT}{2}-)|(?<=${LT}-${LT}-))(?=${LT}-?${LT})|(?=${WS}|$)|(?<=${WP})(?=-{2,}${W})))`,
  "u",
);

function expandTabs(s: string): string {
  if (!s.includes("\t")) return s;
  let out = "";
  let col = 0;
  for (const ch of s) {
    if (ch === "\t") {
      const n = 8 - (col % 8);
      out += " ".repeat(n);
      col += n;
    } else {
      out += ch;
      col = ch === "\n" || ch === "\r" ? 0 : col + 1;
    }
  }
  return out;
}

const blank = (s: string) => s.trim() === "";

/** Python `textwrap.wrap(text, width)` with the default options (break_long_words and
 * break_on_hyphens on, whitespace dropped). */
export function wrap(text: string, width: number): string[] {
  const munged = expandTabs(text).replace(/[\t\n\x0b\x0c\r]/g, " ");
  const chunks = munged.split(WORDSEP).filter((c) => c).reverse();
  const lines: string[] = [];
  while (chunks.length) {
    const cur: string[] = [];
    let len = 0;
    if (lines.length && blank(chunks[chunks.length - 1]!)) chunks.pop();
    while (chunks.length) {
      const l = chunks[chunks.length - 1]!.length;
      if (len + l <= width) {
        cur.push(chunks.pop()!);
        len += l;
      } else break;
    }
    if (chunks.length && chunks[chunks.length - 1]!.length > width) {
      const space = width < 1 ? 1 : width - len;
      const chunk = chunks[chunks.length - 1]!;
      let end = space;
      if (chunk.length > space) {
        const hyphen = chunk.lastIndexOf("-", space - 1);
        if (hyphen > 0 && [...chunk.slice(0, hyphen)].some((c) => c !== "-")) end = hyphen + 1;
      }
      cur.push(chunk.slice(0, end));
      chunks[chunks.length - 1] = chunk.slice(end);
      len = cur.reduce((a, c) => a + c.length, 0);
    }
    if (cur.length && blank(cur[cur.length - 1]!)) cur.pop();
    if (cur.length) lines.push(cur.join(""));
  }
  return lines;
}
