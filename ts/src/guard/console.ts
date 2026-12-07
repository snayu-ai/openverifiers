/**
 * The local console (GUARD.md section 7): decisions, pending approvals with approve and deny,
 * and each receipt with its facts, sources, Guard's replay and its answer graph. The page
 * holds no data: its script calls /v1 with the token the user types (kept in sessionStorage).
 * Every value is put in the page with textContent; the graph SVG is shown through an <img>,
 * where scripts never run. Untrusted presentation code.
 */

const STYLE = `
:root { color-scheme: light dark; --bg:#f6f7f8; --pane:#fff; --line:#d9dde2; --ink:#1a2027; --soft:#56606c;
  --ok:#12724a; --bad:#b3261e; --wait:#8a5a00; --accent:#0b62a8;
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace; --sans: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
@media (prefers-color-scheme: dark) { :root { --bg:#11151a; --pane:#171c22; --line:#2c353f; --ink:#e4e9ee; --soft:#9aa6b3;
  --ok:#57c795; --bad:#ff8a80; --wait:#e5b454; --accent:#6cb3f0; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.5 var(--sans); }
main { max-width:1200px; margin:0 auto; padding:18px 22px 48px; }
header { display:flex; flex-wrap:wrap; gap:8px 16px; align-items:center; margin-bottom:8px; }
h1 { font-size:18px; margin:0; } h2 { font-size:15px; margin:22px 0 8px; } h3 { font-size:14px; margin:14px 0 6px; }
.soft { color:var(--soft); } .mono { font-family:var(--mono); font-size:12.5px; }
input, button { font:inherit; padding:4px 8px; border:1px solid var(--line); border-radius:6px; background:var(--pane); color:var(--ink); }
button { cursor:pointer; } button.ok { border-color:var(--ok); color:var(--ok); } button.bad { border-color:var(--bad); color:var(--bad); }
table { width:100%; border-collapse:collapse; background:var(--pane); border:1px solid var(--line); }
th, td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-weight:600; color:var(--soft); font-size:12.5px; }
.d-allow { color:var(--ok); font-weight:700; } .d-block { color:var(--bad); font-weight:700; } .d-hold { color:var(--wait); font-weight:700; }
a { color:var(--accent); cursor:pointer; text-decoration:underline; }
.card { background:var(--pane); border:1px solid var(--line); border-radius:8px; padding:12px 14px; margin:8px 0; }
.graph { overflow:auto; background:#fff; border:1px solid var(--line); border-radius:8px; padding:8px; }
.err { color:var(--bad); } .small { font-size:12px; font-weight:600; } .mode-shadow { color:var(--wait); font-style:italic; }
form.inline, div.inline { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined && text !== null) e.textContent = String(text); if (cls) e.className = cls; return e; };
const token = () => sessionStorage.getItem("guardToken") || "";
async function api(path, opts = {}, bearer) {
  const r = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), authorization: "Bearer " + (bearer || token()), "content-type": "application/json" } });
  if (r.status === 401) throw new Error("token refused (401)");
  return r;
}
function status(msg, bad) { const s = $("status"); s.textContent = msg; s.className = bad ? "err" : "soft"; }
function cell(tr, text, cls) { const td = el("td", text, cls); tr.append(td); return td; }

async function loadDecisions() {
  const r = await api("/v1/decisions?limit=100");
  const { decisions } = await r.json();
  const body = $("decisions"); body.replaceChildren();
  for (const d of decisions) {
    const tr = el("tr");
    cell(tr, d.at.replace("T", " ").replace(/\\.\\d+Z$/, "Z"), "mono");
    cell(tr, d.kind + " " + d.type);
    cell(tr, d.target, "mono");
    cell(tr, d.actor);
    if (d.mode === "shadow") {
      const td = cell(tr, "", "");
      td.append(el("span", d.decision, "d-" + d.decision), el("div", "shadow: would " + d.wouldBe, "d-" + d.wouldBe + " small"));
    } else cell(tr, d.decision, "d-" + d.decision);
    cell(tr, d.mode, d.mode === "shadow" ? "mode-shadow" : "soft");
    cell(tr, [...d.reasons, ...d.missing.map((m) => "missing " + m)].join(", "));
    const td = cell(tr, "");
    if (d.receiptId) { const a = el("a", d.receiptId, "mono"); a.addEventListener("click", () => showReceipt(d.receiptId)); td.append(a); }
    cell(tr, d.ms.toFixed(1) + " ms", "soft");
    const otd = cell(tr, "");
    if (d.override) otd.append(el("div", "overridden by " + d.override.by + ": " + d.override.reason, "err"));
    else if (d.wouldBe === "block" || d.wouldBe === "hold") {
      const b = el("button", "Mark wrong", "bad"); b.type = "button";
      b.addEventListener("click", () => override(d, otd));
      otd.append(b);
    }
    body.append(tr);
  }
  if (!decisions.length) { const tr = el("tr"); const td = el("td", "No decisions yet.", "soft"); td.colSpan = 10; tr.append(td); body.append(tr); }
}

async function override(d, host) {
  const approverToken = $("approverToken").value;
  const by = $("approverName").value;
  if (!approverToken || !/^[A-Za-z0-9_.@-]{1,100}$/.test(by)) { status("To mark a decision wrong, enter the approver token and your name above.", true); return; }
  const reason = prompt("Why was this " + d.wouldBe + " wrong?");
  if (!reason || !reason.trim()) return;
  try {
    const r = await api("/v1/decisions/" + d.id + "/override", { method: "POST", body: JSON.stringify({ reason, by }) }, approverToken);
    const out = await r.json();
    if (!r.ok) host.replaceChildren(el("span", out.error || "failed", "err"));
    await refresh();
  } catch (e) { status(e.message, true); }
}

async function loadApprovals() {
  const r = await api("/v1/approvals?state=pending");
  const { approvals } = await r.json();
  const host = $("approvals"); host.replaceChildren();
  if (!approvals.length) host.append(el("p", "Nothing waiting for approval.", "soft"));
  for (const a of approvals) {
    const card = el("div", null, "card");
    const q = a.request;
    card.append(el("div", q.kind + " " + q.type + " on " + q.target + (q.actor ? " by " + q.actor : ""), ""));
    card.append(el("div", "args: " + JSON.stringify(q.args), "mono"));
    card.append(el("div", "needs approval because: " + a.reasons.join(", "), ""));
    card.append(el("div", a.id + " · " + a.action + " · since " + a.createdAt, "mono soft"));
    const form = el("form", null, "inline");
    const who = el("input"); who.placeholder = "your name (a label)"; who.required = true; who.pattern = "[A-Za-z0-9_.@-]{1,100}";
    const yes = el("button", "Approve", "ok"); yes.type = "button";
    const no = el("button", "Deny", "bad"); no.type = "button";
    const msg = el("span", "", "soft");
    const send = async (approve) => {
      if (!who.reportValidity()) return;
      const approverToken = $("approverToken").value;
      if (!approverToken) { msg.textContent = "Enter the approver token above first."; return; }
      try {
        const r = await api("/v1/approvals/" + a.id, { method: "POST", body: JSON.stringify({ approve, approver: who.value }) }, approverToken);
        const out = await r.json();
        msg.textContent = r.ok ? (approve ? "Approved. The agent's next check of the same request is allowed." : "Denied.") : (out.error || "failed");
        await refresh();
      } catch (e) { msg.textContent = e.message; }
    };
    yes.addEventListener("click", () => send(true)); no.addEventListener("click", () => send(false));
    form.append(who, yes, no, msg); card.append(form); host.append(card);
  }
}

async function showReceipt(id) {
  const host = $("receipt"); host.replaceChildren(el("p", "Loading " + id + "...", "soft"));
  try {
    const [r, v, g] = await Promise.all([api("/v1/receipts/" + id), api("/v1/receipts/" + id + "/verify"), api("/v1/receipts/" + id + "/graph")]);
    const rc = await r.json(); const ver = await v.json();
    host.replaceChildren();
    const card = el("div", null, "card");
    const h = el("h3"); h.append(el("span", rc.decision, "d-" + rc.decision), el("span", "  " + rc.request.kind + " " + rc.request.type + " on " + rc.request.target));
    card.append(h);
    if (rc.mode === "shadow") card.append(el("div", "Shadow mode: the agent was told allow; this receipt records the real decision (" + rc.decision + "), which was not enforced.", "mode-shadow"));
    card.append(el("div", "receipt " + rc.id + " · issued " + rc.issuedAt + (rc.validUntil ? " · valid until " + rc.validUntil : ""), "mono soft"));
    card.append(el("div", "policy " + rc.bundle.name + " " + rc.bundle.version + " · " + rc.bundle.policyHash, "mono soft"));
    card.append(el("div", "verdict on allowed(" + rc.action + "): " + rc.verdict.kind));
    if (rc.reasons.length) card.append(el("div", "reasons: " + rc.reasons.join(", ")));
    if (rc.missing.length) card.append(el("div", "missing: " + rc.missing.join(", ")));
    if (rc.errors.length) card.append(el("div", "adapter errors: " + rc.errors.map((e) => e.adapter + ": " + e.message).join("; "), "err"));
    card.append(el("div", (ver.ok ? "Replayed: signature, checker and decision verified. " : "Replay FAILED: " + ver.problems.join("; ") + ". ") + ver.statement, ver.ok ? "" : "err"));
    host.append(card);
    host.append(el("h3", "Facts and their sources"));
    const t = el("table"); const head = el("tr");
    for (const x of ["fact", "adapter", "source", "read at", "content hash"]) head.append(el("th", x));
    t.append(head);
    const show = (a) => typeof a === "string" ? a : typeof a === "number" ? String(a) : a.str !== undefined ? JSON.stringify(a.str) : a.num;
    for (const f of rc.facts) {
      const tr = el("tr");
      cell(tr, (f.neg ? "not " : "") + f.pred + "(" + f.args.map(show).join(", ") + ")", "mono");
      cell(tr, f.source.adapter + " " + f.source.version); cell(tr, f.source.uri, "mono"); cell(tr, f.source.fetchedAt, "mono soft"); cell(tr, f.source.contentHash.slice(0, 23) + "…", "mono soft");
      t.append(tr);
    }
    host.append(t);
    host.append(el("h3", "Answer graph: why the decision is " + rc.decision));
    if (g.ok) {
      const blob = await g.blob();
      const img = el("img"); img.alt = "answer graph"; img.src = URL.createObjectURL(new Blob([blob], { type: "image/svg+xml" }));
      const box = el("div", null, "graph"); box.append(img); host.append(box);
    } else host.append(el("p", "No graph: " + g.status, "err"));
  } catch (e) { host.replaceChildren(el("p", e.message, "err")); }
}

async function loadLink() {
  const l = await (await api("/v1/link")).json();
  const host = $("link");
  if (!l.enabled) { host.textContent = "Not linked to Snayu Cloud (no link in the config)."; host.className = "soft"; return; }
  const bits = [(l.connected ? "Linked to " : "NOT connected to ") + l.url + (l.projectId ? " (project " + l.projectId + ")" : ""), l.outbox + " decision(s) queued"];
  if (l.rejected) bits.push(l.rejected + " decision(s) rejected by the cloud (dropped)");
  if (!l.connected && l.lastError) bits.push("last error: " + l.lastError + (l.nextAttemptAt ? "; next try " + l.nextAttemptAt : ""));
  if (l.approvalKeyMismatch) bits.push("the cloud's approval key differs from the pinned one: its approvals are refused");
  bits.push("route modes from the cloud: " + (l.remoteModes ? "on" : "off") + "; bundles from the cloud: " + (l.remoteBundles ? "on" : "off"));
  host.textContent = bits.join(" · ");
  host.className = l.connected && !l.approvalKeyMismatch ? "soft" : "err";
  for (const r of l.refused.slice(-5)) host.append(el("div", "refused " + r.what + " " + r.id + ": " + r.reason, "err"));
}

async function refresh() {
  if (!token()) { status("Enter the Guard token to load decisions.", false); return; }
  try {
    const h = await (await api("/v1/health")).json();
    $("bundle").textContent = "policy " + (h.bundle.name || "?") + " " + (h.bundle.version || "") + (h.ok ? " · valid until " + h.bundle.expiresAt : " · INVALID: " + h.bundle.problems.join("; ")) + " · Guard key " + h.guardKeyId;
    await Promise.all([loadDecisions(), loadApprovals(), loadLink()]);
    status("Updated " + new Date().toLocaleTimeString(), false);
  } catch (e) { status(e.message, true); }
}

$("tokenForm").addEventListener("submit", (ev) => { ev.preventDefault(); sessionStorage.setItem("guardToken", $("token").value); $("token").value = ""; refresh(); });
$("refresh").addEventListener("click", refresh);
refresh();
setInterval(refresh, 5000);
`;

