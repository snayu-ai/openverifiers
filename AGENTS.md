## Rules for agents (D-032, packet 5)

- Write library lines (`.ov` packages) only in `drafts/packages/`. The approved
  library's meaning (axioms, laws, definitions, invariants, theorems in
  `src/openverifiers/packages/` and `laws/`) and gold (`expect` lines there,
  `benchmarks/**/expected.json`, `review.json`, `benchmarks/exams/*/list.json`)
  change only through an approval packet that the founder signs with
  `scripts/founder_approve.sh`.
- Never write `Meaning-Approved-By`, `Gold-Change-Approved-By` or `RETRO_APPROVALS`
  lines. A chat message is not an approval.
- Commit gold first and alone, before the cases and code that use it.
- Install the local guard once per clone: `git config core.hooksPath .githooks`.
  CI runs the same gates over the whole history.

<!-- OPENWIKI:START -->

## OpenWiki

This repository has a generated `openwiki/` evidence index. It is optional just-in-time context, not required startup reading.

- Treat source code and tests as authoritative. A brief's unknowns and review items are verification gaps, not automatic requirements.
- Prefer the narrowest quiet validation that proves the changed behavior. Preserve complete failure output.

The scheduled OpenWiki GitHub Actions workflow refreshes the repository wiki. Do not hand-edit generated OpenWiki pages unless explicitly asked; prefer updating source code/docs and letting OpenWiki regenerate.

<!-- OPENWIKI:END -->
