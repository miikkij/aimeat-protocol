/**
 * @file src/services/intake/form-writer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose name a public form's submission is stored under, decided at every submission:
 *   the form's owner while they may still write the space, the organism itself when they may not,
 *   and nobody when the workspace is archived.
 *
 *   WHY (unit review 2026-12-10, F-97f573096d). A form writes as the identity that stored its config
 *   record (./form-owner.ts), and nothing asked whether that identity still had the right. A member
 *   removed from the organism, an account the operator deactivated, a deleted agent or a member who
 *   lost the role kept a working form, and every new submission was written in their name, against
 *   their memory budget, into a workspace they could no longer write; an archived workspace took
 *   submissions too. A member's departure moves the config record to the organism (services/workspace/
 *   place-held.ts), which covers leaving and removal but not the other cases.
 *
 *   THE RULE (ruled by the developer on 2026-12-11, decision 1b). The form keeps working: when its owner
 *   no longer passes the checks a member's own publish passes (services/workspace/operations/records-publish-op.ts:
 *   an active member or an attached agent, a role that may write the space, the workspace's own access
 *   rule), the submission is stored in the organism's own namespace (`organism:<id>`,
 *   services/place/own-namespace.ts), as the content of a member who left is. The owner's account
 *   being deactivated counts as not passing, because nothing acts in a deactivated account's name
 *   (services/account/deactivated.ts). An archived workspace is read-only for everybody, so its form
 *   takes nothing and answers as a form that is not there.
 * @structure FormWriter · formWriterOf
 * @usage const w = await formWriterOf({ storage, config }, org, ws, cfg.namespace, cfg.ownerGhii);
 *   if (!w.ok) return res.status(404) ...; else publish as w.publisher
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (unit review 2026-12-10, F-97f573096d).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountOf, parseGaiiLoose } from '../../utils/gaii.js';
import { deactivatedSince } from '../account/deactivated.js';
import { isAnOrganismNamespace, organismNamespace } from '../place/own-namespace.js';
import { canWriteNamespaceRule } from '../place/record-helpers.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { memberRoleOf as organismMemberRoleOf } from '../workspace/share.js';
import { archivedRefusal } from '../workspace/operations/write-guards.js';

/** The identity a submission is stored under, or why the form takes nothing. */
export type FormWriter =
  | { ok: true; publisher: string; heldByOrganism: boolean }
  | { ok: false; reason: 'archived' };

/** Does `holder` still pass the checks a member's own publish into this space passes? */
async function mayStillWrite(
  deps: { storage: Storage; config: AimeatConfig }, org: string, ws: string, namespace: string, holder: string,
): Promise<boolean> {
  const { storage } = deps;
  const owner = localAccountOf(holder);
  if (!owner) return false;
  const isAgent = parseGaiiLoose(holder).agent !== '';
  if (isAgent && !(await storage.getAgent(holder))) return false;
  if (await deactivatedSince(storage, owner)) return false;
  const organism = await storage.getOrganism(org);
  if (!organism) return false;
  const attached = isAgent && (organism.agentGaiis ?? []).includes(holder);
  const membership = await storage.getMembership(org, owner);
  if (!attached && membership?.status !== 'active') return false;
  const role = await organismMemberRoleOf(storage, organism, org, { sub: holder, owner });
  if (role !== 'creator' && role !== 'admin' && role !== 'member') return false;
  if (!canWriteNamespaceRule(role, namespace)) return false;
  const refusal = await checkOrganismNamespaceAccess(deps,
    { principal: holder, owner, roles: isAgent ? ['agent'] : ['owner'] },
    `organism.${org}.w.${ws}.${namespace}.form-writer-probe`, 'write');
  return refusal === null;
}

/**
 * Whose name the form at `org/ws` stores its next submission under. `holder` is the identity that
 * stored the form's config record (./form-owner.ts formConfigOfRecord).
 */
export async function formWriterOf(
  deps: { storage: Storage; config: AimeatConfig }, org: string, ws: string, namespace: string, holder: string,
): Promise<FormWriter> {
  if (await archivedRefusal(deps.storage, `organism.${org}.w.${ws}.`)) return { ok: false, reason: 'archived' };
  if (isAnOrganismNamespace(holder)) return { ok: true, publisher: holder, heldByOrganism: true };
  if (await mayStillWrite(deps, org, ws, namespace, holder)) return { ok: true, publisher: holder, heldByOrganism: false };
  return { ok: true, publisher: organismNamespace(org), heldByOrganism: true };
}