export function consolePage(nonce: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Snayu Guard</title>
<style nonce="${nonce}">${STYLE}</style>
</head><body><main>
<header><h1>Snayu Guard</h1><span class="soft" id="bundle"></span></header>
<form id="tokenForm" class="inline"><input id="token" type="password" autocomplete="off" placeholder="Guard token (to read)" aria-label="Guard token"><button type="submit">Use token</button><button type="button" id="refresh">Refresh</button><span id="status" class="soft"></span></form>
<p class="soft">Each decision comes from the policy run by the Bun kernel; its trace is re-checked by the independent checker before any answer is read. Policies are lowered by the Python front end, which is untrusted; Guard policies use comparisons and arithmetic on known values only. A receipt proves what the policy says about the facts Guard read, not that the facts were true at the source.</p>
<div id="link" class="soft"></div>
<h2>Waiting for approval</h2>
<p class="soft">Approving or denying needs the approver token, a credential separate from the agent's. It is kept in this page only, never stored. The name you type is recorded as a label, not checked as an identity. Routes that require a passkey (<code>link.requirePasskey</code>) cannot be approved or denied here: approve them with a passkey in Snayu Cloud.</p>
<div class="inline"><input id="approverToken" type="password" autocomplete="off" placeholder="approver token" aria-label="Approver token"><input id="approverName" autocomplete="off" placeholder="your name (for overrides)" aria-label="Your name"></div>
<div id="approvals"></div>
<h2>Decisions</h2>
<p class="soft">"Mark wrong" records an override: a person says this block or hold (or, in shadow mode, would-be block or hold) was wrong. It counts as a false block in the pilot report; it does not release the action (approve it for that).</p>
<table><thead><tr><th>time</th><th>request</th><th>target</th><th>actor</th><th>decision</th><th>mode</th><th>reasons / missing</th><th>receipt</th><th>took</th><th>override</th></tr></thead><tbody id="decisions"></tbody></table>
<h2>Receipt</h2><div id="receipt"><p class="soft">Pick a receipt above.</p></div>
</main>
<script nonce="${nonce}">${SCRIPT}</script>
</body></html>
`;
}
