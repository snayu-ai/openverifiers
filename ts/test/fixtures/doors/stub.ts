/** A stub Guard server for the doors tests: GUARD.md section 4 shape, canned answers. */

export interface Seen {
  method: string;
  path: string;
  auth: string | null;
  body: any;
}

export interface Stub {
  url: string;
  seen: Seen[];
  /** What /v1/check answers next; a function sees the request body. */
  answer: object | ((body: any) => object);
  stop(): void;
}

export const TOKEN = "test-token";

export function startStub(answer: Stub["answer"] = { decision: "allow", reasons: [], missing: [], receipt: { id: "rcpt_1" } }): Stub {
  const seen: Seen[] = [];
  const stub: Stub = { url: "", seen, answer, stop: () => server.stop(true) };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      const body = req.method === "POST" ? await req.json().catch(() => null) : null;
      seen.push({ method: req.method, path: u.pathname + u.search, auth: req.headers.get("authorization"), body });
      if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (u.pathname === "/v1/check") {
        const a = typeof stub.answer === "function" ? stub.answer(body) : stub.answer;
        return Response.json(a);
      }
      if (u.pathname === "/v1/health") return Response.json({ ok: true });
      if (u.pathname === "/v1/approvals" && req.method === "GET") return Response.json([{ id: "apr_1", state: "pending" }]);
      if (u.pathname.startsWith("/v1/approvals/")) return Response.json({ id: u.pathname.split("/").pop(), state: body?.approve ? "approved" : "denied" });
      if (u.pathname.startsWith("/v1/receipts/")) return Response.json({ v: 1, id: u.pathname.split("/").pop() });
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  stub.url = `http://127.0.0.1:${server.port}`;
  return stub;
}

/** A port nothing listens on. */
export function deadUrl(): string {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const url = `http://127.0.0.1:${s.port}`;
  s.stop(true);
  return url;
}
