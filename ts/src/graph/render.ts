/**
 * Draw an OVGraph: Mermaid text, SVG with its own layered layout, and the story. Port of
 * `graph/render.py`; all three read only the graph. Untrusted presentation code.
 */

import { type Graph, type Node, order, zoneOf } from "./model.ts";
import { escape, fmt0, pyround, pysum, wrap } from "./pyfmt.ts";

/** Mermaid bracket pairs, by node type (rectangles otherwise). */
const SHAPES: Record<string, [string, string]> = {
  query: ["([", "])"],
  verdict: ["{{", "}}"],
  check: ["[[", "]]"],
  search: ["[/", "/]"],
  unsat: ["[/", "/]"],
  absence: ["(", ")"],
  assumption: ["(", ")"],
  stage: ["(", ")"],
};
const DASHED = new Set(["claims", "completes", "proposes"]);

/** What the small heading of a node says, when it names no rule. */
export const NAMES: Record<string, string> = {
  query: "question", fact: "stated", assumption: "assumed", choice: "one choice", given: "given",
  step: "derived", search: "search", instance: "instance found", certificate: "certificate found",
  unsat: "solver's word", check: "trusted check", absence: "absent", clash: "contradiction",
  value: "answer", option: "option", missing: "missing", reason: "why not", theorem: "theorem",
  verdict: "verdict", expect: "expectation", result: "result", error: "error", stage: "stage",
  elided: "left out", package: "package", foundation: "foundation",
};
/** The words on an edge, where the role is not plain from the picture. */
export const EDGE_WORDS: Record<string, string> = { establishes: "checked", claims: "solver only", completes: "solver only", negates: "its absence" };

export function heading(n: Pick<Node, "type" | "by">): string {
  const name = NAMES[n.type] ?? n.type;
  if (n.type === "assumption" && n.by) return `assumed: ${n.by}`;
  return n.by && !["check", "search", "unsat", "reason"].includes(n.type) ? `${name}: ${n.by}` : name;
}

// ------------------------------------------------------------------ Mermaid
export function mermaid(g: Graph): string {
  const ids = new Map([...g.nodes.keys()].map((k, i) => [k, `n${i}`]));
  const say = (t: string) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/#/g, "&num;").replace(/\n/g, " ");
  const out = ["flowchart TB"];
  for (const [k, n] of g.nodes) {
    const [a, b] = SHAPES[n.type] ?? ["[", "]"];
    out.push(`  ${ids.get(k)}${a}"<small>${say(heading(n))}</small><br/>${say(n.label)}"${b}`);
  }
  for (const e of g.edges) {
    const arrow = DASHED.has(e.role) ? "-.->" : e.role === "establishes" ? "==>" : "-->";
    const word = EDGE_WORDS[e.role];
    out.push(`  ${ids.get(e.source)} ${arrow}` + (word ? `|${word}|` : "") + ` ${ids.get(e.target)}`);
  }
  const zones: [string, string][] = [["source", "#e3eefa"], ["library", "#efe6f7"], ["derived", "#eef0f2"], ["search", "#fff3d6"], ["check", "#d9f2e4"], ["answer", "#ffffff"]];
  for (const [zone, css] of zones) {
    const members = [...g.nodes].filter(([, n]) => zoneOf(n) === zone).map(([k]) => ids.get(k));
    if (members.length) out.push(`  classDef ${zone} fill:${css},stroke:#56606c,color:#1a2027`, `  class ${members.join(",")} ${zone}`);
  }
  return out.join("\n") + "\n";
}

// ------------------------------------------------------------------ layout
export const WIDTH = 232, PAD = 10, GAP_X = 26, GAP_Y = 52, LINE = 16;

function wrapNode(n: Node): string[] {
  let rows = wrap(n.label, 30);
  if (!rows.length) rows = [""];
  if (n.type === "stage" && n.detail) rows.push(...wrap(n.detail, 32));
  return rows.length <= 7 ? rows : [...rows.slice(0, 6), rows[6]!.slice(0, 27) + "..."];
}

