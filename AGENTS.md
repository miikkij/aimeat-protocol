# AGENTS.md

For coding agents that do not read `CLAUDE.md`: Codex, Cursor, Copilot, Gemini CLI and the rest.
This file stands on its own: the hard limits, the exact commands, when to stop, and where to read
more for a given task. Do not read `CLAUDE.md` in full; read the section the table at the end
names. Where this file and `CLAUDE.md` differ, `CLAUDE.md` wins.

The repository holds the AIMEAT protocol (`openapi.yaml` is the API contract), its reference node
in `aimeat/` (Node 24, TypeScript, Express 5, pnpm) and the CrewAI package in
`python/aimeat-crewai/` (uv). AI chat over MCP is the primary interface, and the web pages are the
admin pages; before a design decision, read "What this is for" at the top of `CLAUDE.md`.

## Hard limits

These cannot be undone, or they cost money or another session's work.

- **This repository is public.** Nothing in it names an organisation node or the company behind
  one: not its address or node id, its members, its apps, organisms, customers or projects, a data
  map copied from it, or the state of its compliance register. Write such a fix in general words
  ("an organisation node"). Fixtures use invented names (alice, bob, carol). The `commit-msg` and
  `pre-push` hooks refuse a term from that node's lists; an outside contributor points
  `AIMEAT_PRIVATE_TERMS` at an empty file of their own (`CONTRIBUTING.md`).
- **Push `main` only.** The origin takes no other branch. Never rewrite pushed history.
- **Release tags and CI builds wait for Jouni.** When he asks for a release, start
  `pnpm nightly:preflight --dispatch`; push the tag only after his yes; `npm publish` is his.
- **Never bypass a hook**: no `--no-verify`, no skipped signing. Never `git add -A`; stage files by
  name. No `Co-Authored-By` trailer.
- **WSL and Docker are off limits.** Ask before spending money, changing AI settings, importing
  data automatically, or building something that was not agreed. Your sandbox gets the developer's
  OpenRouter test key without a question (`docs/internal/TESTING.md`, Model keys).
- **Name the exact scope of a deletion before you delete.** A recursive delete follows a junction,
  so never link a worktree into the shared `node_modules` (`docs/pitfalls.md` section 13).
- **Never claim anything about production without probing it**: `curl <node>/v1/build` gives the
  commit that runs.
- Ask before a new entry in `docs/known_gaps.md`, before publishing a roadmap item, and
  at the end of a feature with the proposed `aimeat/public/changelog.json` entry.

## Exact commands

Run from the repository root unless the line says `aimeat/`.

| When | Command |
|---|---|
| Session start | `pnpm agent:start` (prints session name, worktree, CI state; on Windows it finds Git Bash itself) |
| Own worktree, never the main checkout | `pnpm agent:worktree <name>` |
| Name the session, in the shell that commits | `export AIMEAT_SESSION=<tool>-<owner>-<tag> AIMEAT_PROJECT=aimeat-protocol AIMEAT_WISH=<wish id>` |
| Claimed E2E port (40251-40499), from `aimeat/` | `AIMEAT_E2E_PORT=<port> pnpm test:env:init --force` |
| Before an edit | `pnpm rules:for <files>`, then read every rule file it names |
| Look at a change, from `aimeat/` | `pnpm sandbox` (own node, own port; a reload or one curl, never a restart of the shared dev server) |
| One E2E suite, from `aimeat/` | `pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=<suite>` |
| Commit with a body | write the message to a file, `bash scripts/git-commit.sh <file>` (Git Bash, never the WSL `bash`) |

Read the Lifecycle Central board and claim the area and the port before the first edit (skill
`aimeat-dev-session` on the node). Never copy `.env.test.*` by hand: two sessions on one port
empty each other's database. Edit files with your editing tool, never with `sed`, a heredoc or an
inline script. A commit subject is at most 72 characters, a body at most 600, says why, names no
approver, and uses industry terms (endpoint, route, MCP tool).

