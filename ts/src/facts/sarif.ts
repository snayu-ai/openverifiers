/**
 * sarif adapter: static-analysis findings from a SARIF 2.1.0 file for one commit.
 *
 * Emits finding(c, {str rule}, {str file}, line, level) for every result and sarif_clean(c, tool)
 * for every run that has no error-level result (tool is the driver name made into a symbol).
 * level: the result's own level, else its rule's defaultConfiguration.level, else "warning" (the
 * SARIF default); a result whose kind is present and not "fail" counts as "none". A missing line
 * is 0, a missing file is "(unknown)". Suppressed results are still reported. A file that is
 * not SARIF 2.1.0 is an error.
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult, FactRecord } from "./types.ts";
import { ADAPTER_VERSION, absPath, commitSym, fail, isRecord, message, readBytes, recorder, symbolize, text, type NowInput } from "./util.ts";

export interface SarifInput {
  file: string;
  commit: string;
  now?: NowInput;
}

const LEVELS = new Set(["error", "warning", "note", "none"]);

export const sarifAdapter: Adapter<SarifInput> = {
  name: "sarif",
  version: ADAPTER_VERSION,
  async collect(input): Promise<AdapterResult> {
    if (!input || typeof input.file !== "string" || !input.file) return fail("sarif", "input.file must be a non-empty string");
    let c: string;
    try {
      c = commitSym(input.commit);
    } catch (e) {
      return fail("sarif", message(e));
    }
    const read = await readBytes(input.file);
    if ("error" in read) return fail("sarif", read.error);
    try {
      const doc: unknown = JSON.parse(text(read.bytes));
      if (!isRecord(doc) || doc.version !== "2.1.0" || !Array.isArray(doc.runs)) throw new Error("not a SARIF 2.1.0 file (need version 2.1.0 and runs)");
      const rec = recorder("sarif", input.now);
      const hash = sha256(read.bytes);
      const uri = `file:${absPath(input.file)}`;
      const facts: FactRecord[] = [];
      for (const run of doc.runs) {
        if (!isRecord(run)) throw new Error("a run is not an object");
        const driver = isRecord(run.tool) && isRecord(run.tool.driver) ? run.tool.driver : undefined;
        const toolName = driver && typeof driver.name === "string" && driver.name ? driver.name : undefined;
        if (!toolName) throw new Error("a run has no tool.driver.name");
        const rules = driver && Array.isArray(driver.rules) ? driver.rules : [];
        const results = Array.isArray(run.results) ? run.results : [];
        let errors = 0;
        for (const r of results) {
          if (!isRecord(r)) throw new Error("a result is not an object");
          const rule = typeof r.ruleIndex === "number" && isRecord(rules[r.ruleIndex]) ? (rules[r.ruleIndex] as Record<string, unknown>) : undefined;
          const ruleId = typeof r.ruleId === "string" && r.ruleId ? r.ruleId : rule && typeof rule.id === "string" ? rule.id : "unknown";
          const defLevel = rule && isRecord(rule.defaultConfiguration) ? rule.defaultConfiguration.level : undefined;
          let level = typeof r.level === "string" ? r.level : typeof defLevel === "string" ? defLevel : "warning";
          if (!LEVELS.has(level)) throw new Error(`unknown result level ${JSON.stringify(level)}`);
          if (typeof r.kind === "string" && r.kind !== "fail") level = "none";
          if (level === "error") errors++;
          const loc = Array.isArray(r.locations) && isRecord(r.locations[0]) ? r.locations[0] : undefined;
          const phys = loc && isRecord(loc.physicalLocation) ? loc.physicalLocation : undefined;
          const art = phys && isRecord(phys.artifactLocation) ? phys.artifactLocation : undefined;
          const file = art && typeof art.uri === "string" && art.uri ? art.uri : "(unknown)";
          const region = phys && isRecord(phys.region) ? phys.region : undefined;
          const line = region && typeof region.startLine === "number" && Number.isSafeInteger(region.startLine) && region.startLine > 0 ? region.startLine : 0;
          facts.push(rec("finding", [c, { str: ruleId }, { str: file }, line, level], uri, hash));
        }
        if (errors === 0) facts.push(rec("sarif_clean", [c, symbolize(toolName.toLowerCase())], uri, hash));
      }
      return { facts, errors: [] };
    } catch (e) {
      return fail("sarif", message(e));
    }
  },
};
