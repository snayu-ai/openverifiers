import json
import socket
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import ClassVar

from snayu_guard import GuardBlocked, GuardClient, GuardHeld, GuardUnreachable

TOKEN = "test-token"


class Stub(BaseHTTPRequestHandler):
    answer: ClassVar[dict] = {
        "decision": "allow", "reasons": [], "missing": [], "receipt": {"id": "rcpt_1"}}
    seen: ClassVar[list] = []
    delay = 0.0

    def log_message(self, *a):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _go(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n)) if n else None
        Stub.seen.append((self.command, self.path, self.headers.get("authorization"), body))
        if Stub.delay:
            import time
            time.sleep(Stub.delay)
        if self.headers.get("authorization") != "Bearer " + TOKEN:
            return self._send(401, {"error": "unauthorized"})
        if self.path == "/v1/check":
            return self._send(200, Stub.answer)
        if self.path == "/v1/health":
            return self._send(200, {"ok": True})
        if self.path.startswith("/v1/approvals?"):
            return self._send(200, [{"id": "apr_1"}])
        if self.path.startswith("/v1/approvals/"):
            return self._send(200, {"state": "approved" if body["approve"] else "denied"})
        self._send(404, {})

    do_GET = do_POST = _go


class Base(unittest.TestCase):
    def setUp(self):
        Stub.seen = []
        Stub.delay = 0.0
        Stub.answer = {
            "decision": "allow", "reasons": [], "missing": [], "receipt": {"id": "rcpt_1"}}
        self.srv = HTTPServer(("127.0.0.1", 0), Stub)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.srv.server_port}"
        self.g = GuardClient(self.url, token=TOKEN, timeout=1.0)

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()


REQ = {"kind": "action", "type": "refund", "target": "order_1", "args": {"amount_cents": 55000}}


class Tests(Base):
    def test_allow_runs_and_sends_bearer(self):
        ran = []
        out = self.g.run_guarded(REQ, lambda: ran.append(1) or "done")
        self.assertEqual(out, "done")
        self.assertEqual(Stub.seen[0][2], "Bearer " + TOKEN)
        self.assertEqual(Stub.seen[0][3], REQ)

    def test_block_and_hold_do_not_run(self):
        ran = []
        Stub.answer = {"decision": "block", "reasons": ["over_approval_limit"], "missing": []}
        with self.assertRaises(GuardBlocked) as c:
            self.g.run_guarded(REQ, lambda: ran.append(1))
        self.assertEqual(c.exception.reasons, ["over_approval_limit"])
        Stub.answer = {"decision": "hold", "reasons": [], "missing": ["tests_passed(c_1)"],
                       "approvalId": "apr_9"}
        with self.assertRaises(GuardHeld) as c:
            self.g.run_guarded(REQ, lambda: ran.append(1))
        self.assertEqual(c.exception.missing, ["tests_passed(c_1)"])
        self.assertEqual(c.exception.approval_id, "apr_9")
        self.assertEqual(ran, [])

    def test_decorator(self):
        ran = []

        @self.g.guarded(kind="action", type="refund", target=lambda order, cents: order,
                        args=lambda order, cents: {"amount_cents": cents}, actor="bot")
        def refund(order, cents):
            ran.append((order, cents))
            return "ok"

        self.assertEqual(refund("order_1", 55000), "ok")
        self.assertEqual(Stub.seen[0][3], {"kind": "action", "type": "refund", "target": "order_1",
                                           "args": {"amount_cents": 55000}, "actor": "bot"})
        Stub.answer = {"decision": "block", "reasons": ["x"], "missing": []}
        with self.assertRaises(GuardBlocked):
            refund("order_2", 1)
        self.assertEqual(ran, [("order_1", 55000)])

    def test_fail_closed(self):
        ran = []
        # connection refused
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        with self.assertRaises(GuardUnreachable):
            client = GuardClient(f"http://127.0.0.1:{port}", token=TOKEN, timeout=1)
            client.run_guarded(REQ, lambda: ran.append(1))
        # timeout
        Stub.delay = 1.0
        with self.assertRaises(GuardUnreachable):
            GuardClient(self.url, token=TOKEN, timeout=0.2).run_guarded(REQ, lambda: ran.append(1))
        Stub.delay = 0.0
        # wrong token, unknown decision
        with self.assertRaises(GuardUnreachable):
            GuardClient(self.url, token="bad").run_guarded(REQ, lambda: ran.append(1))
        Stub.answer = {"decision": "maybe"}
        with self.assertRaises(GuardUnreachable):
            self.g.run_guarded(REQ, lambda: ran.append(1))
        Stub.answer = {}
        with self.assertRaises(GuardUnreachable):
            self.g.run_guarded(REQ, lambda: ran.append(1))
        self.assertEqual(ran, [])

    def test_other_calls(self):
        self.assertEqual(self.g.approve("apr_1", True, "maria")["state"], "approved")
        self.assertEqual(Stub.seen[-1][3], {"approve": True, "approver": "maria"})
        self.assertEqual(self.g.pending_approvals(), [{"id": "apr_1"}])
        self.assertEqual(self.g.health(), {"ok": True})


if __name__ == "__main__":
    unittest.main()
