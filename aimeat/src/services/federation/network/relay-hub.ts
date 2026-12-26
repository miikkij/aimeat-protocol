/**
 * @file src/services/federation/network/relay-hub.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hub's half of a message between two members with no direct link (federation phase
 *   5.1, decisions V1 and V2): where a member is, and passing an envelope on.
 *
 *   WHERE A MEMBER IS. A member asks for another member by node id; the hub answers that member's
 *   credential, signed by the hub now, when the target is a live member and the network's rules give
 *   messages between the two roles. A member the rules keep from the asker is answered as not found,
 *   so a lookup does not list who is in the network.
 *
 *   PASSING ON. The hub checks the envelope's outside (the sender is the member that signed the
 *   request, the network and hub are this one, the credential in it is one the hub holds for that member
 *   now, the target is a live member, the roles allow messages) and posts it to the target with its own signed request. It keeps nothing: when the target does not
 *   answer, the sender is told so and tries again later (V2). It counts what it passed on and what came
 *   back refused, per network and day, for the Federation page; the count names no sender and no text.
 * @structure lookupMember() · relayEnvelope() · carriesHeldCredential() · postToMember() · credentialOfMember() · liveMember() · rulesOf() · relayCounts() · RELAY_PATH
 * @version-history
 *   2026-12-24 — An envelope to a member goes through peerFetchNamed, which never opens a private address (code scanning 1936).
 *   2026-12-16 — A message, receipt or reaction a member could not take is kept for its next sync, answered 202 held (federation phase B.4).
 *   v1.3.0 — 2026-12-15 — A work step passes on when the two roles' relation gives routed work (allowRouting),
 *     and a lookup answers for a member the asker may message or send work to (federation phase 5.3).
 *   v1.2.0 — 2026-12-15 — An envelope passes on only with a credential the hub holds for its sender now
 *     (carriesHeldCredential): a credential the hub withdrew, for one when it admitted the member again with
 *     another role, is refused here, since a receiver may hold withdrawals up to a day old.
 *   v1.1.0 — 2026-12-15 — postToMember, credentialOfMember, liveMember, rulesOf and countRelay are exported for the
 *     relay between two networks (relay-agreement.ts; federation phase 5.2), unchanged.
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { signNodeRequest } from '../../signed-node-request.js';
import { peerFetchNamed } from '../../../utils/peer-fetch-named.js';
import { stripTrailingSlashes, validateOutboundUrl } from '../../../utils/url-validator.js';
import { updateRecord } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { takeInboundMessage } from '../../message/inbound-limits.js';
import { MEMBERSHIP_KIND, readSignedDocument, relationBetween, signDocument, type MembershipCredential, type NetworkRules, type SignedDocument } from './documents.js';
import { NETWORK_GAII, type HubMember, type HubNetwork } from './store.js';
import { RELAY_KIND, relayFlagOf } from './internal/relay-envelope.js';
import { holdEnvelope, HOLD_DAYS } from './relay-hold.js';

/** Where a member's node takes a relayed envelope. */
export const RELAY_PATH = '/v1/federation/relayed';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const live = (m: HubMember, now: number) => !m.revokedAt && !m.supersededAt && !m.movedTo && Date.parse(m.expiresAt) > now;

/**
 * Whether `signed`, the credential an envelope carries, is one this hub holds for `sender` now: signed
 * with this hub's key, of this network and node, and naming an entry of that node in the same role that
 * is neither withdrawn, moved nor expired. A renewal's older credential still counts until its own expiry,
 * as it does for the links members made with it.
 */
export async function carriesHeldCredential(storage: Storage, network: HubNetwork, sender: HubMember, signed: unknown, now: number): Promise<boolean> {
  const key = await storage.getNodeKey();
  if (!key?.publicKey) return false;
  const read = await readSignedDocument<MembershipCredential>(signed, MEMBERSHIP_KIND, { publicKey: key.publicKey, pqPublicKey: null });
  if (!read.ok) return false;
  const c = read.document;
  return c.network === network.id && c.node_id === sender.nodeId && network.members.some(m =>
    m.nodeId === sender.nodeId && m.serial === c.serial && m.role === c.role && !m.revokedAt && !m.movedTo && Date.parse(m.expiresAt) > now);
}

