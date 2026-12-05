/**
 * One self-contained HTML page that plays OVGraph bundles in the React Flow player
 * (viewer/flow.js, built from explorer/flow on the web branch). No server is needed to
 * open it; `ovb view` serves the same page. Untrusted presentation code.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Bundle } from "./index.ts";
import { escape } from "./pyfmt.ts";

const DIR = join(import.meta.dir, "..", "..", "viewer");
const asset = (name: string) => readFileSync(join(DIR, name), "utf8");
/** Inline text must not close its own element; `<\/` means `</` inside a JS string. */
const inline = (s: string, tag: string) => s.replaceAll(`</${tag}`, `<\\/${tag}`);

const STYLE = `
:root { color-scheme: light dark;
  --bg: #f6f7f8; --pane: #ffffff; --sunk: #eef0f2; --line: #d9dde2; --ink: #1a2027; --soft: #56606c;
  --accent: #0b62a8; --pick: #e3eefa; --ok: #12724a; --bad: #b3261e; --wait: #8a5a00; --clash: #6f3fa8; --off: #68727e;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
@media (prefers-color-scheme: dark) { :root {
  --bg: #11151a; --pane: #171c22; --sunk: #1e252d; --line: #2c353f; --ink: #e4e9ee; --soft: #9aa6b3;
  --accent: #6cb3f0; --pick: #1d3247; --ok: #57c795; --bad: #ff8a80; --wait: #e5b454; --clash: #c39bf0; --off: #8c98a5; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 14px/1.5 var(--sans); }
main { max-width: 1280px; margin: 0 auto; padding: 18px 22px 40px; }
header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 14px; margin-bottom: 12px; }
h1 { font-size: 17px; margin: 0; } h2 { font-size: 14px; margin: 18px 0 6px; }
.soft { color: var(--soft); }
select { font: inherit; padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--pane); color: var(--ink); max-width: 100%; }
.v { font-weight: 700; } .v-PROVEN { color: var(--ok); } .v-REFUTED { color: var(--bad); } .v-UNKNOWN { color: var(--wait); } .v-INCONSISTENT { color: var(--clash); }
ol { margin: 0; padding-left: 22px; } li { margin: 2px 0; }
`;

const SCRIPT = `
const G = JSON.parse(document.getElementById("ov-graphs").textContent);
const pick = document.getElementById("pick"), host = document.getElementById("flow");
const verdictOf = (g) => (g.nodes.find((n) => n.type === "verdict") || {}).label || "";
G.forEach((g, i) => { const o = document.createElement("option"); o.value = i; o.textContent = verdictOf(g) + "  " + g.title; pick.append(o); });
pick.hidden = G.length < 2;
function show(i) {
  const g = G[i], v = verdictOf(g), badge = document.getElementById("verdict");
  document.getElementById("title").textContent = g.title;
  badge.textContent = v; badge.className = "v v-" + v;
  document.getElementById("story").replaceChildren(...g.story.map((s) => Object.assign(document.createElement("li"), { textContent: s })));
  window.OVFlow.unmount(host);
  window.OVFlow.mount(host, g);
}
pick.addEventListener("change", () => show(Number(pick.value)));
if (G.length) show(0);
`;

/** The page, with every asset and the bundles inline. */
export function page(bundles: readonly Bundle[], title = "OpenVerifiers graph"): string {
  const data = JSON.stringify(bundles).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
<style>${inline(asset("xyflow.css"), "style")}</style>
<style>${inline(asset("flow.css"), "style")}</style>
</head><body><main>
<header><h1 id="title"></h1><span id="verdict"></span><select id="pick" aria-label="Question"></select>
<span class="soft">${bundles.length} graph${bundles.length === 1 ? "" : "s"}, computed by the Bun kernel after the checker accepted the trace</span></header>
<div id="flow"></div>
<h2>In plain words</h2><ol id="story"></ol>
</main>
<script type="application/json" id="ov-graphs">${data}</script>
<script>${inline(asset("flow.js"), "script")}</script>
<script>${SCRIPT}</script>
</body></html>
`;
}
