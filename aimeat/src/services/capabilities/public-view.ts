/**
 * @file src/services/capabilities/public-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form of a capability record that a reader outside the owner's side gets, for every
 *   route and tool that answers with a record: GET /v1/capabilities, GET /v1/capabilities/:id and
 *   aimeat_capabilities_get.
 *
 *   WHY. The stored row was answered as it is, so the webhook address of a public capability was
 *   readable without an account, and whoever read it could call the webhook past the node's sign-in,
 *   limits and call log. The operator's switch and note, the reason of a rejection and the text of the
 *   last failed call (which can repeat what another caller sent) came with it (security review portion
 *   33, F-c49030dd0d, F-b2105d9a8d).
 *
 *   THE FORM. The same fields, with `webhookUrl`, `operatorOverride`, `rejectionReason` and the text of a
 *   caller's failed call (`stats.lastError`) empty, and `has_webhook` that says whether there is a webhook.
 *   Two error texts stay: an AI function's, which is stored by its code alone (routes/capabilities.ts), and
 *   one that the owner's side reported itself to the telemetry route (`stats.lastErrorReported`). The
 *   owner's side (reach.ts isCapabilityOwnersSide) and the operator read the stored row.
 *
 *   The page size and the statuses a list answers without an account are here too, because they are the
 *   same question: what does somebody who owns nothing here get from the registry.
 * @structure PublicCapability · capabilityForReader(cap, reader) · LIST_MAX · LIST_MAX_ANONYMOUS ·
 *   listPage(raw) · listPageSize(raw, max)
 * @usage
 *   res.json(success(config.nodeId, capabilityForReader(cap, { identity, operator })));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33).
 */
import type { CapabilityRecord } from '../../storage/interface.js';
import { isCapabilityOwnersSide } from '../capabilities-record/reach.js';

/** A record as somebody outside the owner's side reads it. */
export type PublicCapability = CapabilityRecord & { has_webhook: boolean };

/** `cap` as this reader gets it: the stored record for the owner's side and the operator, else the public form. */
export function capabilityForReader(
    cap: CapabilityRecord, reader: { identity: string | null | undefined; operator: boolean },
): CapabilityRecord | PublicCapability {
    if (reader.operator || isCapabilityOwnersSide(cap, reader.identity)) return cap;
    const { lastErrorReported, ...stats } = cap.stats;
    return {
        ...cap,
        webhookUrl: null, operatorOverride: null, rejectionReason: null,
        has_webhook: !!cap.webhookUrl,
        stats: cap.source.type === 'ai-function' || lastErrorReported ? stats : { ...stats, lastError: null },
    };
}

/** The most rows one page of the list holds: what the Capabilities page asks for at a time. */
export const LIST_MAX = 500;
/** The same for a reader without an account. */
export const LIST_MAX_ANONYMOUS = 100;

const wholeNumber = (raw: unknown): number => (typeof raw === 'string' || typeof raw === 'number' ? Number.parseInt(String(raw), 10) : NaN);

/** The page asked for, 1 or more. */
export function listPage(raw: unknown): number {
    const n = wholeNumber(raw);
    return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 1_000_000) : 1;
}

/** The page size asked for, between 1 and `max`; 20 when none is given. */
export function listPageSize(raw: unknown, max: number): number {
    const n = wholeNumber(raw);
    return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : 20;
}