/** The newest live entry of `nodeId` in the network, or undefined. */
export function liveMember(network: HubNetwork, nodeId: string, now: number): HubMember | undefined {
  return network.members.filter(m => m.nodeId === nodeId && live(m, now)).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))[0];
}

/** The network's current rules, as the hub signed them. */
export function rulesOf(network: HubNetwork): NetworkRules {
  return JSON.parse(network.rules.text) as NetworkRules;
}

/** Whether the rules give `flag` (messages, or routed work) between the roles of `a` and `b`. */
function messagesBetween(network: HubNetwork, a: HubMember, b: HubMember, flag: 'allowMessaging' | 'allowRouting' = 'allowMessaging'): boolean {
  return relationBetween(rulesOf(network), a.role, b.role)?.flags[flag] === true;
}

/** Whether the rules let `a` reach `b` at all: messages or routed work. A lookup answers for either. */
function reachBetween(network: HubNetwork, a: HubMember, b: HubMember): boolean {
  return messagesBetween(network, a, b, 'allowMessaging') || messagesBetween(network, a, b, 'allowRouting');
}

/** Member `asker` asks for member `nodeId`: its credential, signed now, when the rules give the two messages. */
export async function lookupMember(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, network: HubNetwork, asker: HubMember, nodeId: string,
): Promise<{ ok: true; node_id: string; credential: SignedDocument } | Refusal> {
  const now = Date.now();
  const target = liveMember(network, nodeId, now);
  // One answer for "not a member" and "the rules keep it from you": a lookup lists nobody.
  if (!target || target.nodeId === asker.nodeId || !reachBetween(network, asker, target)) {
    return refuse(404, 'MEMBER_NOT_FOUND', `No member ${nodeId} that you may message or send work to in the network "${network.id}".`);
  }
  const credential = await credentialOfMember(storage, config, network, target);
  if (!credential) return refuse(503, 'NODE_KEY_MISSING', 'This node has no signing key yet.');
  return { ok: true, node_id: target.nodeId, credential };
}

/** A member's membership credential, signed by this hub now; null when the hub has no key yet. */
export async function credentialOfMember(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, network: HubNetwork, member: HubMember,
): Promise<SignedDocument | null> {
  const doc: MembershipCredential = {
    kind: MEMBERSHIP_KIND, network: network.id, hub: config.nodeId, node_id: member.nodeId, node_url: member.nodeUrl,
    public_key: member.publicKey, role: member.role, tags: member.tags, serial: member.serial,
    rules_version: network.rulesVersion, issued_at: member.issuedAt, expires_at: member.expiresAt,
  };
  return signDocument(storage, doc);
}

const STATS_PREFIX = 'network.relaystats.';
const utcDay = () => new Date().toISOString().slice(0, 10);

/** What the hub passed on in a network today, and what came back refused. */
export interface RelayCounts { day: string; relayed: number; refused: number }

const parseCounts = (v: unknown): RelayCounts | null => {
  const c = v as RelayCounts | null;
  return c && typeof c.day === 'string' && typeof c.relayed === 'number' && typeof c.refused === 'number' ? c : null;
};

/** One more passed on, or refused, today. A count that cannot be written is logged; the message went either way. */
export async function countRelay(storage: Storage, networkId: string, refused: boolean): Promise<void> {
  const day = utcDay();
  try {
    await updateRecord<RelayCounts | null>(storage, NETWORK_GAII, `${STATS_PREFIX}${networkId}`, parseCounts, cur => {
      const base = cur && cur.day === day ? cur : { day, relayed: 0, refused: 0 };
      return refused ? { ...base, refused: base.refused + 1 } : { ...base, relayed: base.relayed + 1 };
    }, { tag: 'federation-network' });
  } catch (err) {
    logger.warn('relay-hub: the day\'s relay count could not be written', { network: networkId, error: (err as Error).message });
  }
}

/** Today's counts of a network, zero when nothing passed. */
export async function relayCounts(storage: Storage, networkId: string): Promise<RelayCounts> {
  const rec = await storage.getMemory(NETWORK_GAII, `${STATS_PREFIX}${networkId}`);
  const v = parseCounts(rec?.value ?? null);
  return v && v.day === utcDay() ? v : { day: utcDay(), relayed: 0, refused: 0 };
}

