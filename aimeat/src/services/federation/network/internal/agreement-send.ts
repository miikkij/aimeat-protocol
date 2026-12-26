/**
 * @file src/services/federation/network/internal/agreement-send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a hub sends an agreement message to the other hub: signed with its node key over the
 *   agreement id and the body, answered with the other hub's data or its refusal, and when one that did not
 *   arrive is sent again. Used by the proposals and decisions (agreement-hub.ts), the handover
 *   (agreement-handover.ts) and the answer to a handover (handover-ask.ts).
 * @structure AgreementDeps · bodyHash() · sendToHub() · nextTry()
 * @usage const sent = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/end', { kind: 'end', … });
 * @version-history
 *   2026-12-24 — A message to a partner hub goes through peerFetchNamed, which never opens a private address (code scanning 1936).
 *   v1.0.0 — 2026-12-23 — Initial: sendToHub and nextTry moved from agreement-hub.ts as they were; the handover
 *     had a copy of its own (security review portion 47).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { stripTrailingSlashes } from '../../../../utils/url-validator.js';
import { peerFetchNamed } from '../../../../utils/peer-fetch-named.js';
import { signNodeRequest } from '../../../signed-node-request.js';

export interface AgreementDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'> }
type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The digest of a message body, which its signature covers. */
export const bodyHash = (b: unknown): string => createHash('sha256').update(JSON.stringify(b ?? {})).digest('hex');

/** Send a hub-to-hub agreement message to `url`, signed for `hub`. */
export async function sendToHub(deps: AgreementDeps, url: string, hub: string, path: string, body: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
  const headers = await signNodeRequest(deps.storage, deps.config, hub, { agreement_id: typeof body.agreement_id === 'string' ? body.agreement_id : '', body_hash: bodyHash(body) });
  if (!headers['x-signature']) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const answer = await peerFetchNamed(`${stripTrailingSlashes(url)}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return refuse(502, 'HUB_UNREACHABLE', `The other hub did not answer (${answer.reason}).`);
  const env = (answer.json ?? {}) as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  if (answer.status >= 400 || !env.data) return refuse(answer.status >= 400 ? answer.status : 502, env.error?.code ?? 'REFUSED', env.error?.message ?? 'The other hub refused.');
  return { ok: true, data: env.data };
}

/** The first try again after five minutes, then each one twice as late as the last, a day apart at most. */
export const nextTry = (tries: number): string => new Date(Date.now() + Math.min(86_400_000, 300_000 * 2 ** Math.min(tries, 10))).toISOString();
