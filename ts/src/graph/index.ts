/**
 * OVGraph for Bun: the graph model, its validity rules, timeline, layout and drawings.
 * Untrusted presentation code: graphs are computed after the verdicts and change none.
 */

import type { Graph, GraphJson } from "./model.ts";
import { type Box, layout, story } from "./render.ts";
import { type Frame, timeline } from "./timeline.ts";

export * from "./model.ts";
export { EDGE_WORDS, MEANING, NAMES, heading, layout, mermaid, story, svg } from "./render.ts";
export { PHASES, checkTimeline, sentence, timeline, type Frame } from "./timeline.ts";

export interface Bundle extends GraphJson {
  story: string[];
  timeline: Frame[];
  layout: Record<string, Box>;
}

/** Everything a viewer needs, as plain data: the graph, its story, timeline and layout. */
export function bundle(g: Graph): Bundle {
  return { ...g.toJson(), story: story(g), timeline: timeline(g), layout: layout(g) };
}
export { LIMIT, REASONS, answerGraph, factText, questions, showAtom, showTerm, simplify, type AnswerOptions } from "./build.ts";
