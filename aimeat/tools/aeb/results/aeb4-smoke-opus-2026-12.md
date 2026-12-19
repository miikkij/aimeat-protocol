# AEB-4 smoke proofs: twenty AIMEAT-made libraries on Claude Opus 5.5 (2026-12-19)

## What this run measures

One small app per library, built once per arm by a Claude Code subagent on `claude-opus-5-5`, and
checked by a program (`pnpm aeb:check`) against the library's smoke set
(`tools/aeb/specs/<id>-smoke.{spec.md,checklist.md,checks.json}`).

- **Arm A** gets the task and the node's build specification without the library's own block. The
  specification's need table still names the library, and the builder reads its guide from the node.
- **Arm B** gets the same with the library's rendered guide in the prompt.

A builder reads the node over HTTP only: no repository file and no browser. The checker publishes
the app to the session's sandbox, reads the publish answer, applies the set's static rules (the
library is loaded and called; a named by-hand pattern is absent), runs the set's steps in headless
Chromium as a signed-in owner where the set asks for it, and fails on a console error.

**What a pass says:** the model can find the library and use it correctly from what the node
serves. **What it does not say:** that the library makes a build cheaper or faster (both arms had
the node's guides, so the arms differ only in where the guide was), or that a weaker model can do
the same. No pack changes status or model tier on this run.

## Results

| Library | Arm A | Arm B | Verdict |
|---|---|---|---|
| aimeat-agentface | 14 of 14 | 14 of 14 | pass |
| aimeat-agents | 12 of 12 | 12 of 12 | pass |
| aimeat-ai | 15 of 15 | 15 of 15 | pass |
| aimeat-audio | 16 of 16 | 16 of 16 | pass |
| aimeat-auth | 15 of 15 | 15 of 15 | pass |
| aimeat-calendar | 14 of 14 | 14 of 14 | pass |
| aimeat-data | 12 of 12 | 12 of 12 | pass |
| aimeat-i18n | 15 of 15 | 15 of 15 | pass |
| aimeat-iam | 15 of 15 | 15 of 15 | pass |
| aimeat-input, run 1 | 14 of 15 | 13 of 15 | fail |
| aimeat-input, run 2 | 15 of 15 | 15 of 15 | pass |
| aimeat-intake | 11 of 11 | 11 of 11 | pass |
| aimeat-live | 12 of 12 | 12 of 12 | pass |
| aimeat-markdown | 14 of 14 | 14 of 14 | pass |
| aimeat-offline | 16 of 16 | 16 of 16 | pass |
| aimeat-organism | 11 of 11 | 11 of 11 | pass |
| aimeat-phaser | 15 of 15 | 15 of 15 | pass |
| aimeat-print | 12 of 12 | 12 of 12 | pass |
| aimeat-speech | 13 of 13 | 13 of 13 | pass |
| aimeat-storage | 14 of 14 | 14 of 14 | pass |
| aimeat-validate | 13 of 13 | 13 of 13 | pass |

**Negative control.** A copy of the print app with the library call replaced by a hand-written
print path scored 4 of 12, so the sets do tell a by-hand app from one that uses the library.

## The one failure, and what it changed

**aimeat-input, run 1.** Both apps worked, and both added a `keydown` listener of their own on each
row (arm B a `pointerdown` listener too) beside `AIMEAT.input.on`. The library already makes the
element focusable and fires `tap` on Enter and Space and `swipe` on the arrow keys. The guide said
so in its long text, in capitals, and the builders still wrote the fallback, because the task's
pass criterion was the keyboard and they could not run the page.

The opening of the guide (the part every reader gets first) now ends with: Enter, Space and the
arrow keys fire the same gestures, so add no click or key listener of your own. Run 2, built from
that guide, has no `keydown` and no `pointerdown` in either arm. Both run 2 apps still add one
`click` listener with a guard against a double open, for a click made by a script; the set does not
forbid it.

## Corrections the run made to the checker

Three reds were the checker's, not an app's:

1. **The sign-in step had never run.** It looked for a session in `localStorage` and pressed a
   sign-in button; the node's session is two cookies. Every app that needs a signed-in owner timed
   out. The step now signs in with one request from a page of the node's own origin.
2. **A comment was read as a call.** "AIMEAT.i18n (the page language)" in a comment counted as a
   call of a function named `i18n`. Comments are removed before the calls are listed.
3. **A set-up step asserted after the app acted.** The storage set chose a file, fired `change`
   and then read `input.files.length`; an app that clears the field after it takes the file (a
   correct thing to do) failed the set-up line while the upload itself passed. The step now reads
   the field before it fires the event.

## What the builders reported that the guides do not answer

Collected from the builders' own notes; none of these failed a check.

- **Guide parts over REST.** Many builders asked `GET /v1/prompts/build-app-atelier?part=<id>` and
  got the whole specification back; the parts are at `/v1/prompts/build-app-atelier/sections/<id>`.
  Some never found the kit reference and read the served kit source instead.
- **aimeat-storage:** the guide does not give the shape of the `list()` answer.
- **aimeat-phaser:** the guide names no event for a jump in the platformer level; both builders
  detected a jump from the hero's physics body.
- **aimeat-iam:** neither the guide nor the specification says how a page learns its own
  `owner/file` id; both builders found the `#aimeat-app-ref` block by reading the kit source.
- **aimeat-intake:** the `aimeat-intake` meta tag needs ids that exist only after the owner's
  set-up, so both builders passed the form's address another way.
- **Atelier kit:** no documented way to give a kit form's field or button a fixed id, to retitle
  the top bar when the language changes, or to make a kit list out of `li` rows.
- **aimeat-audio:** the guide does not list the sample files, so one builder used the built-in
  piano voice to avoid a missing file.

## Publish hints

The publish answer named two hints across the 40 final apps: `one-language` on 34 (the tasks ask
for English texts only) and `app-meta-declarations` on the 16 apps of the eight sets with no
sign-in. Why the second one fires there was not read in this run. No app drew a by-hand hint.

## Cost

42 builds (20 libraries on two arms, and the second run of aimeat-input). The 26 builds whose
count was recorded used 4.71 million tokens in total, 181 000 a build on average, between 156 000
and 240 000. The other 16 builds were of the same kind, so the whole run is about 7.6 million
tokens. The count is everything a builder subagent read and wrote, the build specification
included, which is most of it; the run was paid by the developer's Claude Code plan and used no
key of the node.

## Files

- Sets: `tools/aeb/specs/<id>-smoke.spec.md`, `.checklist.md`, `.checks.json`.
- Checker: `scripts/aeb-check.ts` (`pnpm aeb:check <pack> --arm A|B --file <app.html>`).
- Apps and per-app results: `tools/aeb/runs/<pack>/` on the machine of the run (not in git).
- Ledger rows: `src/data/library-packs/proof-ledger.ts`.