/** Longest-path layers; a node with no support sits just above its first use. */
function layers(g: Graph): string[][] {
  const seq = order(g);
  if (seq === null) throw new Error("a graph with a cycle cannot be drawn (V2)");
  const out = new Map<string, string[]>();
  const into = new Map<string, string[]>();
  const depth = new Map<string, number>();
  for (const k of g.nodes.keys()) {
    out.set(k, []);
    into.set(k, []);
    depth.set(k, 0);
  }
  for (const e of g.edges) {
    out.get(e.source)!.push(e.target);
    into.get(e.target)!.push(e.source);
  }
  for (const n of seq) for (const t of out.get(n)!) depth.set(t, Math.max(depth.get(t)!, depth.get(n)! + 1));
  for (const n of [...seq].reverse()) {
    const o = out.get(n)!;
    if (!into.get(n)!.length && o.length) depth.set(n, Math.min(...o.map((t) => depth.get(t)!)) - 1);
  }
  const rows: string[][] = Array.from({ length: Math.max(0, ...depth.values()) + 1 }, () => []);
  for (const n of seq) rows[depth.get(n)!]!.push(n);
  return rows.filter((r) => r.length);
}

/** x of each node's left edge: rows are pulled into line with their neighbours, keeping
 * each row's order and the gap between its nodes. */
function columns(rows: string[][], near: Map<string, string[]>): Map<string, number> {
  const step = WIDTH + GAP_X;
  const x = new Map<string, number>();
  for (const r of rows) r.forEach((n, i) => x.set(n, (i - (r.length - 1) / 2) * step));
  for (let sweep = 0; sweep < 10; sweep++) {
    for (const r of sweep % 2 ? rows : [...rows].reverse()) {
      const row = new Set(r);
      const want = r.map((n) => {
        const nx = near.get(n)!.filter((m) => !row.has(m)).map((m) => x.get(m)!);
        return nx.length ? pysum(nx) / nx.length : x.get(n)!;
      });
      const left = [...want];
      for (let k = 1; k < r.length; k++) left[k] = Math.max(left[k]!, left[k - 1]! + step);
      const right = [...want];
      for (let k = r.length - 2; k >= 0; k--) right[k] = Math.min(right[k]!, right[k + 1]! - step);
      r.forEach((n, k) => x.set(n, (left[k]! + right[k]!) / 2));
    }
  }
  const low = x.size ? Math.min(...x.values()) : 0;
  for (const [n, v] of x) x.set(n, v - low);
  return x;
}

export interface Place {
  x: number;
  y: number;
  height: number;
  lines: string[];
}

/** node -> place: layered; a row too wide for the graph's size is split. */
function place(g: Graph): { pos: Map<string, Place>; width: number; height: number } {
  const cap = Math.max(7, Math.trunc(1.7 * Math.pow(g.nodes.size, 0.5)));
  const near = new Map<string, string[]>([...g.nodes.keys()].map((k) => [k, []]));
  for (const e of g.edges) {
    near.get(e.source)!.push(e.target);
    near.get(e.target)!.push(e.source);
  }
  let rows = layers(g);
  for (let sweep = 0; sweep < 8; sweep++) {
    const at = new Map<string, number>();
    for (const r of rows) r.forEach((n, i) => at.set(n, (i + 0.5) / r.length));
    for (const r of sweep % 2 ? rows : [...rows].reverse()) {
      const key = new Map(r.map((n) => {
        const nb = near.get(n)!;
        return [n, nb.length ? pysum(nb.map((m) => at.get(m)!)) / nb.length : 0.5];
      }));
      r.sort((a, b) => key.get(a)! - key.get(b)!);
      r.forEach((n, i) => at.set(n, (i + 0.5) / r.length));
    }
  }
  rows = rows.flatMap((r) => {
    const parts: string[][] = [];
    for (let i = 0; i < r.length; i += cap) parts.push(r.slice(i, i + cap));
    return parts;
  });
  const x = columns(rows, near);
  const pos = new Map<string, Place>();
  let y = 0;
  for (const r of rows) {
    let tallest = 0;
    for (const n of r) {
      const lines = wrapNode(g.node(n));
      const height = 2 * PAD + LINE * (lines.length + 1);
      tallest = Math.max(tallest, height);
      pos.set(n, { x: x.get(n)!, y, height, lines });
    }
    y += tallest + GAP_Y;
  }
  return { pos, width: (x.size ? Math.max(...x.values()) : 0) + WIDTH, height: Math.max(y - GAP_Y, 0) };
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
}

