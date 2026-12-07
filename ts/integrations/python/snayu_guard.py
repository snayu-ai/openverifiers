"""Snayu Guard thin Python client: one file, standard library only.

    from snayu_guard import GuardClient, GuardBlocked

    guard = GuardClient("http://127.0.0.1:7341", token=os.environ["SNAYU_GUARD_TOKEN"])

    @guard.guarded(kind="action", type="refund", target=lambda order, cents: order,
                   args=lambda order, cents: {"amount_cents": cents}, actor="finance-agent")
    def refund(order, cents): ...

Fail closed: a network error, timeout, non-2xx answer or malformed answer raises GuardUnreachable
and the wrapped function never runs. Types follow GUARD.md section 4.
"""

import functools
import json
import urllib.error
import urllib.parse
import urllib.request

__all__ = ["GuardBlocked", "GuardClient", "GuardError", "GuardHeld", "GuardUnreachable"]


class GuardError(Exception):
    pass


class GuardUnreachable(GuardError):
    """No clear answer from Guard. Treat as not allowed."""


class _Refused(GuardError):
    def __init__(self, prefix, answer):
        self.answer = answer
        self.reasons = list(answer.get("reasons", []))
        self.missing = list(answer.get("missing", []))
        self.approval_id = answer.get("approvalId")
        bits = self.reasons + ["missing " + m for m in self.missing]
        if self.approval_id:
            bits.append("approval " + self.approval_id)
        super().__init__(prefix + (": " + "; ".join(bits) if bits else ""))


class GuardBlocked(_Refused):
    def __init__(self, answer):
        super().__init__("Guard blocked this", answer)


class GuardHeld(_Refused):
    def __init__(self, answer):
        super().__init__("Guard is holding this", answer)


def _strings(v):
    return [str(x) for x in v] if isinstance(v, list) else []


class GuardClient:
    def __init__(self, url, token=None, timeout=5.0):
        self.url = url.rstrip("/")
        self.token = token
        self.timeout = timeout

    def _call(self, method, path, body=None):
        headers = {"accept": "application/json"}
        if self.token:
            headers["authorization"] = "Bearer " + self.token
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        req = urllib.request.Request(self.url + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                text = r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            raise GuardUnreachable(f"Guard answered HTTP {e.code}") from e
        except Exception as e:  # URLError, timeout, connection reset, bad URL ...
            raise GuardUnreachable(f"Guard unreachable: {e}") from e
        try:
            return json.loads(text)
        except ValueError as e:
            raise GuardUnreachable("Guard answer is not JSON") from e

    def check(self, request):
        """POST /v1/check. Returns the answer dict; its decision is allow, block or hold."""
        a = self._call("POST", "/v1/check", request)
        if not isinstance(a, dict) or a.get("decision") not in ("allow", "block", "hold"):
            raise GuardUnreachable("Guard answer has no valid decision")
        a["reasons"] = _strings(a.get("reasons"))
        a["missing"] = _strings(a.get("missing"))
        return a

    def approve(self, approval_id, approve, approver):
        return self._call("POST", "/v1/approvals/" + urllib.parse.quote(approval_id, safe=""),
                          {"approve": bool(approve), "approver": approver})

    def pending_approvals(self):
        r = self._call("GET", "/v1/approvals?state=pending")
        if isinstance(r, list):
            return r
        return r.get("approvals", []) if isinstance(r, dict) else []

    def receipt(self, receipt_id):
        return self._call("GET", "/v1/receipts/" + urllib.parse.quote(receipt_id, safe=""))

    def health(self):
        return self._call("GET", "/v1/health")

    def run_guarded(self, request, fn, *a, **kw):
        """Ask Guard, then run fn(*a, **kw) only on allow."""
        ans = self.check(request)
        if ans["decision"] == "block":
            raise GuardBlocked(ans)
        if ans["decision"] == "hold":
            raise GuardHeld(ans)
        return fn(*a, **kw)

    def guarded(self, kind, type, target, args=None, actor=None):
        """Decorator. `target` and `args` may be values or callables taking the
        function's arguments."""
        def deco(fn):
            @functools.wraps(fn)
            def wrapper(*a, **kw):
                req = {"kind": kind, "type": type,
                       "target": target(*a, **kw) if callable(target) else target}
                ar = args(*a, **kw) if callable(args) else args
                if ar is not None:
                    req["args"] = ar
                if actor is not None:
                    req["actor"] = actor
                return self.run_guarded(req, fn, *a, **kw)
            return wrapper
        return deco
