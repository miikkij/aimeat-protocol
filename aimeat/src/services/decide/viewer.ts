/**
 * @file src/services/decide/viewer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads what the decision model was asked: the runs (run-store.ts), the list of
 *   decisions and the quality numbers (service.ts). One rule for the three.
 *
 *   A run and a decision are kept under the owner whoever started them. The owner in person, an app
 *   grant and an agent holding memory:read-as-owner (owner-scope/scope-read.ts readsAsOwner) see all of them.
 *   Any other caller sees what it asked for itself, with a count of what was left out and the note that
 *   names the permission. The runs had this rule and the decision list had not, so the results of a
 *   hidden run could be read from the list (security review portion 42, F-0124176a08).
 *
 *   ONE DECISION BY ITS ID stays readable to every caller with ai:use: an agent that reviews a decision
 *   another one asked for gets the id from the owner or from the open item, and reads it first.
 * @structure ViewingCaller · RunViewer · readsEverything · runViewerOf · viewerSees
 * @usage const { runs, omitted } = await listDecideRuns(storage, owner, runViewerOf(caller));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from runs.ts, for the decision list and the statistics too (security
 *     review portion 42).
 */

/** The parts of a DecideCaller (service.ts) the rule reads. */
export interface ViewingCaller { gaii: string; principal: string; readsAll?: boolean }

/**
 * True when the caller reads every record and every run in the owner's namespace: it reads as the
 * owner (`readsAll`, set by the REST route and the MCP tool from owner-scope-read.ts readsAsOwner),
 * or the namespace is its own (the owner's own sessions, a visitor whose runs are keyed by its home
 * GHII). Absent, a caller of another identity reads only what the memory route would show it.
 */
export function readsEverything(caller: ViewingCaller): boolean {
  return caller.readsAll === true || caller.principal === caller.gaii;
}

/** Who is reading under an owner GHII: everything, or only what this principal asked for. */
export interface RunViewer { principal: string; all: boolean }

/** The viewer a caller reads as. */
export function runViewerOf(caller: ViewingCaller): RunViewer {
  return { principal: caller.principal, all: readsEverything(caller) };
}

/**
 * May this viewer see what `made.principal` asked for? `principal_removed` marks what a removed agent
 * asked for: the next agent of the same name has the same GAII and did not ask it.
 */
export function viewerSees(viewer: RunViewer | undefined, made: { principal: string; principal_removed?: boolean }): boolean {
  return !viewer || viewer.all || (made.principal === viewer.principal && !made.principal_removed);
}
