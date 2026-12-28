---
name: code-quality
description: What lints and formats code in cms-platform and how to add a linter - which tools the staged-files pre-commit helper (scripts/lint-staged.sh) runs, what CI really gates, and the traps after a broad reformat. Use when a contributor asks to "lint", "format", set up a linter for a new language, or understand why a lint check failed. NOTE - there is no code-quality CI workflow and no npm lint script; read the "What actually runs" section first.
---

# Code quality toolchain

> ## What actually runs (read this first)
>
> **There is no lint workflow and no `npm run lint` here.** Verified **in cms-platform**: there is no `.github/workflows/code-quality.yml`, the root `package.json` has **no `scripts` key at all** (so `npm run lint` / `npm run format` cannot run *there*), and there is no `pyproject.toml`, `.yamllint.yml`, or top-level `tests/`. **Those are facts about cms-platform, not about wherever you are reading this** — a repo that adopted the npm tools would differ, but neither consumer has today: adamdaniel.ai and jodidaniel.com have no root `package.json`, so `npm run lint` cannot run there either. Check the tree you are actually in before quoting any of it. The skill is published in the `cms-platform` marketplace bundle, which a consumer installs deliberately, so it can load in a repo that has none of this machinery. AGENTS.md has no "Code quality" section; this skill is the reference.
>
> What genuinely gates code in **cms-platform**: the self-CI lanes and sibling required checks listed in AGENTS.md, "Self-CI lanes". Locally, `scripts/lint-staged.sh` and `scripts/secrets-scan.sh` run as pre-commit helpers (each skips any tool not on `PATH`); they gate nothing in CI.
>
> `scripts/lint-staged.sh` has a branch for JavaScript (ESLint, Prettier), HTML sinks, Python (Ruff), Ruby (RuboCop), shell (ShellCheck, shfmt) and CSS (Stylelint); read it for the exact commands. It has none for YAML, Markdown or type checking. Treat every command as "if that tool is configured here", and verify before quoting a config path.

## Gotchas (learned the hard way)

- **The full e2e suite enforces bespoke lint-tests** (`e2e/silent-catch-lint.test.js`, `e2e/parity-tag-lint.test.js`, `admin-css-banned-patterns`, etc.) that the per-file linters don't know about. A Prettier line-wrap can move a `// @parity-lint-allow:` annotation off its target line, or expose a latent silent `.catch(() => {})`. After a broad reformat, run the full e2e suite (or at least those `.test.js` files) — `e2e-tests.yml` runs the whole suite on every call with no diff-aware selection, so nothing skips these `.test.js` files on a reformat-only PR.
- **No `code-quality.yml` exists in this fleet** — not in cms-platform, adamdaniel.ai, or jodidaniel.com. A lint workflow mentioned below is one a repo has adopted, not a file you can expect to find. The gitleaks-scrubbed-log-as-PR-comment pattern it used survives as the `.github/actions/post-failure-comment` composite (cms-platform only) — see the `post-failure-comment` skill.

## Adding a new language / file type

1. Pick the best-in-class linter; add it to the right manifest (npm `package.json` for JS-runtime tools; pip in the lint workflow — where the repo has one — plus the pre-commit hook for Python-family; binary download for compiled tools).
2. Create its config file (prefer a dedicated dotfile; only Python config lives in `pyproject.toml`); for golangci-lint write a v2 config (`version: "2"`, settings under `linters.settings`).
3. Add a per-language branch to `scripts/lint-staged.sh` (tool-availability-gated so missing tools skip, never block) — and, only in a repo that actually runs a lint workflow, a `changes`-gated step there too.
4. Add the language to the `scripts/lint-staged.sh` list in this skill. If you added a workflow, add its trigger and salient paths to the repo's table (cms-platform: AGENTS.md, "Self-CI lanes").
5. Relaxations get a comment explaining *why*; never disable a rule to hide a real bug.
