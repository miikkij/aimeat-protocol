/**
 * @file src/services/appdev/internal/pitfall-covers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which appdev pitfalls the research lists leave out, and what they name in their
 *   place: a curated entry a publish check enforces (its `enforcedBy`), a learned entry a served text
 *   says (a skill's `coversPitfalls`, a library pack's `coversPitfalls`, a section of a build
 *   specification, services/builder/section-covers.ts), and a learned entry a shipped check carries
 *   (CHECKED_PITFALLS, or its own way out of kind check naming a finding the node emits). Nothing is
 *   written to any entry: a learned entry belongs to the owner who reported it, so the rule is read
 *   at listing time and crosses no identity. Every entry still opens by its key.
 *
 *   WHY. Of the 30 learned entries reported after the cleanup of 2026-11-22, 25 were still active on
 *   2026-12-29. A fold into a skill retired nothing (VERIFY_SECTION was folded from six entries on
 *   2026-11-21 and five stayed active), and aimeat_appdev_pitfall_list listed all 33 curated entries a
 *   publish check already names beside the traps, while the overview had left them out since 2026-11-21.
 * @structure CHECKED_PITFALLS · allPitfallCovers · coveredBy · checkedBy · shippedFindingIds · heldBack · HeldBack
 * @usage import { heldBack } from './internal/pitfall-covers.js';
 * @version-history
 *   v1.1.1 — 2026-12-29 — The email-policy entry names emailGrantAfterWrite, which every update path asks.
 *   v1.1.0 — 2026-12-29 — CHECKED_PITFALLS names the eight learned entries whose answers the pitfall registry
 *     round changed (two page-code warnings, the DOMParser line, the morsel-price refusal, the test-mode
 *     re-registration note, the public-action memory warning, the kept-version and publishRecords refusals).
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G0 and E2).
 */

import type { PitfallCover } from '../../../data/appdev-pitfall-types.js';
import { BUILTIN_SKILLS } from '../../../data/builtin-skills.js';
import { getLibraryPacks } from '../../../data/library-packs.js';
import { getAppdevPitfalls } from '../../../data/appdev-pitfalls.js';
import { SECTION_COVERS } from '../../builder/section-covers.js';
import type { PitfallWayOut } from './kb-quality.js';

/**
 * Learned entries a shipped check of the node already carries, with the check: `<module under
 * src>:<function or code>`. A check that names the entry's key in its finding (`pitfall:`) is
 * listed here when it ships, in the same commit (skill aimeat-dev-notes, "a fold retires").
 */
export const CHECKED_PITFALLS: Readonly<Record<string, string>> = {
  // An update (PUT, aimeat_extension_install, the ZIP upload) of an extension that held the permission
  // to email any address removes it, also when the manifest does not name emailPolicy, and its answer
  // says so: approval_request, the operators' question about the new code, or for an operator who
  // updates a line in `warnings` with how to set the permission again.
  'ext/extension-update-drops-email-policy': 'services/extension/email-policy-ask:emailGrantAfterWrite',
  // Pitfall registry round, 2026-12-29 (G1-G3): the publish, install and refusal answers that now name the trap.
  'ui/webgl-renderer-throws-without-gpu': 'services/app/internal/page-code-lint:webglRendererFindings',
  'ui/own-fixed-overlay-under-the-node-marks': 'services/app/internal/page-code-lint:chromeReserveFindings',
  'app/text-of-received-html-through-innerhtml-runs-code': 'services/app/generated-code-lint:htmlSinkFindings',
  'publish/tools-manifest-price-morsels-blocks-every-edit': 'models/app-tool-schemas:legacyToolPriceRefusal',
  'publish/local-test-node-reregister-wipes-account': 'routes/ghii/register-login:restarted_note',
  'ext/app-tool-for-outsiders-stores-in-private-ext-memory': 'services/extension/public-memory-warning:publicActionMemoryWarnings',
  // A kept version refuses other code with 409 VERSION_EXISTS; the build spec's versions section says the same since this round.
  'ext/kept-extension-version-is-immutable': 'services/component-address/versions:versionExistsRefusal',
  // publishRecords refuses a visibility outside the valid values and names them; the build spec's ctx table names the index shape.
  'ext/workspace-publishrecords-visibility-and-index-shape': 'services/workspace/operations/records-publish-op:VISIBILITIES',
};

/** Every served text that covers a learned entry: the skills, the build specifications and the library guides. */
export function allPitfallCovers(): PitfallCover[] {
  const out: PitfallCover[] = [];
  for (const s of BUILTIN_SKILLS) for (const c of s.coversPitfalls ?? []) out.push(c);
  out.push(...SECTION_COVERS);
  for (const p of getLibraryPacks()) {
    if (p.coversPitfalls?.length) out.push({ at: `library-pack:${p.id}`, pitfalls: p.coversPitfalls });
  }
  return out;
}

// process-local: nothing breaks; an index of the texts shipped in the code, which another process builds the same.
let coverIndex: Map<string, string> | null = null;
// process-local: nothing breaks; the finding ids shipped in the code, which another process builds the same.
let findingIds: Set<string> | null = null;

/** The text that covers one learned entry (`category/slug`), or undefined. The first cover named wins. */
export function coveredBy(ref: string): string | undefined {
  if (!coverIndex) {
    coverIndex = new Map();
    for (const c of allPitfallCovers()) for (const p of c.pitfalls) if (!coverIndex.has(p)) coverIndex.set(p, c.at);
  }
  return coverIndex.get(ref);
}

/** The shipped check that carries one learned entry, or undefined. */
export function checkedBy(ref: string): string | undefined {
  return Object.hasOwn(CHECKED_PITFALLS, ref) ? CHECKED_PITFALLS[ref] : undefined;
}

/** The finding ids the node's checks carry: every curated entry a check enforces, and the learned keys of CHECKED_PITFALLS. */
export function shippedFindingIds(): ReadonlySet<string> {
  if (!findingIds) {
    findingIds = new Set([...getAppdevPitfalls().filter(p => p.enforcedBy).map(p => p.id), ...Object.keys(CHECKED_PITFALLS)]);
  }
  return findingIds;
}

/** Why an entry is left out of a research list: the check that enforces it, or the text that covers it. */
export type HeldBack = { enforced_by: string } | { covered_by: string };

/**
 * Whether a list leaves this entry out, and why. A curated entry with `enforced_by` is enforced; a
 * learned entry (`ref` its `category/slug`) is covered by a served text, carried by a shipped check,
 * or its own way out names a check whose finding the node emits. Anything else is listed.
 */
export function heldBack(entry: {
  source?: string; enforced_by?: string; ref?: string | null; way_out?: PitfallWayOut | null;
}): HeldBack | null {
  if (entry.source === 'curated') return entry.enforced_by ? { enforced_by: entry.enforced_by } : null;
  if (!entry.ref) return null;
  const check = checkedBy(entry.ref);
  if (check) return { enforced_by: check };
  const text = coveredBy(entry.ref);
  if (text) return { covered_by: text };
  const way = entry.way_out;
  if (way?.kind === 'check' && way.ref && shippedFindingIds().has(way.ref)) return { enforced_by: way.ref };
  return null;
}
