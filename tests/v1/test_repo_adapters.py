"""Repository language adapters activate only their policy-mandated test labels."""

from __future__ import annotations

from openverifiers.repo_adapters import detect


def test_known_language_adapters_are_detected_by_extension() -> None:
    assert detect(("src/main.py", "web/app.tsx", "kernels/add.cu", "README.md", "law.ov")) == (
        "python", "javascript", "cuda", "markdown", "openverifiers")
    assert detect(("assets/logo.svg", "Makefile")) == ()