/** Where each node goes. The SVG and the web view share it. Keys follow the drawing
 * order (row by row), as Python's dict does. */
export function layout(g: Graph): Record<string, Box> {
  const out: Record<string, Box> = {};
  for (const [k, p] of place(g).pos) out[k] = { x: pyround(p.x), y: pyround(p.y), width: WIDTH, height: p.height, lines: p.lines };
  return out;
}

const STYLE = `
.ovg text{font:12.5px ui-sans-serif,system-ui,sans-serif;fill:#1a2027}
.ovg .h{font-size:11px;fill:#56606c}
.ovg .w{font-size:11px;fill:#56606c}
.ovg rect{fill:#fff;stroke:#8b95a1;stroke-width:1.2}
.ovg .z-source rect{fill:#e3eefa;stroke:#4a7fb5}
.ovg .z-library rect{fill:#f1e9f8;stroke:#8a5fb0}
.ovg .z-derived rect{fill:#f2f4f6}
.ovg .z-search rect{fill:#fff4da;stroke:#b98a1d;stroke-dasharray:5 4}
.ovg .z-check rect{fill:#dcf3e6;stroke:#12724a;stroke-width:2}
.ovg .t-missing rect,.ovg .t-elided rect{stroke-dasharray:2 4}
.ovg .v-PROVEN rect{stroke:#12724a;stroke-width:3}
.ovg .v-REFUTED rect,.ovg .t-error rect{stroke:#b3261e;stroke-width:3}
.ovg .v-UNKNOWN rect{stroke:#8a5a00;stroke-width:3}
.ovg .v-INCONSISTENT rect{stroke:#6f3fa8;stroke-width:3}
.ovg path{fill:none;stroke:#8b95a1;stroke-width:1.3}
.ovg .r-establishes{stroke:#12724a;stroke-width:2.4}
.ovg .r-claims,.ovg .r-completes,.ovg .r-proposes{stroke:#b98a1d;stroke-dasharray:5 4}
.ovg marker path{fill:#8b95a1;stroke:none}
`;

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** The graph as SVG. `standalone` carries its own style. */
export function svg(g: Graph, standalone = true): string {
  const { pos, width, height } = place(g);
  const m = 16;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" class="ovg" viewBox="${-m} ${-m} ${fmt0(width + 2 * m)} ${fmt0(height + 2 * m)}" width="${fmt0(width + 2 * m)}" height="${fmt0(height + 2 * m)}" role="img">`,
    `<title>${escape(g.title)}</title>`,
  ];
  if (standalone) out.push(`<style>${STYLE}</style>`);
  out.push('<defs><marker id="ovg-tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z"/></marker></defs>');
  for (const e of g.edges) {
    const s = pos.get(e.source)!;
    const t = pos.get(e.target)!;
    const a = s.x + WIDTH / 2;
    const b = t.x + WIDTH / 2;
    let p: number, q: number, d: string;
    if (t.y > s.y) {
      p = s.y + s.height;
      q = t.y;
      const bend = Math.max((q - p) / 2, 18);
      d = `M${fmt0(a)} ${fmt0(p)}C${fmt0(a)} ${fmt0(p + bend)} ${fmt0(b)} ${fmt0(q - bend)} ${fmt0(b)} ${fmt0(q)}`;
    } else {
      p = s.y + s.height / 2;
      q = t.y + 20;
      d = `M${fmt0(a)} ${fmt0(p)}L${fmt0(b)} ${fmt0(q)}`;
    }
    out.push(`<path class="r-${e.role}" d="${d}" marker-end="url(#ovg-tip)"/>`);
    const word = EDGE_WORDS[e.role];
    if (word) out.push(`<text class="w" x="${fmt0((a + b) / 2 + 6)}" y="${fmt0((p + q) / 2)}">${word}</text>`);
  }
  for (const [id, n] of g.nodes) {
    const { x, y, height: h, lines } = pos.get(id)!;
    const cls = `z-${zoneOf(n)} t-${n.type}` + (n.type === "verdict" && /^\p{L}+$/u.test(n.label) ? ` v-${n.label}` : "");
    const radius = ["query", "verdict", "stage"].includes(n.type) ? 16 : 5;
    const where = n.file && n.line ? `${basename(n.file)}:${n.line}` : "";
    const tip = [n.label, n.detail, where].filter((t) => t).join("\n");
    out.push(
      `<g class="${cls}" data-line="${n.line}" data-file="${escape(n.file)}"><title>${escape(tip)}</title><rect x="${fmt0(x)}" y="${fmt0(y)}" width="${WIDTH}" height="${fmt0(h)}" rx="${radius}"/>`,
    );
    const head = heading(n);
    out.push(`<text class="h" x="${fmt0(x + PAD)}" y="${fmt0(y + PAD + 8)}">${escape(head.length <= 34 ? head : head.slice(0, 33) + "…")}</text>`);
    lines.forEach((row, i) => out.push(`<text x="${fmt0(x + PAD)}" y="${fmt0(y + PAD + 10 + LINE * (i + 1))}">${escape(row)}</text>`));
    out.push("</g>");
  }
  return [...out, "</svg>"].join("\n") + "\n";
}

