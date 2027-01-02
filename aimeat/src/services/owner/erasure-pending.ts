/**
 * @file src/services/owner/erasure-pending.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account name an erasure keeps reserved because a clean-up step failed
 *   (services/owner/erasure.ts).
 *
 *   WHY. Each clean-up step of an erasure removes rows stored under the account name or the GHII the
 *   name gives: the mailbox connection, the passkeys, the extensions the person installed, the grants
 *   others made to the account. A step that fails is tolerated, so the person's erasure still finishes,
 *   which is their right. But until 2026-12-15 the erasure then released the name all the same, and
 *   the next person to register it received the rows the failed step left (F-2eeac82ed3). Now the
 *   erasure finishes and the name stays reserved until the failed steps are run again and succeed
 *   (Jouni, 2026-12-15). An erasure with every step done releases the name at once, as before.
 *
 *   HOW THE NAME IS HELD. The owner record is written again, inside the erasure's transaction, as a
 *   reservation: no roles, no key, deactivated by `erasure`. Every registration path asks whether an
 *   owner record holds the name, so each one answers that the name is taken, as for any taken name. The
 *   record holds nothing of the person; their profile, agents and data are gone with the cascade. Beside
 *   it, under `system@<nodeId>`, a record names the steps that failed, the agents the account had (their
 *   GAIIs reach rows the retry must find) and the erasure's pseudonym, so a retry names the same party.
 *
 *   WHAT THE OPERATOR SEES AND DOES. One incident on the Security page per such erasure, with one entry
 *   for the name: "retry" runs the erasure of the reserved name again (services/owner/erasure-retry.ts),
 *   on the page, with POST /v1/admin/security/incidents/:id/resolve { name, resolution: "retry" }, with
 *   the MCP tool aimeat_admin_incident_resolve or its CLI twin; "keep" leaves the name reserved. Erasing
 *   the reserved name again on the Accounts page runs the same erasure.
 * @structure ERASURE_PENDING_PREFIX · ERASURE_NAME_INCIDENT_TYPE · PendingErasure ·
 *   readPendingErasure · reserveErasedName · markPendingErasure · forgetPendingErasure · reportReservedName
 * @usage if (failed.length) await reserveErasedName(storage, nodeId, { name, agents, pseudonym, steps, at });
 * @version-history
 *   2027-01-02 — markPendingErasure, for an erasure that a restore asks again (erasure-after-restore.ts).
 *   2026-12-29 — forgetPendingErasure deletes for good, not to the bin (security review portion 92, part K).
 *   2026-12-27 — isErasureReservation moved to erasure-reservation.ts, which imports no other service.
 *   2026-12-15 — Initial (F-2eeac82ed3; the developer's decision of 2026-12-15).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { recordSecurityIncident } from '../security-incident.js';
import { ERASURE_RESERVED_BY } from '../account/erasure-reservation.js';
import { refreshWithheld } from '../moderation/withheld.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { logger } from '../../utils/logger.js';

/** The record under `system@<nodeId>` that names what an erasure left: `<prefix><name>`. */
export const ERASURE_PENDING_PREFIX = 'erasure.pending.';

/** The Security page incident's type, which services/incident-acts/decisions.ts dispatches on. */
export const ERASURE_NAME_INCIDENT_TYPE = 'erasure_name_reserved';

/** What an erasure left to do for a name it keeps reserved. */
export interface PendingErasure {
  name: string;
  /** The GAIIs of the account's agents: rows keyed by them are what the retry must still find. */
  agents: string[];
  /** The erasure's pseudonym, so a retry names the same party in the logs it rewrites. */
  pseudonym: string;
  /** The clean-up steps that failed. */
  steps: string[];
  at: string;
}

const systemOwner = (nodeId: string): string => `system@${nodeId}`;

