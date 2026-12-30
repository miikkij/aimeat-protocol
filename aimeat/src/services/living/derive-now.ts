/**
 * @file src/services/living/derive-now.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One section of one living document, written now for the person who has it open. The page's
 *   "Pulse now" (public/js/services/living.js pulseInstance) gathers and stores by itself, and asks here
 *   for the text. Until 2026-12-30 the page composed the prompt in the browser and sent it to
 *   POST /v1/ai/complete, where a source is only text, so the rules of the place it came from did not
 *   apply to it (security review portion 98). Here the sources are the stored records, and they pass the
 *   same step as the scheduled pulse's (./internal/derive-section.ts).
 *
 *   WHICH RECORDS. The document and its sources are read over the caller's own identities, the owner's GHII
 *   first, as the page lists them (services/owner-scope/memory.ts), so a source one of the owner's agents
 *   holds is in. A document of another account is not found.
 *
 *   Nothing is written. The caller stores the text, as a waiting change when the document asks for approval.
 * @structure LivingDeriveError · DerivedNow · deriveSectionNow()
 * @usage const out = await deriveSectionNow({ storage, config }, caller, loc, slot, aiCallerOf(req, config.nodeId));
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { objectValue } from '../../utils/stored-value.js';
import type { CallerContext } from '../caller-context.js';
import type { CompleteForOwnerOptions } from '../ai/completion.js';
import { getOwnerScopeMemory, listOwnerScopeMemory } from '../owner-scope/memory.js';
import { readsAsOwner } from '../owner-scope/scope-read.js';
import { deriveSection, type DerivedSection } from './internal/derive-section.js';
import { isLivingConfig, livingCharter, livingScope, livingSections } from './internal/living-config.js';
import { configKey, wsRoot, type Loc } from './internal/pulse-store.js';

/** A refusal of this step itself: the document, the section or its sources are not there. */
export class LivingDeriveError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); this.name = 'LivingDeriveError'; }
}

export interface DerivedNow {
  answer: DerivedSection['answer'];
  content: string;
  /** The ids of the sources the model was given. */
  derivedFrom: string[];
  /** How many active sources were left out of the call. */
  leftOut: number;
}

/** Write one section from its active sources, for its owner. The owner pays, as for any call of the page. */
export async function deriveSectionNow(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, loc: Loc, slot: string,
  who: Pick<CompleteForOwnerOptions, 'caller' | 'verifiedApp' | 'lang'>,
): Promise<DerivedNow> {
  const { storage, config } = deps;
  const cfg = (await getOwnerScopeMemory(storage, config.nodeId, caller.owner, configKey(loc)))?.value;
  if (!isLivingConfig(cfg)) throw new LivingDeriveError('NOT_FOUND', 404, 'No living document of yours is at this address.');
  const sec = livingSections(cfg).find(s => s.slot === slot);
  if (!sec) throw new LivingDeriveError('NOT_FOUND', 404, 'The document has no such section.');

  const copies = (await listOwnerScopeMemory(storage, config.nodeId, caller.owner, { prefix: `${wsRoot(loc)}.living-src.${loc.docId}__` }))
    .filter(rec => {
      const src = objectValue(rec.value);
      return !!src && String(src.slot) === slot && src.active !== false;
    });
  if (!copies.length) throw new LivingDeriveError('NO_SOURCES', 409, 'The section has no active source to write from. Add a source first.');

  const { answer, given, leftOut } = await deriveSection(deps,
    { holder: caller.ownerGhii, reader: caller.principal, readsAll: readsAsOwner(caller) },
    { section: sec.section, desc: sec.desc, documentScope: livingScope(livingCharter(cfg)) },
    copies, { appId: 'living', ...who });
  return { answer, content: (answer.content || '').trim(), derivedFrom: given.flatMap(s => (s.id ? [s.id] : [])), leftOut };
}
