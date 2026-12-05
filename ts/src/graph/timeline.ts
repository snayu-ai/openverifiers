/**
 * The timeline of an OVGraph: the order in which a run builds it. Port of
 * `graph/timeline.py`. Frames are an order, not durations. Untrusted; reads only the graph.
 */

import { type Graph, type Node, STATEMENTS } from "./model.ts";
import { heading } from "./render.ts";

export const PHASES = ["flow", "ask", "given", "derive", "search", "replay", "check", "answer", "judge"] as const;
const PHASE: Record<string, string> = {
  query: "ask", given: "ask", fact: "given", assumption: "given", choice: "given", elided: "given", package: "given",
  ...Object.fromEntries(STATEMENTS.map((s) => [s, "given"])),
  absence: "derive", step: "derive", search: "search", instance: "search", certificate: "search", unsat: "search",
  reason: "search", missing: "search", option: "search", check: "check", clash: "check", value: "answer",
  theorem: "answer", verdict: "answer", expect: "judge", result: "judge", stage: "flow", error: "flow",
};
const KIND_INDEX = new Map(Object.keys(PHASE).map((k, i) => [k, i]));
/** Kinds of node that light together (a file states its facts at once; a solver has no order). */
const TOGETHER = new Set(["fact", "assumption", "choice", "given", "missing", "package", ...STATEMENTS]);
const REPLAYS = 24; // most replay frames of one check

export interface Frame {
  phase: string;
  say: string;
  nodes: string[];
  /** indices into the graph's edges */
  edges: number[];
  replay: string[];
}

/** One node in one plain sentence. */
export function sentence(g: Graph, n: Node): string {
  if (n.type === "step") {
    const frm = g.into(n.id).filter((e) => e.role === "premise").map((e) => g.node(e.source).label);
    return `The ${n.by} gives ${n.label}` + (frm.length ? `, from ${frm.join(" and ")}` : "");
  }
  if (n.type === "stage") return n.detail ? `${n.label}: ${n.detail}` : n.label;
  if (n.type === "error") return `Refused with ${n.by}: ${n.label}`;
  if (["query", "verdict", "expect", "result", "absence", "check", "unsat"].includes(n.type)) {
    return n.type === "query" || n.type === "verdict" ? `${heading(n)}: ${n.label}` : n.label;
  }
  return `${heading(n)}: ${n.label}`;
}

function number(k: string, i: number): number {
  const m = /s(\d+)$/.exec(k);
  return m ? Number(m[1]) : i;
}

/** What the trusted checker re-examines, in order. */
function goesOver(g: Graph, check: string, done: string[], at: Map<string, number>): string[] {
  const back = new Map<string, string[]>([...g.nodes.keys()].map((k) => [k, []]));
  for (const e of g.edges) if (e.role !== "asks") back.get(e.target)!.push(e.source);
  const seen = new Set<string>();
  const todo = [check];
  while (todo.length) {
    for (const s of back.get(todo.pop()!)!) {
      if (!seen.has(s) && g.node(s).type !== "check") {
        seen.add(s);
        todo.push(s);
      }
    }
  }
  const handed = done.filter((k) => seen.has(k) && ["instance", "certificate"].includes(g.node(k).type));
  if (handed.length) return [...handed, ...done.filter((k) => seen.has(k) && (STATEMENTS as readonly string[]).includes(g.node(k).type))];
  const kinds = ["fact", "assumption", "choice", "absence", "step", "value"];
  const found = done.filter((k) => seen.has(k) && kinds.includes(g.node(k).type));
  return found.sort((a, b) => number(a, at.get(a)!) - number(b, at.get(b)!) || at.get(a)! - at.get(b)!);
}

type Rank = [number, number, number, string];
const less = (a: Rank, b: Rank) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0);

/** A binary min-heap, as Python's heapq. */
class Heap {
  private h: Rank[] = [];
  get size() {
    return this.h.length;
  }
  push(x: Rank) {
    const h = this.h;
    h.push(x);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(h[i]!, h[p]!) >= 0) break;
      [h[i], h[p]] = [h[p]!, h[i]!];
      i = p;
    }
  }
  pop(): Rank {
    const h = this.h;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && less(h[l]!, h[m]!) < 0) m = l;
        if (r < h.length && less(h[r]!, h[m]!) < 0) m = r;
        if (m === i) break;
        [h[i], h[m]] = [h[m]!, h[i]!];
        i = m;
      }
    }
    return top;
  }
}