/** The record of what an earlier erasure of `name` left, or null. */
export async function readPendingErasure(storage: Storage, nodeId: string, name: string): Promise<PendingErasure | null> {
  const rec = await storage.getMemory(systemOwner(nodeId), `${ERASURE_PENDING_PREFIX}${name}`);
  const v = rec?.value as Partial<PendingErasure> | undefined;
  return v && v.name === name
    ? { name, agents: Array.isArray(v.agents) ? v.agents.filter(a => typeof a === 'string') : [], pseudonym: String(v.pseudonym ?? ''), steps: Array.isArray(v.steps) ? v.steps.map(String) : [], at: String(v.at ?? '') }
    : null;
}

/**
 * Keep the name reserved: the owner record written again as a reservation, and the record of what is
 * left. Called inside the erasure's transaction, after the cascade removed the owner record, so the
 * name is never free in between.
 */
export async function reserveErasedName(storage: Storage, nodeId: string, p: PendingErasure): Promise<void> {
  // createOwner writes no deactivation on either provider, so it is set in a second write of the same
  // transaction.
  await storage.createOwner({ name: p.name, displayName: '', publicKey: '', roles: [], createdAt: p.at });
  await storage.updateOwner(p.name, { disabledAt: p.at, disabledBy: ERASURE_RESERVED_BY });
  await refreshWithheld();
  await storage.setMemory({
    key: `${ERASURE_PENDING_PREFIX}${p.name}`, ownerGaii: systemOwner(nodeId), value: p as unknown as Record<string, unknown>,
    visibility: 'private', tags: ['erasure'], ttlHours: null, version: 1, createdAt: p.at, updatedAt: p.at,
  });
}

/** Name one more step on the record, for a later run to know by. A name with no record gets none. */
export async function markPendingErasure(storage: Storage, nodeId: string, name: string, step: string): Promise<void> {
  await updateRecord<PendingErasure | undefined>(
    storage, systemOwner(nodeId), `${ERASURE_PENDING_PREFIX}${name}`, v => v as PendingErasure | undefined,
    cur => (!cur || cur.steps.includes(step) ? UNCHANGED : { ...cur, steps: [...cur.steps, step] }), { tag: 'erasure' },
  );
}

/**
 * The record of what an erasure left goes, once a later erasure of the name finished every step. For good, not
 * to the bin: it holds the name, the agents and the pseudonym together.
 */
export async function forgetPendingErasure(storage: Storage, nodeId: string, name: string): Promise<void> {
  await storage.bulkDeleteMemory([{ ownerGaii: systemOwner(nodeId), key: `${ERASURE_PENDING_PREFIX}${name}` }]);
}

/** One incident on the Security page for a reserved name. Never throws: the erasure already stands. */
export async function reportReservedName(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, p: PendingErasure): Promise<void> {
  const steps = p.steps.join(', ');
  try {
    await recordSecurityIncident(storage, config, {
      type: ERASURE_NAME_INCIDENT_TYPE,
      code: 'ERASURE_STEPS_FAILED',
      actorGhii: `system@${config.nodeId}`,
      actorName: 'node',
      source: 'erasure',
      detail: `The account "${p.name}" was erased, but these clean-up steps failed: ${steps}. They remove rows stored under the account name, `
        + 'so the name stays reserved: registering it answers that the name is taken, and the next holder cannot receive those rows. '
        + 'Run the erasure again when the cause is fixed: on the Security page, or with POST /v1/admin/security/incidents/{id}/resolve '
        + `{ "name": "${p.name}", "resolution": "retry" }. When every step succeeds, the name is free.`,
      params: { name: p.name, steps },
      entries: [{
        id: p.name, kind: 'erasure_reserved_name', where: `${ERASURE_PENDING_PREFIX}${p.name}`, action: 'retry', status: 'open',
        what: `the account name "${p.name}" is reserved because these erasure steps failed: ${steps}`,
        params: { name: p.name, steps },
      }],
    });
  } catch (err) {
    logger.warn('owner-erasure: the reserved name was not reported on the Security page', { name: p.name, error: String(err) });
  }
  logger.warn('owner-erasure: erasure steps failed; the name stays reserved until they run again', { name: p.name, steps });
}
