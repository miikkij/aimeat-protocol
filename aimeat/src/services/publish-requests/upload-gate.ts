/**
 * @file src/services/publish-requests/upload-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish gate's caller at a presigned upload (PUT /v1/upload/:token), which carries
 *   neither roles nor scopes: only the principal the token was minted for (plan doc-mvcn6c7e4e5q, V4),
 *   and the gate's answer for the session that asked for the address (`publish_ask`, signed).
 *   That answer holds when it asks or refuses: the session can hold less than the agent's own record.
 *   An address whose session was allowed asks an agent's GAII again with the grant its own record holds
 *   now, as the upload endpoint's operator answer is (routes/upload.ts): it holds publish:public only
 *   while its owner has ticked it.
 *   A bare account name is the owner in person, whom the gate never asks: no PublishGateInput.
 * @structure uploadPublishGate(storage, nodeId, sub) · uploadDoorGate(storage, nodeId, sub, carried)
 * @usage
 *   const gate = await uploadPublishGate(storage, config.nodeId, verified.sub);
 *   const gate = await uploadDoorGate(storage, config.nodeId, verified.sub, publishAskFromMeta(meta.publish_ask));
 * @version-history
 *   2026-12-30 — uploadDoorGate: a skill or cortex sent to an address that a session without
 *     publish:public asked for waits for the owner, also when the agent's own record holds the permission.
 *   v1.0.0 — 2026-10-18 — Initial: the skill ZIP and the cortex ZIP (plan doc-mvcn6c7e4e5q, V4).
 */
import type { Storage } from '../../storage/interface.js';
import { agentSessionCaller } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import type { PublishAsk } from './ask.js';
import { carriedGateOf, type DoorGate, type PublishGateInput } from './door.js';

export async function uploadPublishGate(storage: Storage, nodeId: string, sub: string): Promise<PublishGateInput | undefined> {
  if (!sub.includes('#')) return undefined;
  // A deleted agent holds nothing, so it is asked about.
  const agent = await storage.getAgent(sub);
  return { caller: agentSessionCaller(sub, localAccountName(sub), agent?.defaultScopes ?? [], nodeId, storage) };
}

/** The gate of a skill or cortex upload: the answer the address carries when it asks or refuses, else the uploader asked now. */
export async function uploadDoorGate(storage: Storage, nodeId: string, sub: string, carried: PublishAsk | null): Promise<DoorGate | undefined> {
  return carriedGateOf(carried, localAccountName(sub)) ?? await uploadPublishGate(storage, nodeId, sub);
}
