/**
 * The OVGraph model: node types, edge roles, and the validity rules V1 to V7 of
 * docs/DIAGRAMS.md. Port of `graph/model.py`. A graph is plain data once built
 * (`toJson`). Untrusted: it describes a run, it decides nothing.
 */

export const VERSION = "1.0";
export const KINDS = ["run", "answer", "check", "whole", "target", "package", "domains"] as const;

/** zone -> its node types; the zone says who vouches for a node. */
export const ZONES: Record<string, readonly string[]> = {
  source: ["query", "fact", "assumption", "choice", "given"],
  library: ["law", "definition", "axiom", "foundation", "lemma", "package"],
  derived: ["step"],
  search: ["search", "instance", "certificate", "unsat"],
  check: ["check", "absence", "clash"],
  answer: ["value", "option", "missing", "reason", "theorem", "verdict", "expect", "result", "error"],
  flow: ["stage", "elided"],
};
export const ZONE_OF: Record<string, string> = Object.fromEntries(Object.entries(ZONES).flatMap(([z, ts]) => ts.map((t) => [t, z])));

export const STATEMENTS = ["law", "definition", "axiom", "foundation", "lemma"] as const;
const GIVEN = ["fact", "assumption", "choice"];

/** role -> [allowed source types, allowed target types] */
export const ROLES: Record<string, readonly [readonly string[], readonly string[]]> = {
  premise: [[...GIVEN, "step", "absence"], ["step", "value", "check"]],
  negates: [["step"], ["absence"]],
  asks: [["query", "given"], ["step", "value", "search", "check", "clash", "verdict", "missing", "option", "reason"]],
  uses: [STATEMENTS, ["search", "check", "theorem"]],
  proposes: [["search"], ["instance", "certificate", "unsat", "value", "reason"]],
  submits: [["instance", "certificate", "step", "value"], ["check"]],
  establishes: [["check", "absence", "clash"], ["value", "verdict"]],
  claims: [["unsat"], ["verdict"]],
  completes: [["unsat"], ["verdict"]],
  answers: [["value", "step", "theorem"], ["verdict"]],
  needs: [["missing"], ["option", "verdict"]],
  blocks: [["option", "reason", "missing", "error"], ["verdict"]],
  clashes: [[...GIVEN, "step"], ["clash"]],
  judged: [["verdict"], ["expect"]],
  converges: [["verdict", "expect"], ["result"]],
  flows: [["stage", "error"], ["stage", "error", "verdict"]],
  elides: [["elided"], Object.keys(ZONE_OF)],
  imports: [["package"], ["package"]],
  states: [["package", ...STATEMENTS], ["theorem", "package", ...STATEMENTS]],
};
/** Types that must have something behind them (V5). */
export const SUPPORTED = new Set(["step", "value", "instance", "certificate", "unsat", "check", "clash", "verdict", "expect", "result"]);

export interface Node {
  id: string;
  type: string;
  label: string;
  /** The rule or tool behind it. */
  by: string;
  detail: string;
  file: string;
  line: number;
  trust: string[];
}

export interface Edge {
  readonly source: string;
  readonly target: string;
  readonly role: string;
}

export type NodeMore = Partial<Pick<Node, "by" | "detail" | "file" | "line" | "trust">>;

export const zoneOf = (n: Pick<Node, "type">): string => ZONE_OF[n.type]!;

const edgeKey = (s: string, t: string, r: string) => `${s.length}:${s}${t.length}:${t}${r}`;

export class Graph {
  /** Insertion-ordered, as Python's dict. */
  nodes = new Map<string, Node>();
  edges: Edge[] = [];
  private linked = new Set<string>();

  constructor(
    public kind: string,
    public title: string,
    public file = "",
    public line = 0,
    public view = "simple",
  ) {}

  /** Add a node once; the same id twice is the same node. */
  add(id: string, type: string, label: string, more: NodeMore = {}): string {
    if (!this.nodes.has(id)) {
      this.nodes.set(id, { id, type, label, by: more.by ?? "", detail: more.detail ?? "", file: more.file ?? "", line: more.line ?? 0, trust: more.trust ?? [] });
    }
    return id;
  }

  link(source: string, target: string, role: string): void {
    const k = edgeKey(source, target, role);
    if (!this.linked.has(k)) {
      this.linked.add(k);
      this.edges.push({ source, target, role });
    }
  }

  into(id: string): Edge[] {
    return this.edges.filter((e) => e.target === id);
  }

  verdict(): Node | undefined {
    for (const n of this.nodes.values()) if (n.type === "verdict") return n;
    return undefined;
  }

  node(id: string): Node {
    return this.nodes.get(id)!;
  }

  toJson(): GraphJson {
    const nodes: NodeJson[] = [];
    for (const n of this.nodes.values()) {
      const d: NodeJson = { id: n.id, type: n.type, label: n.label };
      if (n.by) d.by = n.by;
      if (n.detail) d.detail = n.detail;
      if (n.file) d.file = n.file;
      if (n.line) d.line = n.line;
      d.zone = zoneOf(n);
      if (n.trust.length) d.trust = [...n.trust];
      nodes.push(d);
    }
    return {
      version: VERSION,
      kind: this.kind,
      title: this.title,
      view: this.view,
      file: this.file,
      line: this.line,
      nodes,
      edges: this.edges.map((e) => ({ from: e.source, to: e.target, role: e.role })),
    };
  }
}

