/**
 * @file src/services/ai-functions/internal/version-terms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a pinned older version of an AI function runs with for a caller outside its owner's
 *   side: the body and the schemas are the pinned version's, and the terms are the current version's.
 *
 *   The terms are who pays, the quota, the price, how open it is, in whose name it runs and its limits.
 *   A function's record keeps earlier versions so that a caller can stay on the body it was built with.
 *   They do not keep the earlier offer alive: an author who starts to sell a function, sets a quota or
 *   closes it does so for every version (security review portion 33, F-f080c77c4a).
 *
 *   In the owner's name a version never holds more than its own author gave it: the current words are cut
 *   to the ones the pinned version was published with, and a version that was never published to run as
 *   its owner does not start to. Nor does a new version open an older one: a version published closed
 *   keeps its instructions and its model from the caller, whatever the current one shows.
 * @structure versionForOutsider(pinned, current)
 * @usage const def = ownersSide ? pinned : versionForOutsider(pinned, current);
 * @version-history
 *   v1.0.1 — 2026-12-23 — The stricter openness of the two versions counts (change prover, portion 33).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33).
 */
import type { AiFunctionDefinition } from '../../ai-functions-record/definition.js';
import type { FunctionOpenness, FunctionRunAs } from '../../ai-functions-record/contract.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';

/** The words both lists give: `memory:*` beside `memory:read` gives `memory:read`. */
function wordsInBoth(a: string[], b: string[]): string[] {
  return [...new Set([...a.filter(w => scopeIsCovered(b, w)), ...b.filter(w => scopeIsCovered(a, w))])];
}

function runAsOf(pinned: FunctionRunAs, current: FunctionRunAs): FunctionRunAs {
  if (current.default !== 'owner') return current;
  if (pinned.default !== 'owner') return pinned;
  return { ...current, ownerScopes: wordsInBoth(current.ownerScopes, pinned.ownerScopes) };
}

const STRICTNESS: Record<FunctionOpenness['level'], number> = { open: 0, adjustable: 1, closed: 2 };

/** The stricter level of the two. Whether a direct call is allowed is the current version's answer. */
function opennessOf(pinned: FunctionOpenness, current: FunctionOpenness): FunctionOpenness {
  return STRICTNESS[pinned.level] > STRICTNESS[current.level] ? { ...pinned, directCall: current.directCall } : current;
}

export function versionForOutsider(pinned: AiFunctionDefinition, current: AiFunctionDefinition): AiFunctionDefinition {
  if (pinned.version === current.version) return pinned;
  const out = { ...pinned, payers: current.payers, openness: opennessOf(pinned.openness, current.openness), limits: current.limits, runAs: runAsOf(pinned.runAs, current.runAs) };
  if (current.quota) out.quota = current.quota; else delete out.quota;
  if (current.sale) out.sale = current.sale; else delete out.sale;
  return out;
}
