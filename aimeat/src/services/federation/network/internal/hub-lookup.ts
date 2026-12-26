/**
 * @file src/services/federation/network/internal/hub-lookup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member asks the hub of one of its networks where another node is
 *   (GET /v1/federation/networks/:id/members/:nodeId, signed as a member), and checks the credential the
 *   hub answers: signed by that hub, or, for a member of a partner network (`via`), by the partner hub
 *   with the key from this node's own copy of the agreement, never with a key the answer brings.
 *
 *   Three answers, because two of them are not the same: the hub found the node, the hub says it has no
 *   such member for this node, or the hub did not answer. relay-send.ts goes on to the next network on
 *   the last two; node-keys.ts lets another network's word count only on the second.
 * @structure Found · askHub()
 * @usage
 *   const out = await askHub(deps, membership, 'aimeat-bob');
 *   if (out.answer === 'found') out.found.credential.public_key;
 * @version-history
 *   2026-12-23 — The request to the hub is signed whole (member-request.ts; security review portion 47).
 *   v1.0.0 — 2026-12-23 — Moved out of relay-send.ts, with the three answers told apart (security review
 *     portion 47).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { signMemberRequest } from '../member-request.js';
import { peerFetch } from '../../../../utils/peer-fetch.js';
import { stripTrailingSlashes } from '../../../../utils/url-validator.js';
import { logger } from '../../../../utils/logger.js';
import { MEMBERSHIP_KIND, readSignedDocument, type MembershipCredential } from '../documents.js';
import type { Membership } from '../store.js';
import { hubKeysOf } from '../relations.js';
import { usableAgreements } from './agreement-usable.js';

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> };

/** Where the hub found the target: in its own network, or in a partner network of an agreement. */
export type Found = { credential: MembershipCredential; across?: { network: string; hub: string; agreement: string } };

/** The partner credential of an answer with `via`, checked with the partner hub's key from this node's copy of the agreement. */
async function acrossCredential(m: Membership, via: unknown, signed: unknown, targetNode: string): Promise<Found | null> {
  const v = via as { network?: unknown; hub?: unknown; agreement?: unknown } | null;
  if (!v || typeof v.network !== 'string' || typeof v.hub !== 'string' || typeof v.agreement !== 'string') return null;
  const a = (await usableAgreements(m)).find(x => x.id === v.agreement && x.theirs.network === v.network && x.theirs.hub === v.hub);
  if (!a) return null;
  const cred = await readSignedDocument<MembershipCredential>(signed, MEMBERSHIP_KIND, { publicKey: a.theirs.hub_key, pqPublicKey: a.theirs.hub_pq_key ?? null });
  if (!cred.ok) return null;
  const c = cred.document;
  if (c.node_id !== targetNode || c.network !== a.theirs.network || c.hub !== a.theirs.hub || Date.parse(c.expires_at) <= Date.now()) return null;
  return { credential: c, across: { network: a.theirs.network, hub: a.theirs.hub, agreement: a.id } };
}

/**
 * Ask the hub of `m` for `targetNode`. `none`: the hub answered that it has no such member this node may
 * reach (404), or that this node is no member of its network any more (403). `unreachable`: anything
 * else, an answer that does not verify included. Never throws.
 */
export async function askHub(deps: Deps, m: Membership, targetNode: string): Promise<{ answer: 'found'; found: Found } | { answer: 'none' | 'unreachable' }> {
  try {
    const hub = stripTrailingSlashes(m.hubUrl);
    const url = `${hub}/v1/federation/networks/${encodeURIComponent(m.network)}/members/${encodeURIComponent(targetNode)}`;
    const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'GET', url });
    const r = await peerFetch(url, { headers }, { timeoutMs: deps.config.federationTimeoutMs });
    if (!r.ok) return { answer: 'unreachable' };
    if (r.status !== 200) return { answer: r.status === 404 || r.status === 403 ? 'none' : 'unreachable' };
    const data = (r.json as { data?: { credential?: unknown; via?: unknown } } | undefined)?.data;
    if (data?.via) {
      const across = await acrossCredential(m, data.via, data.credential, targetNode);
      return across ? { answer: 'found', found: across } : { answer: 'unreachable' };
    }
    const cred = await readSignedDocument<MembershipCredential>(data?.credential, MEMBERSHIP_KIND, hubKeysOf(m));
    if (!cred.ok || cred.document.node_id !== targetNode || cred.document.network !== m.network || cred.document.hub !== m.hub) return { answer: 'unreachable' };
    return { answer: 'found', found: { credential: cred.document } };
  } catch (err) {
    logger.warn('A hub lookup failed', { network: m.network, hub: m.hub, error: (err as Error).message });
    return { answer: 'unreachable' };
  }
}
