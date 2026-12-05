/**
 * Python-compatible text: string order and `json.dumps(..., sort_keys=True)`.
 *
 * OV's canonical bytes (OVState hashes, trace lines) are defined by what Python's
 * `json` writes, so this module reproduces it exactly for the values OV uses:
 * strings, integers, booleans, null, arrays and objects. Trusted.
 */

/** Compare strings by Unicode code point, as Python does (JS `<` compares UTF-16 units). */
export function cmpStr(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    // Surrogates (0xD800-0xDFFF) encode code points above 0xFFFF, so they sort after
    // every other BMP unit, including 0xE000-0xFFFF.
    const xs = x >= 0xd800 && x <= 0xdfff;
    const ys = y >= 0xd800 && y <= 0xdfff;
    if (xs !== ys) return xs ? 1 : -1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

const HEX = "0123456789abcdef";

/** `json.dumps(s)` with Python's default `ensure_ascii=True`. */
const PLAIN = /^[\x20\x21\x23-\x5b\x5d-\x7e]*$/;

export function pyString(s: string): string {
  if (PLAIN.test(s)) return '"' + s + '"';
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += "\\\\";
    else if (c >= 0x20 && c <= 0x7e) out += s[i];
    else if (c === 0x0a) out += "\\n";
    else if (c === 0x0d) out += "\\r";
    else if (c === 0x09) out += "\\t";
    else if (c === 0x08) out += "\\b";
    else if (c === 0x0c) out += "\\f";
    else out += "\\u" + HEX[(c >> 12) & 15] + HEX[(c >> 8) & 15] + HEX[(c >> 4) & 15] + HEX[c & 15];
  }
  return out + '"';
}

/**
 * `json.dumps(v, sort_keys=True)`; `compact` adds `separators=(",", ":")`.
 * Non-integer numbers are refused: OV never writes them, and Python would print
 * them differently from JavaScript.
 */
export function pyDumps(v: unknown, compact = false): string {
  const comma = compact ? "," : ", ";
  const colon = compact ? ":" : ": ";
  const go = (x: unknown): string => {
    if (x === null) return "null";
    if (x === true) return "true";
    if (x === false) return "false";
    if (typeof x === "string") return pyString(x);
    if (typeof x === "number") {
      if (!Number.isSafeInteger(x)) throw new Error(`cannot write ${x} as Python would`);
      return String(x);
    }
    if (Array.isArray(x)) return "[" + x.map(go).join(comma) + "]";
    if (typeof x === "object") {
      const keys = Object.keys(x as object).sort(cmpStr);
      return "{" + keys.map((k) => pyString(k) + colon + go((x as Record<string, unknown>)[k])).join(comma) + "}";
    }
    throw new Error(`cannot write a ${typeof x}`);
  };
  return go(v);
}

/** Python's `repr` of a string, for error messages. */
export function pyRepr(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === q) out += "\\" + q;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c < 0x20 || c === 0x7f) out += "\\x" + c.toString(16).padStart(2, "0");
    else out += ch;
  }
  return out + q;
}

const LINE_BREAKS = new RegExp("\\r\\n|[\\n\\r\\v\\f\\x1c\\x1d\\x1e\\x85\\u2028\\u2029]");

/** Python's `str.splitlines()`. */
export function splitLines(text: string): string[] {
  const lines = text.split(LINE_BREAKS);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}
