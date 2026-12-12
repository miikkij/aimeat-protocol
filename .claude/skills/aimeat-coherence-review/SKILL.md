---
name: aimeat-coherence-review
description: Review one unit of aimeat-protocol (a folder group from the review coverage list) for a decision written in two places and for code that bypasses a shared service, prove the harm before proposing anything, and fix by pure extraction with every existing test unchanged. Use in each portion of the review in portions, beside the security pass, or when asked to check a folder for repeated logic (DRY), shared services, reuse or maintainability. Not for style, naming, file length or a whole-repository sweep.
---

# Coherence review

One decision, one home. A rule written in two places drifts: one copy gets a fix and the other does
not, and the difference becomes a defect. Rounds 1 to 10 of the December 2026 review found exactly
that more than once. A reply in a help question's thread decided "may this answer for the helper"
differently from the answer route, and an app could answer past the helper's choice. CLAUDE.md
(Backend) names the older case: `aimeat_memory_write` was fixed three times in one place while the
route kept the old behaviour.

This skill finds such places in one unit, proves the harm, and moves the decision to one home. It
never redesigns, and it never changes what a person can do.

## What counts as a finding

A finding needs **harm that a test or the history shows**. Code that only looks alike is not enough
(Jouni's rule for every analysis: propose from harm that happened, with the cause read and the intent
checked, never from code shape).

| Kind | The proof |
|---|---|
| **Diverged copies** | The same decision is written in two places, and the same input gets a different answer from each. A test drives both paths and shows the difference. |
| **A fix in one copy only** | The history shows a defect fixed in one copy and not in the other (`git log -S '<expression>' -- <paths>`, `git log -L`). The unfixed copy still has the defect, and a test shows it. |
| **A bypassed shared home** | A shared service or helper makes this decision, and the unit makes it again by hand with a different answer. A test shows the different answer. |

A candidate without that proof goes on the unit's candidate list with one line on why it is not
proven. It is not fixed. Three such candidates of the same shape are worth one line to Jouni, with
the sites; he decides whether that shape gets its own check.

**Not a finding:** style, naming, file length, "this could be abstracted", two short similar blocks
that decide nothing, test code, generated code, and a separation the code explains in a comment
(an "its own file because" or "moved here so that" note). Read that comment before you count the copy.

## Before reading the unit: know the shared homes

You cannot see a bypass without knowing what it bypasses. List the homes the unit could have used:

- `aimeat/src/utils/` and the domain folders' own shared files (`services/<domain>/rules.ts`,
  `index.ts`, `*-helpers.ts`).
- The one-home rules already enforced in this repository: the caller object
  (`services/caller-context.ts`, `callerOf`), identity resolution (`utils/gaii.ts`), conditional
  writes (`services/record-cas.ts` `updateRecord`), scope coverage (`utils/scope-coverage.ts`),
  safe outbound fetch (`safeFetch`), the classification reader (`readerFor`).
- The gates that already hold one home, and their baselines, which are known candidates in this unit:
  `check:copied-logic`, `check:shared-impl`, `check:single-entry`, `check:first-copy-reads`,
  `check:atomic-writes`, dependency-cruiser (`pnpm check:deps`, `aimeat/.dependency-cruiser.cjs`).
  Grep each baseline file under `aimeat/security/` for the unit's paths.

## Steps for one unit

1. **Scope.** The unit's paths come from the coverage list (doc-mxkshzzwju2f in AIMEAT SECURITY,
   Security reports). Note the commit you read.
2. **Candidates, measured.** Run the copy finders once, on the unit against the rest of `src/`, with
   output to the session's scratchpad and nothing installed:
   - `pnpm dlx jscpd@4 --min-tokens 60 --reporters json --output <scratch> --ignore "**/generated/**" aimeat/src`
     and keep the clones that touch the unit;
   - `pnpm dlx knip@5 --include exports,files --reporter json` from `aimeat/`, for exports nothing
     imports (an unused second copy is often the older one).
   Then grep for the unit's decisions by their words: the scope word, the status value, the limit
   name, the key prefix. A decision is found by what it checks, not by how its code looks.
3. **Read both sites** of every candidate in full, with their callers. Name the decision in one
   sentence ("may this caller answer for the helper"). If the two sites decide different things,
   drop it.
4. **Prove the harm** with one of the three proofs above. Use the sandbox (`pnpm sandbox`) or a
   failing test. Look for intent first: a comment, a decision record in Lifecycle Central, or a
   commit message that explains why the two differ. A difference that was meant is not a finding.
5. **Decide which answer is right** when two copies disagree. The answer that keeps every designed
   use and refuses what the security rules refuse is right
   (`.claude/skills/security-audit/AIMEAT-PURPOSE.md`). When both answers are a use somebody has,
   ask Jouni before changing either.
6. **Fix by pure extraction.** Move the decision to the existing shared home, or to a new file in the
   domain's own folder (never a new flat file in `src/services/` or `src/routes/`; check:services-flat
   refuses one). Every site calls it. Refusal codes and messages stay as each route answered them.
   Every existing test passes unchanged; the test that proved the harm stays in the suite. The only
   behaviour that changes is the proven divergence.
7. **Record.** The unit's row in the coverage list gets its coherence result (proven, candidates,
   none). Each fix is a commit through the usual order (test red, fix, `pnpm check:fast`,
   change-prover on the fix, `pnpm ready`) and is named on the portion's wish in Lifecycle Central.
   A repeated shape is tagged with `defect_class_tag` (Lifecycle Central), which raises a wish for a
   check of its own once the class has two cases. A divergence that is also a security defect goes to
   the Security register as well.

## The report for one unit

Short, and in this order:

- **Proven** (at most five a unit): the decision in one sentence; both sites as `file:line`; the
  proof (test name or sandbox request and the two answers); the fix and its commit.
- **Candidates**: `file:line` of both sites and the one line on why it is not proven.
- **Shared homes the unit should know**: a helper that exists and that the unit's next change
  should use.

## Limits

- One unit at a time, the one the coverage list names next. Never the whole repository.
- At most two agents at once (the coherence pass and the security pass of the same unit).
- No new dependency. The copy finders run through `pnpm dlx` into the scratchpad. Adding one of them
  to `devDependencies` is Jouni's decision, after a portion shows it finds what the gates do not.
- Nothing is refactored for its own sake. A move without a proven harm waits on the candidate list.