export interface NodeJson {
  id: string;
  type: string;
  label: string;
  by?: string;
  detail?: string;
  file?: string;
  line?: number;
  zone?: string;
  trust?: string[];
}

export interface GraphJson {
  version: string;
  kind: string;
  title: string;
  view: string;
  file: string;
  line: number;
  nodes: NodeJson[];
  edges: { from: string; to: string; role: string }[];
}

export function fromJson(d: GraphJson): Graph {
  if (d.version !== VERSION) throw new Error(`OVGraph version ${JSON.stringify(d.version)}; this library reads ${VERSION}`);
  const g = new Graph(d.kind, d.title, d.file, d.line, d.view);
  for (const n of d.nodes) g.add(n.id, n.type, n.label, { by: n.by, detail: n.detail, file: n.file, line: n.line, trust: n.trust ?? [] });
  for (const e of d.edges) g.link(e.from, e.to, e.role);
  return g;
}

/** Node ids, support first (stable); null if the graph has a cycle. */
export function order(g: Graph): string[] | null {
  const left = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const k of g.nodes.keys()) {
    left.set(k, 0);
    out.set(k, []);
  }
  for (const e of g.edges) {
    left.set(e.target, left.get(e.target)! + 1);
    out.get(e.source)!.push(e.target);
  }
  const ready = [...left].filter(([, c]) => c === 0).map(([k]) => k);
  const done: string[] = [];
  for (let i = 0; i < ready.length; i++) {
    const n = ready[i]!;
    done.push(n);
    for (const t of out.get(n)!) {
      const c = left.get(t)! - 1;
      left.set(t, c);
      if (c === 0) ready.push(t);
    }
  }
  return done.length === g.nodes.size ? done : null;
}

/** Every node with a path to one of `goals` (the goals included). */
export function reaching(g: Graph, goals: Iterable<string>): Set<string> {
  const back = new Map<string, string[]>([...g.nodes.keys()].map((k) => [k, []]));
  for (const e of g.edges) back.get(e.target)!.push(e.source);
  const seen = new Set(goals);
  const todo = [...seen];
  while (todo.length) {
    for (const s of back.get(todo.pop()!)!) {
      if (!seen.has(s)) {
        seen.add(s);
        todo.push(s);
      }
    }
  }
  return seen;
}

const showEdge = (e: Edge) => `Edge(source='${e.source}', target='${e.target}', role='${e.role}')`;

/** Every violation of V1 to V7; an empty list means valid. */
export function validate(g: Graph): string[] {
  const bad: string[] = [];
  if (!(KINDS as readonly string[]).includes(g.kind)) bad.push(`V1 unknown kind '${g.kind}'`);
  for (const [k, n] of g.nodes) if (n.id !== k || !(n.type in ZONE_OF) || !n.label) bad.push(`V1 node '${k}': id, type or label`);
  for (const e of g.edges) if (!g.nodes.has(e.source) || !g.nodes.has(e.target) || !(e.role in ROLES)) bad.push(`V1 edge ${showEdge(e)}`);
  if (new Set(g.edges.map((e) => edgeKey(e.source, e.target, e.role))).size !== g.edges.length) bad.push("V1 a repeated edge");
  if (bad.length) return bad; // the other rules need a well-formed graph
  if (order(g) === null) bad.push("V2 a cycle");
  const sources = new Set(g.edges.map((e) => e.source));
  const sinks = [...g.nodes.keys()].filter((n) => !sources.has(n));
  if (g.kind !== "package" && g.kind !== "domains") {
    if (sinks.length !== 1) bad.push(`V3 ${sinks.length} sinks: [${sinks.slice(0, 4).map((s) => `'${s}'`).join(", ")}]`);
    const reach = reaching(g, sinks.slice(0, 1));
    const lost = [...g.nodes.keys()].filter((n) => !reach.has(n)).sort();
    if (lost.length) bad.push(`V3 no path to the conclusion: [${lost.slice(0, 4).map((s) => `'${s}'`).join(", ")}]`);
  }
  for (const e of g.edges) {
    const [a, b] = ROLES[e.role]!;
    const s = g.node(e.source).type;
    const t = g.node(e.target).type;
    if (!a.includes(s) || !b.includes(t)) bad.push(`V4 ${e.role} from ${s} to ${t}`);
  }
  for (const n of g.nodes.values()) if (SUPPORTED.has(n.type) && !g.into(n.id).length) bad.push(`V5 ${n.type} '${n.id}' has no support`);
  if (!["run", "package", "domains"].includes(g.kind)) {
    for (const v of [...g.nodes.values()].filter((n) => n.type === "verdict")) {
      const into = g.into(v.id);
      const roles = new Set(into.map((e) => e.role));
      if (roles.has("elides")) continue; // a simple view cut what leads to it
      const near = new Set([...into.filter((e) => e.role === "answers").map((e) => e.source), v.id]);
      if (v.trust.includes("kernel") && !g.edges.some((e) => e.role === "establishes" && near.has(e.target))) bad.push("V6 kernel trust without an establishes edge");
      if (v.trust.includes("z3_unsat") !== roles.has("claims")) bad.push("V6 z3_unsat and claims edges do not match");
      const settles = ["establishes", "claims", "answers"].some((r) => roles.has(r));
      if (v.label === "UNKNOWN" && (!(roles.has("blocks") || roles.has("needs")) || settles)) bad.push(`V7 UNKNOWN with [${[...roles].sort().map((r) => `'${r}'`).join(", ")}]`);
    }
  }
  return bad;
}
