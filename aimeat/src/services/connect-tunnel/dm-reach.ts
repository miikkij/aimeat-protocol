/**
 * @file src/services/connect-tunnel/dm-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a `dm.inbound` delivery over the connector tunnel carries, given the permissions
 *   the receiving identity holds now.
 *
 *   WHY. Every read of a direct message addressed to an agent asks `messages:read`: GET
 *   /v1/messages/agent-inbox and /agent-thread, the MCP tools aimeat_dm_inbox and aimeat_dm_thread,
 *   and the SSE stream's `messages` domain. The tunnel push carried the subject, the sender and a
 *   preview of the body to the same identity without asking anything (secaudit2026oct31w2,
 *   connect-tunnel/delivery-push-ignores-identity-scopes).
 *
 *   WHAT IT DOES (the developer's ruling 2 of 2026-10-31). An identity whose current permissions
 *   cover `messages:read` gets the payload unchanged. Any other identity gets an arrival notice: the
 *   delivery id, the time, and a sentence saying the message waits until the person allows reading.
 *   The refusal is noted for an agent (services/agent-record/refusals.ts), which asks the owner once with
 *   Allow and Don't allow (services/permission/permission-ask-notice.ts withheldDmNotice). After Allow the next
 *   delivery is whole.
 *
 *   CURRENT PERMISSIONS. The tunnel keeps the token it verified at upgrade or attach, so the check
 *   narrows it to the agent's record the way every REST request does (auth/effective-scopes.ts).
 *
 *   CONTENT RISK MARKS. A payload that goes out whole carries the marks its reader gets from
 *   aimeat_dm_inbox (services/agent/dm-risk.ts dmRiskFor): a marked message carries `content_risk`, and
 *   one held from AI readers goes out with its subject and preview left out. Every builder of the
 *   delivery (services/message-record/dm-inbound.ts) passes through here, so the five senders are covered.
 * @structure DM_READ_SCOPE · WITHHELD_DM_CALL · WITHHELD_DM_NOTE · withheldDmPayload(payload) ·
 *   dmPayloadForReach(deps, identity, payload)
 * @usage
 *   if (evt.kind === 'dm.inbound') void dmPayloadForReach({ storage, config }, conn.identity, evt.payload).then(push);
 * @version-history
 *   v1.1.0 -- 2026-12-16 -- SECURITY: the payload carries the content risk marks the inbox read gives,
 *     and a held message's words are left out; the push handed them over unmarked (security review
 *     portion 21, F-e0e3ec6959).
 *   v1.0.0 -- 2026-10-31 -- Initial (secaudit2026oct31w2 round 10, W2-13).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { VerifiedToken } from '../../auth/jwt.js';
import { ownerGhiiOf, resolveIdentity } from '../../utils/gaii.js';
import { deliveryTargetFor } from '../../utils/messaging.js';
import { withRisk } from '../content/risk-read.js';
import { dmRiskFor } from '../agent/dm-risk.js';
import { withCurrentScopes } from '../../auth/effective-scopes.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { noteAgentRefusal } from '../agent-record/refusals.js';
import { logger } from '../../utils/logger.js';

/** The permission every read of a direct message addressed to the caller asks. */
export const DM_READ_SCOPE = 'messages:read';

/**
 * The `call` a withheld delivery is noted under on the agent's refusals. The agent's card shows it,
 * and services/permission/permission-ask-notice.ts reads it to ask the owner in words about a message.
 */
export const WITHHELD_DM_CALL = 'connector delivery of a direct message';

/** What the receiving AI reads on an arrival notice. English, because a model reads it. */
export const WITHHELD_DM_NOTE = 'A direct message arrived for you, but you may not read messages yet. '
  + 'Your person has been asked whether to allow it. When they allow it, messages reach you whole, '
  + 'and this one waits in your inbox.';

/** The arrival notice: the delivery id and time, nothing of the message itself. */
export function withheldDmPayload(payload: unknown): Record<string, unknown> {
  const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  return {
    id: typeof p.id === 'string' ? p.id : null,
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : null,
    readable: false,
    needs: [DM_READ_SCOPE],
    note: WITHHELD_DM_NOTE,
  };
}

/**
 * The payload `identity` may receive for one `dm.inbound` delivery: unchanged when its current
 * permissions cover `messages:read`, else the arrival notice, with the refusal noted so the owner is
 * asked. Never throws: a failed read of the agent record falls back to the token's own permissions,
 * as the REST check does.
 */
export async function dmPayloadForReach(
  deps: { storage: Storage; config: AimeatConfig }, identity: VerifiedToken, payload: unknown,
): Promise<unknown> {
  const { storage } = deps;
  let scopes: readonly string[] = identity.scopes ?? [];
  try {
    scopes = (await withCurrentScopes(storage, identity)).scopes ?? [];
  } catch (err) {
    logger.warn('connect tunnel: current permissions not read; the token\'s own permissions decide', { principal: identity.sub, error: String(err) });
  }
  if (!scopeIsCovered(scopes, DM_READ_SCOPE)) {
    noteAgentRefusal(identity, [DM_READ_SCOPE], false, WITHHELD_DM_CALL);
    return withheldDmPayload(payload);
  }
  return withDmRisk(deps, identity, payload);
}

/**
 * The payload with the content risk marks its reader gets on aimeat_dm_inbox (services/agent/dm-reads.ts
 * dmRiskFor), read on the stored message the payload names, so the marks and a hold are the ones the
 * inbox read finds: a marked message carries `content_risk`, a held one goes out with its subject and
 * preview left out. A payload whose message is not found is read on its own subject and preview. A read
 * that fails leaves the subject and preview out, because whether the reader may have them is not known.
 */
async function withDmRisk(deps: { storage: Storage; config: AimeatConfig }, identity: VerifiedToken, payload: unknown): Promise<unknown> {
  const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
  if (!p || typeof p.id !== 'string') return payload;
  // The tunnel's holder is an agent or an ecosystem app (connect-tunnel holder rule), never the person in person.
  const principal = resolveIdentity(identity, deps.config.nodeId);
  const reader = { principal, ownerGhii: ownerGhiiOf(principal), inPerson: false };
  try {
    const mailbox = deliveryTargetFor(principal);
    const stored = await deps.storage.getDirectMessage(p.id, mailbox);
    const message = stored ?? {
      id: p.id, ownerGhii: mailbox, senderGhii: typeof p.senderGhii === 'string' ? p.senderGhii : '',
      subject: typeof p.subject === 'string' ? p.subject : null, body: typeof p.preview === 'string' ? p.preview : '',
    };
    const rr = await dmRiskFor(deps, reader, [message]);
    return withRisk(p, rr.items[0] ?? null, DM_PAYLOAD_CONTENT_FIELDS);
  } catch (err) {
    logger.warn('connect tunnel: the content risk marks of a direct message were not read; its words are left out', { principal: identity.sub, error: String(err) });
    return { ...p, subject: null, preview: null };
  }
}

/** The fields of a `dm.inbound` payload that carry the message's words. */
const DM_PAYLOAD_CONTENT_FIELDS = ['subject', 'preview'] as const;
