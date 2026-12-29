/**
 * @file src/services/skill/load-usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records which skill was loaded, as a call on the usage surface `skill`.
 *
 *   WHY. A tool call is recorded under the tool's name, so the node knew that `aimeat_skill_get` was
 *   called 1 340 times in thirty days and not one skill it was called for, and a skill a client read
 *   at its `skill://` address left no row at all. Which skills are worth their place in a client's
 *   list could not be answered from the node.
 *
 *   WHAT COUNTS AS A LOAD. The answer held SKILL.md, because that text is what the AI works from. A
 *   manifest, a listing (which reads every file to state its digest), a later read of one reference
 *   file, a ZIP download and an install are no load. The code path that answers the caller records
 *   it; a service that resolves a skill for its own work does not.
 *
 *   THE COORDINATE is `skill:` and the ref without its version: `skill:node:<name>`,
 *   `skill:<owner>/<name>` for a person's own skill, `skill:ws:<org>/<ws>/<name>`. The person's
 *   account name stands where the other coordinates that name an account have it, so an erasure takes
 *   it out by the same rule (storage/erased-seller-names.ts).
 * @structure skillCoordinate(ref) · holdsInstructions(fileContents) · recordSkillLoad(args)
 * @usage
 *   if (holdsInstructions(skill.fileContents)) recordSkillLoad({ ref: skill.ref, principal: agentGaii, nodeId: config.nodeId });
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (wish-skillikirjasto-j-rjestykseen-poistot-sidonnat-clauden-lista-).
 */
import type { UsageActorKind } from '../../storage/interface.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { usageActorOfPrincipal } from '../caller-facts.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { SKILL_COORDINATE } from '../../utils/coordinate-kinds.js';
import { formatSkillRef, parseSkillRef } from './refs.js';

/** The usage coordinate of a skill, or null for a text that is no skill ref. A version pin is left out. */
export function skillCoordinate(ref: string): string | null {
  const parsed = parseSkillRef(ref);
  if (!parsed) return null;
  return parsed.scope === 'user'
    ? `${SKILL_COORDINATE}${parsed.owner}/${parsed.name}`
    : `${SKILL_COORDINATE}${formatSkillRef({ ...parsed, version: undefined })}`;
}

/** Whether an answer held the instructions themselves, and not a manifest or one other file. */
export function holdsInstructions(fileContents: Record<string, string>): boolean {
  return typeof fileContents['SKILL.md'] === 'string';
}

/**
 * Record one load. `principal` is the resolved identity the skill was answered to. An app a person
 * signed in to acts under their identity, so its route names `actorKind`; else the identity says it.
 */
export function recordSkillLoad(args: { ref: string; principal: string; nodeId: string; actorKind?: UsageActorKind }): void {
  const coordinate = skillCoordinate(args.ref);
  const parsed = parseSkillRef(args.ref);
  if (!coordinate || !parsed) return;
  const ownerGhii = ownerGhiiOf(args.principal);
  const author = parsed.scope === 'user' ? `${parsed.owner}@${args.nodeId}` : '';
  recordUsageCall({
    ownerGhii,
    actorGaii: args.principal,
    actorKind: args.actorKind ?? usageActorOfPrincipal(args.principal),
    surface: 'skill',
    coordinate,
    // Another person's skill names its author, so the author sees the use in their own report.
    counterpartyGhii: author !== ownerGhii ? author : '',
    outcome: 'ok',
  });
}