/**
 * Pass `envelope` from member `sender` to its target. Answers the target's status and answer as they
 * came, or the hub's own refusal; the hub keeps nothing of the envelope.
 */
export async function relayEnvelope(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> },
  network: HubNetwork, sender: HubMember, envelope: unknown,
): Promise<{ ok: true; status: number; json: unknown } | Refusal> {
  const e = envelope as { kind?: unknown; type?: unknown; id?: unknown; network?: unknown; hub?: unknown; from_node?: unknown; to_node?: unknown; sender_credential?: unknown } | null;
  if (!e || e.kind !== RELAY_KIND || typeof e.id !== 'string' || typeof e.to_node !== 'string') {
    return refuse(400, 'VALIDATION_ERROR', `The body is { envelope } with an ${RELAY_KIND} envelope.`);
  }
  if (e.from_node !== sender.nodeId) return refuse(403, 'SENDER_NOT_OF_PEER', 'The envelope names another sender than the member that signed the request.');
  if (e.network !== network.id || e.hub !== deps.config.nodeId) return refuse(400, 'WRONG_NETWORK', `The envelope is for another network than "${network.id}" of this hub.`);
  const now = Date.now();
  if (!await carriesHeldCredential(deps.storage, network, sender, e.sender_credential, now)) {
    return refuse(403, 'CREDENTIAL_NOT_HELD', 'The credential in the envelope is not one this hub holds for the sender now.');
  }
  const target = liveMember(network, e.to_node, now);
  // A work step needs the roles' routed work, everything else their messages (relayFlagOf).
  if (!target || target.nodeId === sender.nodeId || !messagesBetween(network, sender, target, relayFlagOf(e.type))) {
    return refuse(404, 'MEMBER_NOT_FOUND', `No member ${e.to_node} that ${sender.nodeId} may ${e.type === 'work' ? 'send work to' : 'message'} in the network "${network.id}".`);
  }
  // The same count a direct peer's messages meet, per sending member.
  const counted = takeInboundMessage(`relay:${network.id}:${sender.nodeId}`);
  if (!counted.ok) return refuse(429, 'RATE_LIMITED', `${sender.nodeId} may relay ${counted.limit} messages a minute through this hub. Try again in ${counted.retryAfterSec} s.`);
  return postToMember(deps, network, target, envelope);
}

/**
 * Post `envelope` to member `target` of `network` with this hub's signed request, and count it. The
 * target's answer comes back as it came; one the member could not take is kept for it (relay-hold.ts). Also the last hop of a message from a
 * partner network (relay-agreement.ts).
 */
export async function postToMember(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> },
  network: HubNetwork, target: HubMember, envelope: unknown,
): Promise<{ ok: true; status: number; json: unknown } | Refusal> {
  const id = String((envelope as { id?: unknown } | null)?.id ?? '');
  const base = stripTrailingSlashes(target.nodeUrl);
  const check = await validateOutboundUrl(base);
  if (!check.valid) return refuse(502, 'MEMBER_UNREACHABLE', `The member's address is not one this hub may reach: ${check.reason ?? 'blocked'}.`);
  const headers = await signNodeRequest(deps.storage, deps.config, target.nodeId, { network: network.id, envelope: id });
  const answer = await peerFetchNamed(`${base}${RELAY_PATH}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ envelope }),
  }, { timeoutMs: deps.config.federationTimeoutMs });
  if (!answer.ok) {
    // A message, a receipt or a reaction the member could not take now is kept for its next sync
    // with this hub (relay-hold.ts, federation phase B.4); anything else, or past the member's room,
    // is answered as before.
    if (await holdEnvelope(deps.storage, network.id, target.nodeId, envelope)) {
      await countRelay(deps.storage, network.id, false);
      return { ok: true, status: 202, json: { ok: true, data: { held: true, network: network.id, until_days: HOLD_DAYS } } };
    }
    await countRelay(deps.storage, network.id, true);
    return refuse(502, 'MEMBER_UNREACHABLE', `${target.nodeId} did not answer: ${answer.message}. Send it again later.`);
  }
  await countRelay(deps.storage, network.id, answer.status >= 400);
  return { ok: true, status: answer.status, json: answer.json ?? null };
}