/** Frames that light every node once, support first (T1 to T5). */
export function timeline(g: Graph): Frame[] {
  const left = new Map<string, number>();
  const out = new Map<string, string[]>();
  const at = new Map<string, number>();
  [...g.nodes.keys()].forEach((k, i) => {
    left.set(k, 0);
    out.set(k, []);
    at.set(k, i);
  });
  for (const e of g.edges) {
    left.set(e.target, left.get(e.target)! + 1);
    out.get(e.source)!.push(e.target);
  }
  const rank = (k: string): Rank => {
    const n = g.node(k);
    const step = n.type === "step" ? number(k, at.get(k)!) : 0;
    return [PHASES.indexOf(PHASE[n.type] as (typeof PHASES)[number]), step || KIND_INDEX.get(n.type)!, at.get(k)!, k];
  };
  // The order of ties never matters: at[k] is unique, so a plain heap gives heapq's order.
  const heap = new Heap();
  for (const [k, c] of left) if (c === 0) heap.push(rank(k));
  const frames: Frame[] = [];
  const done: string[] = [];
  while (heap.size) {
    const k = heap.pop()[3];
    const n = g.node(k);
    const phase = PHASE[n.type]!;
    if (n.type === "check") {
      const over = goesOver(g, k, done, at);
      const size = Math.max(1, Math.ceil(over.length / REPLAYS));
      for (let i = 0; i < over.length; i += size) {
        const part = over.slice(i, i + size);
        frames.push({
          phase: "replay",
          say: "The trusted checker goes over: " + part.slice(0, 3).map((x) => g.node(x).label).join("; ") + (part.length <= 3 ? "" : `; ${part.length - 3} more`),
          nodes: [],
          edges: [],
          replay: part,
        });
      }
    }
    const last = frames[frames.length - 1];
    if (
      last &&
      last.nodes.length &&
      TOGETHER.has(n.type) &&
      g.node(last.nodes[last.nodes.length - 1]!).type === n.type &&
      last.phase === phase &&
      !g.into(k).some((e) => last.nodes.includes(e.source))
    ) {
      last.nodes.push(k);
    } else frames.push({ phase, say: sentence(g, n), nodes: [k], edges: [], replay: [] });
    done.push(k);
    for (const t of out.get(k)!) {
      const c = left.get(t)! - 1;
      left.set(t, c);
      if (c === 0) heap.push(rank(t));
    }
  }
  for (const f of frames) {
    const lit = new Set(f.nodes);
    f.edges = g.edges.flatMap((e, i) => (lit.has(e.target) ? [i] : []));
    if (f.nodes.length > 1) {
      const names = f.nodes.map((k) => g.node(k).label);
      const kind = heading({ type: g.node(f.nodes[0]!).type, by: "" });
      f.say = `${kind}: ` + names.slice(0, 4).join("; ") + (names.length > 4 ? `; ${names.length - 4} more` : "");
    }
  }
  return frames;
}

/** Every violation of T1 to T5; an empty list means the timeline is valid. */
export function checkTimeline(g: Graph, frames: Frame[]): string[] {
  const bad: string[] = [];
  const when = new Map<string, number>();
  frames.forEach((f, i) => f.nodes.forEach((k) => when.set(k, i)));
  const lit = frames.flatMap((f) => f.nodes).sort();
  const all = [...g.nodes.keys()].sort();
  if (lit.length !== all.length || lit.some((k, i) => k !== all[i])) return ["T1 every node lights exactly once"];
  if (g.edges.some((e) => when.get(e.source)! >= when.get(e.target)!)) bad.push("T2 a node lights before its support");
  const edges = frames.flatMap((f) => f.edges).sort((a, b) => a - b);
  if (edges.length !== g.edges.length || edges.some((x, i) => x !== i) || frames.some((f, j) => f.edges.some((i) => when.get(g.edges[i]!.target) !== j))) {
    bad.push("T3 an edge lights with the node it supports");
  }
  frames.forEach((f, j) => {
    if (!(PHASES as readonly string[]).includes(f.phase) || Boolean(f.nodes.length) === Boolean(f.replay.length)) bad.push(`T4 frame ${j} lights or replays, not both`);
    if (f.replay.some((k) => !(when.get(k)! < j))) bad.push(`T4 frame ${j} replays a node that is not lit yet`);
  });
  const checked = new Set(frames.flatMap((f) => f.replay));
  const trusted = [...g.nodes.values()].some((n) => n.type === "check");
  if (checked.size && !trusted) bad.push("T5 a replay without a trusted check");
  if ([...checked].some((k) => ["unsat", "search"].includes(g.node(k).type))) bad.push("T5 a solver's word is never replayed");
  return bad;
}