// ------------------------------------------------------------------ the story
export const MEANING: Record<string, string> = {
  PROVEN: "So the answer is PROVEN: it follows from what was stated and the rules used.",
  REFUTED: "So the answer is REFUTED: the claim is false here.",
  UNKNOWN: "So the answer is UNKNOWN. That is not a failure: OV does not guess.",
  INCONSISTENT: "So the answer is INCONSISTENT: what was stated contradicts itself.",
};

export function join(xs0: readonly string[]): string {
  let xs = [...new Set(xs0)];
  if (xs.length > 6) xs = [...xs.slice(0, 5), `${xs.length - 5} more`];
  if (xs.length === 1) return xs[0]!;
  return xs.length ? xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1] : "";
}

const cap1 = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** The graph in plain sentences, support first; fixed templates only. */
export function story(g: Graph): string[] {
  const seq = order(g);
  if (seq === null) throw new Error("a graph with a cycle has no story (V2)");
  const of = new Map<string, Node[]>();
  for (const k of seq) {
    const n = g.node(k);
    (of.get(n.type) ?? of.set(n.type, []).get(n.type)!).push(n);
  }
  const get = (t: string) => of.get(t) ?? [];
  const roles = new Set(g.edges.map((e) => e.role));
  const labels = (...types: string[]) => types.flatMap((t) => get(t).map((n) => n.label));
  let out: string[] = [];
  if (g.kind === "run") {
    out.push(...get("stage").map((n) => (n.detail ? `${cap1(n.label)}: ${n.detail}.` : `${cap1(n.label)}.`)));
    out.push(...get("error").map((n) => `It stopped with ${n.by}: ${n.label}.`));
    out.push(...get("verdict").map((n) => `Result: ${n.label}.`));
    return [...out, ...get("expect").map((n) => `${cap1(n.label)}.`)];
  }
  if (g.kind === "domains") {
    for (const d of get("package").filter((n) => n.by === "domain")) {
      const inside = g.edges.filter((e) => e.source === d.id && e.role === "states").map((e) => e.target);
      out.push(`${d.label} has ${inside.length} package${inside.length === 1 ? "" : "s"}: ${inside.map((x) => g.node(x).label).join(", ")}.`);
    }
    return [...out, `${g.edges.filter((e) => e.role === "imports").length} imports join them.`];
  }
  if (g.kind === "package") {
    for (const [kind, word] of [["axiom", "axioms"], ["law", "laws of nature"], ["definition", "definitions"], ["theorem", "theorems"]] as const) {
      if (get(kind).length) out.push(`It states ${get(kind).length} ${word}: ${join(labels(kind))}.`);
    }
    const th = get("theorem");
    const sure = th.filter((n) => n.trust.length === 1 && n.trust[0] === "kernel");
    if (th.length) out.push(`${sure.length} of its ${th.length} theorems are kernel-checked; the others rest on the solver's word or are not proven.`);
    return out;
  }
  const q = get("query");
  if (q.length > 1) out.push(`It asks ${q.length} questions: ${join(q.map((x) => x.label))}.`);
  else if (q.length) {
    const q0 = q[0]!;
    out.push(`The question is: ${q0.label}` + (q0.detail ? ` (${q0.detail})` : "") + ((q0.label.endsWith(".") || q0.label.endsWith("}")) && !q0.detail ? "" : "."));
  }
  if (get("fact").length) out.push(`The file states ${join(labels("fact"))}.`);
  if (get("given").length) out.push(`The question gives ${join(labels("given"))}.`);
  if (get("assumption").length) out.push(`It assumes ${join(get("assumption").map((n) => `${n.label} (${n.by})`))}.`);
  if (get("choice").length) out.push(`It tries ${join(labels("choice"))}.`);
  if (get("elided").length) out.push(`(${get("elided")[0]!.label}.)`);
  for (const n of get("absence")) out.push(`${cap1(n.label)}; ${n.detail}.`);
  for (const k of seq) {
    const n = g.node(k);
    if (n.type !== "step") continue;
    const from = g.into(k).filter((e) => e.role === "premise").map((e) => g.node(e.source).label);
    const why = from.length ? `From ${join(from)}, ` : "";
    const by = `the ${n.by}` + (n.by.includes(",") ? "," : "");
    out.push(`${why}${why ? by : cap1(by)} gives ${n.label}.`);
  }
  if (get("search").length) {
    const laws = labels("law");
    const defs = labels("definition", "axiom", "foundation", "lemma");
    const have = [...(laws.length ? [`the law${laws.length === 1 ? "" : "s"} ${join(laws)}`] : []), ...(defs.length ? [`the statement${defs.length === 1 ? "" : "s"} ${join(defs)}`] : [])];
    out.push("Untrusted code searches for an answer" + (have.length ? `, using ${have.join(" and ")}.` : "."));
  }
  for (const n of get("instance")) out.push(`It finds an instance: ${n.label}.`);
  if (get("certificate").length) out.push("It finds an algebraic certificate, a proof that can be multiplied out.");
  for (const n of get("clash")) out.push(`${join(labels("fact", "assumption"))}: ${n.label}.`);
  for (const n of get("check")) out.push(`Trusted check: ${n.label}.`);
  for (const n of get("value")) out.push(`Answer: ${n.label}.`);
  for (const n of get("unsat")) {
    out.push(`${cap1(n.label)}. ` + (roles.has("claims") ? "Nothing re-checked this; with --strict the answer would be UNKNOWN." : "The value is checked; that there is no other rests on the solver."));
  }
  for (const n of get("reason")) out.push(`It is not settled: ${n.label}.`);
  if (get("missing").length) out.push(`What is missing: ${join(labels("missing"))}` + (get("option").length ? " (any one way is enough)." : "."));
  const result = get("result");
  if (!result.length) for (const n of get("verdict")) out.push(MEANING[n.label] ?? `Result: ${n.label}.`);
  if (result.length) {
    const all = get("verdict");
    const kinds = [...new Set(all.map((v) => v.label))];
    out = [...new Set(out)];
    return [...out, `${all.length} verdicts converge: ` + kinds.map((x) => `${all.filter((v) => v.label === x).length} ${x}`).join(", ") + ".", `${cap1(result[0]!.label)}.`];
  }
  return [...out, ...get("expect").map((n) => `${cap1(n.label)}.`)];
}