**Finished work reaches `main` through `pnpm ready`, and nobody is asked.** The whole plan first,
then one push: no step of a plan is pushed alone or waits for a run or for CI. Three steps:

1. While developing: after a fix, its own test and the changed files' tests; after a portion, its
   area's suites once (`CLAUDE.md`, Git, the table). **When a test is red, fix what it found and run
   only that test again. What was green never runs again (Jouni, 2026-12-25).**
2. When it looks done: `git add` new files, commit, then `pnpm check:fast` once with
   `pnpm test:changed` beside it, and search the tests for each string
   you rewrote. Red: fix every red line and run it again: it runs only what was red.
3. `pnpm ready` from `aimeat/`. It decides what runs, tests every waiting session's commits
   together, and pushes to `main` when green. Red: fix it and run it again: it runs
   only what was red and what never ran. Never `--fresh` or `--full`. Go on working meanwhile;
   only a sweep or `pnpm gate` never runs beside it. Read CI's result once, at the end.

## When to stop

If you try honestly and a limit still does not hold, stop and report the exact numbers. Do not
work around it.

- `pnpm check:fast` red after the one round of fixes: stop, report every red line.
- `pnpm ready` refuses twice for the same suite: stop, report the suite, the failing assertion and
  the log path it printed.
- Never make a check pass by changing what it measures: a baseline or ratchet file under
  `aimeat/security/`, an `ALLOWED` map in a gate script, a ceiling in
  `aimeat/scripts/check-instructions.ts`, a skipped or weakened test. Re-seeding a ratchet forgives
  its whole backlog, and that is Jouni's decision.
- A hook refuses for a reason your change cannot fix (the private-terms list missing, a red CI on
  `main`): stop and report the hook's message.
- An E2E suite red in an area you did not touch: confirm it is red on `main`, name it, leave it.
- Two rules conflict, or one reads two ways: stop and ask.

## Working with Jouni

- Answer in Finnish when he writes Finnish, composed in Finnish (selkeä kieli); in English, use
  ASD-STE100 Simplified Technical English. The answer comes first: "done", "done, except X, which
  needs your decision" or "not done, it is at X". No em-dashes, none of the words `CLAUDE.md`
  bans.
- Every place you mention comes with its URL: production, or your sandbox with the account and
  what to press.
- A fix covers the whole defect, not the reported symptom.
- Reuse what exists: a new MCP tool, route, table or page type needs a reason a memory record and
  a prompt could not cover.
- Done means every agreed requirement was checked against the result. Close the wish in the
  bucket before you say done (skill `user:happydude500001/aimeat-wish-bucket` on the node).

## Where to read more

Read only the row the task touches.

| Task | Read |
|---|---|
| A design decision or a new feature | `CLAUDE.md`, "What this is for" |
| Code under `aimeat/` | `pnpm rules:for <files>` and the rule files it names |
| Tests, gates, hooks | `.claude/rules/testing.md`, `.claude/rules/gates-ratchets.md` |
| A known trap by its symptom | `docs/pitfalls.md` |
| Text a person reads, in any language | `.claude/skills/aimeat-writing/SKILL.md` |
| A page under `aimeat/public/` | skills `aimeat-frontend-verify` and `aimeat-design-language` in `.claude/skills/` |
| Shared code (served libs, cortex libs, extensions, packs) | `.claude/skills/aimeat-library-authoring/SKILL.md` |
| A picture | `.claude/skills/aimeat-imagery/SKILL.md` |
| Building or changing an app on a node | node skill `aimeat-app-builder-atelier` (`aimeat_skill_get`), and `aimeat_handbook_get` with no arguments |
| Sessions, claims, the wish bucket, what to ask first | `CLAUDE.md`, "Git, sessions and coordination" and "Ask the developer first" |
| A role named in `CLAUDE.md` (gatekeeper, browser-verifier, note-writer) | its file in `.claude/agents/`: do the role yourself |
