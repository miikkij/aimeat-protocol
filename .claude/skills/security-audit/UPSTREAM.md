# Upstream

This skill is Cloudflare's `security-audit` skill, copied unchanged except for three edits and two added files (this one and `AIMEAT-PURPOSE.md`).

- Source: https://github.com/cloudflare/security-audit-skill, folder `skills/security-audit/`, and `LICENSE` from the repository root
- Pinned commit: `b76cf16` (2026-12-09, "Tests: use an empty git config file instead of os.devNull"), on top of `0af7d42` (2026-11-27, "Rebuild the skill around a scripted unit review")
- Licence: MIT, Copyright (c) 2025-2026 Cloudflare, Inc. The licence text is in `LICENSE` beside this file.
- First copied on 2026-10-20 by session `cc-jouni-secaudit-oct` (commit `c1c8a8c`); updated on 2026-12-10 by session `cc-jouni-secaudit-purpose`.

## The three local edits

1. `SKILL.md` had 16 em-dashes, and `pnpm check:instructions` refuses an em-dash in a project skill. Each ` — ` after a bold term became `: `; the dash before "never as `covered`" and the two dashes that bracket "or the parent proposes one for a large target" became commas. No word changed.
2. `SKILL.md` has one added paragraph under its title, telling the parent to read `AIMEAT-PURPOSE.md` first and to name it in every delegated agent's brief. Until then the guard reached an audit only when the run's brief named it, and a session that loaded the skill alone never saw it (Jouni, 2026-10-22).
3. `advise.test.cjs` and `deps/scan-deps.test.cjs` set an empty global git config, as the other tests of the skill do. On a machine with `core.fsmonitor=true` each test repository left a git monitor process running: 167 of them held 8 GB on 2026-12-22.

Every other upstream file is byte-identical to the pinned commit.

## Windows

Since `0af7d42` the upstream validators open their input on Windows themselves, so the local `windows-validate.cjs` of the first copy was removed in this update. Run them as `SKILL.md` says:

```bash
node .claude/skills/security-audit/validate-findings.cjs <run>/findings.json
node .claude/skills/security-audit/validate-coverage-ledger.cjs <run>/coverage-ledger.json
```

The rest of the new scripts are not fully Windows-ready. On this Windows machine (2026-12-10), `node --test` over the skill's 15 Node test files passed 364 of 400, skipped 12 (a symbolic link needs rights a normal account lacks) and failed 24: `delegate/run-agents` 9, `diff-review/build-packet` 5, `diff-review/gate` 5, `unit-review/cross-unit` 2, and `unit-review/final-report`, `unit-review/plan-units` and `deps/scan-deps` 1 each. The validators, `advise`, `attack-classes`, `merge-units` and the rest passed. Before relying on diff review mode or `delegate/run-agents.cjs` on Windows, run their tests and read the failures.

`unit-review/plan-units.cjs` warns when the skill folder is a git tree with uncommitted changes, and asks for a copy (`cp -rL`) used as `SKILL_DIR` for every step. Follow it: the skill folder is part of this repository, and another session's checkout can change it during an audit.

## Updating

Copy the folder again from a newer commit (`gh api repos/cloudflare/security-audit-skill/tarball/<commit>`), copy the root `LICENSE`, repeat the three edits, change the commit lines above, run `node --test` over every `*.test.cjs` in the folder and compare with the counts above, and read the diff before committing: the skill is instructions an agent follows, so a change upstream is a change in what our audits do. Then check that `AIMEAT-PURPOSE.md` still names every role the new version delegates to.

## The purpose guard

`AIMEAT-PURPOSE.md` is a local companion, and the paragraph added under `SKILL.md`'s title points every audit to it. Every reviewer, hunter, verifier, critic and fix agent of an AIMEAT audit reads it next to its own brief: it lists what AIMEAT is for (the uses a fix must keep), the two proofs every fix gives (the attack is refused, the legitimate use still works), and the steps before a fix round goes to main (a capability-loss review, a behaviour-change list the developer approves, then the targeted suites on both backends and `pnpm gate`; the full sweep runs only on the developer's word). It was written after the October 2026 audit's second wave, whose fixes removed designed uses with every suite green (`docs/pitfalls.md` §126). The same feedback went upstream as https://github.com/cloudflare/security-audit-skill/issues/88; the update of `0af7d42` does not take it up (its fix rule is still "the smallest effective source fix", with no field for the uses a fix keeps).

## How this project runs it

- **Which workflow.** Since `0af7d42` a full audit is a unit review by default: a script divides the files into units, one read-only reviewer reads each unit, a second script merges the results. An audit of the changes since the last one is the incremental unit review (`--baseline` with `--stale-only`, see `UNIT-REVIEW.md`), and one change is diff review mode. The six-phase audit is the costly option, about 2.3 agents per unit by upstream's own estimate; run it with a scope, where the owners need reproduced findings. Its last full run here was secaudit2026nov23 (100 agents).
- **Output** goes to the Security register on aimeat.io (organism AIMEAT SECURITY, workspace `ws-mvkjtfqtfgn`; `AIMEAT-PURPOSE.md` says how). While a run is in progress, its working files may sit in the main checkout's `docs/internal/secaudit<yyyy><mon>/` (gitignored), never in the repo tree and never in a worktree's own `docs/internal/`, which is deleted with the worktree; the run is finished when they are in the register.
- **Running target code.** The skill runs target code only inside an OS-enforced sandbox with no network, and the unit and diff reviews run none at all. A Claude Code session on Windows has no such sandbox, so the audit itself stays source-only and a claim that needs execution is recorded as `needs_validation`. The developer ruled on 2026-11-23 that the leads are then run against throwaway `pnpm sandbox` nodes on this machine, as a separate step after the audit, written down as such in the report: one validator per area, and a fresh agent on another node reproduces every promotion to `confirmed`. Each parallel lane is its own worktree and node, and every `pnpm sandbox` command names its port (`AIMEAT_SANDBOX_PORT=<port>`): without it the script picks a free port, and in secaudit2026nov23 one lane's reset seeded a neighbour's node while that node restarted.
- **Prior evidence** for a run: the Security register (earlier runs, findings and their status, exceptions), the open incidents on the Lifecycle Central board, and `docs/coding-guidelines/security-development-dna.md`.
