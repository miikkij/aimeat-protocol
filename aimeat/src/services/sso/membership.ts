/**
 * @file src/services/sso/membership.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one effect of an SSO connection's organism binding (BR-04 R1): a person who
 *   arrives through the organisation's identity provider — SAML sign-in or SCIM provisioning —
 *   becomes a MEMBER of the organisation's organism. Nothing else: no roles, no workspace grants,
 *   no group sync in v1.
 *
 *   This deliberately does NOT go through joinOrganism(): that door enforces the organism's own
 *   joinPolicy, and an organisation organism is typically invite_only — here the operator already
 *   authorized membership by binding the connection, which IS the invitation, standing.
 * @structure ensureSsoMembership(storage, conn, ownerName, config) — idempotent, best-effort for callers.
 * @usage await ensureSsoMembership(storage, conn, ghii.ownerName, config);
 * @version-history
 *   v1.1.0 — 2026-12-25 — The membership is read and made in the organism's member-list lock, so two
 *     arrivals of one person at once make one row (security review portion 61b, D2).
 *   v1.0.2 — 2026-12-25 — The row and the name on the list are one write, stored only while the person's
 *     account stands (security review portion 58, C1).
 *   v1.0.1 — 2026-12-14 — The person's name goes onto the organism's member list as the list is now
 *     (storage addOrganismMemberName), so a member change made at the same moment is not lost.
 *   v1.0.0 — 2026-08-23 — Initial (BR-04 phases 2-3).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, SsoConnectionRecord } from '../../storage/interface.js';
import { accountsNow } from '../account/late-write.js';
import { emitChange } from '../event-bus.js';
import { inMemberListOrder } from '../organism-record/member-list-lock.js';
import { logger } from '../../utils/logger.js';

/**
 * Make sure `ownerName` is an active member of the connection's organism. No-op when the
 * connection has no binding, the organism is gone, or a membership row already exists in any
 * status — a ban or a pending invitation is a decision this function must not overwrite.
 */
export async function ensureSsoMembership(storage: Storage, conn: SsoConnectionRecord, ownerName: string, config: AimeatConfig): Promise<void> {
  const organismId = conn.organismId;
  if (!organismId) return;
  try {
    const accounts = await accountsNow(storage, null, [ownerName]);
    const organism = await storage.getOrganism(organismId);
    if (!organism) {
      logger.warn('SSO connection points at a missing organism; membership skipped', { connection: conn.id, organism: organismId });
      return;
    }
    // Most sign-ins are a member's, and take no lock.
    if (await storage.getMembership(organismId, ownerName)) return;
    const made = await inMemberListOrder(storage, config, organismId, async () => {
      // Read again in the lock: a second arrival, an invitation or a block may have written the row.
      if (await storage.getMembership(organismId, ownerName)) return false;
      await accounts.write(async () => {
        await storage.createMembership({
          id: randomUUID(),
          organismId,
          ghii: ownerName,
          role: 'member',
          status: 'active',
          joinedAt: new Date().toISOString(),
          invitedBy: `sso:${conn.id}`,
        });
        // One name onto the list as it is now: written from the organism read above, a member who left
        // or was removed meanwhile came back onto the list.
        await storage.addOrganismMemberName(organismId, ownerName);
      });
      return true;
    });
    if (made) emitChange('organisms');
  } catch (err) {
    // Best-effort by contract: a broken organism must not refuse a valid sign-in or provision.
    logger.warn('ensureSsoMembership failed; the person is in, the membership is not', {
      connection: conn.id, owner: ownerName, error: String(err),
    });
  }
}
