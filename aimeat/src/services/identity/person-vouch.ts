/**
 * @file src/services/identity/person-vouch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a node checks the persistent identifier a home vouches for (federation phase 4,
 *   4.1, plan doc-mxmp8be9l8tj): at a sign-in through the home (login-federated.ts) and on a
 *   forwarded call (member-act/act.ts).
 *
 *   The home signs the person's identifier into what it sends. This node takes it only when the
 *   person's log (person-log.ts) says that this home is the person's home now, with the node key
 *   this node holds for it, and the same address. The log comes with the request, or from this
 *   node's copy, or from the home itself (GET /v1/federation/person/{id}/log at the address of the
 *   peer record, never an address the request names). A copy that the home's answer forks from is
 *   refused, never replaced.
 * @structure fetchPersonLog() · vouchedPerson()
 * @usage
 *   const p = await vouchedPerson({ storage, config }, { peer, personId, ghii, log: body.person_log });
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { verifyPersonLog, type PersonLog, type PersonState } from './internal/person-log.js';
import { keepRemoteLog, remoteLogOf } from './person-store.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The log of `id` as the node at `url` answers it, or null. */
export async function fetchPersonLog(url: string, id: string, timeoutMs: number): Promise<PersonLog | null> {
  const answer = await peerFetch(`${url.replace(/\/+$/, '')}/v1/federation/person/${encodeURIComponent(id)}/log`, {}, { timeoutMs });
  if (!answer.ok || answer.status !== 200) return null;
  const log = (answer.json as { data?: { log?: unknown } } | undefined)?.data?.log;
  return log && typeof log === 'object' ? log as PersonLog : null;
}

const matches = (s: PersonState, peer: { nodeId: string; publicKey?: string }, personId: string, ghii: string): boolean =>
  s.id === personId && s.home.node_id === peer.nodeId && (!peer.publicKey || s.home.key === peer.publicKey) && s.ghii === ghii;

/**
 * The person `personId` at `ghii`, vouched for by `peer` as their home: the log says so, and this
 * node keeps it. Asks the home for the log when neither the request nor this node's copy says so.
 */
export async function vouchedPerson(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'federationTimeoutMs'> },
  input: { peer: { nodeId: string; url: string; publicKey?: string }; personId: string; ghii: string; log?: unknown },
): Promise<{ ok: true; state: PersonState } | Refusal> {
  const tryLog = async (log: unknown): Promise<{ ok: true; state: PersonState } | Refusal | null> => {
    if (!log) return null;
    const read = await verifyPersonLog(log);
    if (!read.ok || !matches(read.state, input.peer, input.personId, input.ghii)) return null;
    const kept = await keepRemoteLog(deps.storage, log);
    if (!kept.ok) return kept;
    return matches(kept.state, input.peer, input.personId, input.ghii) ? kept : null;
  };
  const sent = await tryLog(input.log);
  if (sent) return sent;
  const held = await remoteLogOf(deps.storage, input.personId);
  if (held) {
    const read = await verifyPersonLog(held);
    if (read.ok && matches(read.state, input.peer, input.personId, input.ghii)) return read;
  }
  const fetched = await tryLog(await fetchPersonLog(input.peer.url, input.personId, deps.config.federationTimeoutMs));
  if (fetched) return fetched;
  return refuse(401, 'PERSON_NOT_VOUCHED', `The log of ${input.personId} does not name ${input.peer.nodeId} as the home of ${input.ghii}.`);
}
