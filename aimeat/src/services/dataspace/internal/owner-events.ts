/**
 * @file src/services/dataspace/internal/owner-events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owner of a package reads in the account events about the data space: a request that
 *   waits, and an agreement that started.
 *
 *   BOUNDED PER PARTICIPANT. The account events keep a window (services/account/events.ts), and a
 *   participant decides how often it asks. Of the negotiations one participant (or, for participants
 *   nobody vouched for, one did:web host) opens in a day, the first MAX_EVENTS_PER_DAY are told; the
 *   others are on the waiting list like any request, and nothing of the owner's own leaves the window for
 *   them. All request rows together keep to the share of one app (appShare), the older ones in the
 *   archive. An agreement the owner approved is always told.
 * @structure tellOwner
 * @usage await tellOwner(deps, n, 'dataspace_request', 'provider');
 * @version-history
 *   2026-12-23 — Initial, from ./negotiation.ts (security review portion 48, F-b842c91e46).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { appShare, recordAccountEvent } from '../../account/events.js';
import { didWebHost, type NegotiationRecord } from '../../dataspace-record/contract.js';
import { listNegotiations } from './store.js';

const MAX_EVENTS_PER_DAY = 10;
const DAY_MS = 86_400_000;

/** Who the day's count is for: the participant, or its host when nobody vouched for it. */
const groupOf = (n: NegotiationRecord): string =>
    (n.authMethod === 'static' || n.dataspace ? n.participantId : didWebHost(n.participantId) ?? n.participantId);

/** Is this one of the first negotiations its participant opened in the last day? */
async function withinDay(storage: Storage, n: NegotiationRecord): Promise<boolean> {
    const group = groupOf(n);
    const since = new Date(Date.now() - DAY_MS).toISOString();
    const before = (await listNegotiations(storage, n.ownerGhii)).filter(o => o.createdAt >= since && groupOf(o) === group
        && (o.createdAt < n.createdAt || (o.createdAt === n.createdAt && o.providerPid < n.providerPid)));
    return before.length < MAX_EVENTS_PER_DAY;
}

/** Tell the owner. `by` provider: a participant's message caused it, so its day's count applies. Never throws. */
export async function tellOwner(
    deps: { storage: Storage; config: AimeatConfig }, n: NegotiationRecord, kind: 'dataspace_request' | 'contract_started', by: 'provider' | 'owner',
): Promise<void> {
    const { storage, config } = deps;
    try {
        if (by === 'provider' && !await withinDay(storage, n)) return;
        await recordAccountEvent(storage, {
            ownerGhii: n.ownerGhii, kind, actorGaii: `dsp:${n.participantId}`, link: '/v1/dataspace/negotiations',
            ...(kind === 'dataspace_request'
                ? { subject: n.providerPid, data: { name: n.packageName ?? n.datasetId, who: n.participantId } }
                : { subject: n.agreementId ?? n.providerPid, data: { name: `${n.packageName} (Dataspace: ${n.participantId})` } }),
        }, config);
        if (kind === 'dataspace_request') await storage.trimAccountEvents(n.ownerGhii, appShare(config), kind);
    } catch (err) {
        // The request is on the waiting list whether or not the event was written.
        logger.warn('dataspace: the owner\'s event could not be written', { kind, pid: n.providerPid, error: String(err) });
    }
}
