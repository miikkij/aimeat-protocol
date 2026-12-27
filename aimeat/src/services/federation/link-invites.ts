/**
 * @file federation/link-invites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One-time invitations that admit a node at a named tier.
 *
 *   Peering is an operator approving a stranger who knocked. That is the right shape for a stranger
 *   and the wrong one for a node you are provisioning yourself: the provider stands up a managed
 *   instance, hands it over, and the customer's operator would otherwise have to approve a request
 *   from the company they just bought it from, on a screen they have not been shown yet.
 *
 *   An invite closes that. The provider mints one, provisioning presents it once at introduce time,
 *   and the link exists before the customer ever logs in — at the tier the invite names and no other.
 *
 *   WHY THE TIER LIVES ON THE INVITE. Never in the request body. Taking a tier from what the caller
 *   sent is the F1 mistake written up in federation-peer/lifecycle.ts: an unauthenticated door that
 *   believes a claim about its own trust level is not a door. The invite is a secret this node minted
 *   and stored, so what it says is this node's own earlier decision, quoted back.
 *
 *   The token is HASHED at rest. It is a bearer secret: whoever holds it gets one link, so a stored
 *   copy is a spare key. Its own id is not derived from it, so listing invites reveals nothing that
 *   could be used to consume one.
 *
 *   A used, expired or unknown token is not an error. Introduce falls through to the ordinary pending
 *   path, so a leaked token is worth exactly one link at one tier, once, and a mistyped one is a
 *   peering request an operator can look at.
 * @structure
 *   - mintLinkInvite() — create one, return the token ONCE
 *   - listLinkInvites() — what exists, without the tokens
 *   - consumeLinkInvite() — claim a token, or refuse; single-use
 *   - consumeLinkInviteAtKey() — claim the invite at a stored key, once the operator approved a replacement
 *   - allowLinkInviteAtKey() — a network code the operator allowed for a held id, to be shown again
 *   - revokeLinkInvite() — delete one by id
 * @usage
 *   const invite = await mintLinkInvite(storage, { tier: 'contact', createdBy, ttlHours: 72 });
 *   // ... later, on introduce:
 *   const claimed = await consumeLinkInvite(storage, token, nodeId);
 * @version-history
 *   2026-12-23 — allowedKey, allowedOver: a network code the operator allowed for a held id works for that
 *     key only, and only over the peer the operator was asked about (security review portion 47).
 *   2026-12-23 — linkStands: an invite for a peer whose link is in use waits for the operator, also one that
 *     names the node (security review portion 47).
 *   2026-12-23 — heldUnderAnotherKey may be a function, asked only for a valid invite that names no node
 *     (security review portion 47).
 *   2026-12-23 — peekInviteNetwork says when the code was made and the node it names (security review portion 47).
 *   2026-12-16 — A network invite may carry the tags of the member's credential (federation phase C.2).
 *   2026-12-16 — An invite may name the person and kind of an own node (federation phase C.1).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — An invite may name the node it is for (`nodeId`). consumeLinkInvite leaves such an
 *     invite unused for any other node id ('other-node'), and leaves an invite that names no node
 *     unused when the node id is held by a peer under another key ('held', with its key): the operator
 *     approves that replacement, and consumeLinkInviteAtKey then uses the invite (secaudit2026oct26).
 *   2026-10-18 — consumeLinkInvite writes the consumed invite on the version it read (setMemoryIfVersion).
 *   v1.0.0 — 2026-08-23 — Initial, for the contact tier.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { PeerTier } from '../federation-record/tiers.js';
import { coerceTier } from '../federation-record/tiers.js';
import { logger } from '../../utils/logger.js';

/** The system identity these records live under. Not an owner: no person holds them. */
export const LINK_INVITE_GAII = '__link_invites__';
const KEY_PREFIX = 'link-invite.';

/** How long an unused invite stands by default. Long enough to provision a node, short enough that a
 *  forgotten one stops being a key. */
export const DEFAULT_INVITE_TTL_HOURS = 72;

export interface LinkInviteRecord {
  id: string;
  tier: PeerTier;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
  consumedByNodeId?: string;
  /** Free-text note from the operator: which customer this was minted for. */
  label?: string;
  /**
   * The node this invite is for, when the operator named one. Only that node id may use it, and only
   * such an invite may replace a peer held under that id with another key (secaudit2026oct26).
   */
  nodeId?: string;
  /**
   * The key the operator allowed to take the held id `nodeId` with this network code. The server that
   * holds it shows the code again and becomes a member (services/federation/replace-ask.ts).
   */
  allowedKey?: string;
  /** The key of the peer that Allow was about. It does not replace a peer held under another key since. */
  allowedOver?: string;
  /**
   * The network this code admits to, when this node runs it as hub, and the role the new member gets
   * (services/federation/network/admission.ts). `tier` is then the role's tier.
   */
  network?: string;
  role?: string;
  /**
   * A code a person made for their own node (federation phase C.1, federation-admin/own-nodes.ts):
   * the person, as their home GHII, and the node's kind. Nobody approved it; the hub checks the
   * person's rule again when the code is used.
   */
  owner?: string;
  ownKind?: string;
  /** The tags the member's credential carries (federation phase C.2). */
  tags?: string[];
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const keyFor = (token: string): string => `${KEY_PREFIX}${hashToken(token)}`;

export interface MintInviteInput {
  tier: PeerTier;
  createdBy: string;
  ttlHours?: number;
  label?: string;
  nodeId?: string;
  network?: string;
  role?: string;
  owner?: string;
  ownKind?: string;
  tags?: string[];
}

/**
 * Mint one invite. The token is returned HERE and nowhere else, ever: only its hash is stored, so a
 * lost token is re-minted rather than looked up.
 */
export async function mintLinkInvite(
  storage: Storage,
  input: MintInviteInput,
): Promise<{ token: string; invite: LinkInviteRecord }> {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const ttl = Math.max(1, input.ttlHours ?? DEFAULT_INVITE_TTL_HOURS);
  const invite: LinkInviteRecord = {
    id: randomUUID(),
    tier: input.tier,
    createdBy: input.createdBy,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttl * 3600_000).toISOString(),
    label: input.label,
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.network ? { network: input.network, role: input.role } : {}),
    ...(input.network && input.owner && input.ownKind ? { owner: input.owner, ownKind: input.ownKind } : {}),
    ...(input.network && input.tags?.length ? { tags: [...input.tags] } : {}),
  };

  await storage.setMemory({
    key: keyFor(token),
    ownerGaii: LINK_INVITE_GAII,
    value: invite as unknown as Record<string, unknown>,
    visibility: 'private',
    tags: ['federation', 'link-invite'],
    // The record outlives the invite on purpose: a consumed one is the audit trail of who was admitted
    // and at what tier, which is worth more than the row it costs.
    ttlHours: null,
    version: 1,
    createdAt: invite.createdAt,
    updatedAt: invite.createdAt,
  });

  return { token, invite };
}

/**
 * The network an unused, unexpired invite admits to, without using it, so introduce can refuse a
 * code whose network or role is gone before the code is spent (invariant 14). Null for anything
 * else, the same for every kind of miss.
 */
export async function peekInviteNetwork(storage: Storage, token: unknown): Promise<{ network: string; role: string; owner?: string; createdAt: string; nodeId?: string; allowedKey?: string; allowedOver?: string } | null> {
  if (typeof token !== 'string' || !token.trim()) return null;
  try {
    const invite = (await storage.getMemory(LINK_INVITE_GAII, keyFor(token.trim())))?.value as unknown as LinkInviteRecord | undefined;
    if (!invite?.network || invite.consumedAt || new Date(invite.expiresAt).getTime() <= Date.now()) return null;
    return {
      network: invite.network, role: invite.role ?? '', createdAt: invite.createdAt,
      ...(invite.owner ? { owner: invite.owner } : {}), ...(invite.nodeId ? { nodeId: invite.nodeId } : {}),
      ...(invite.allowedKey ? { allowedKey: invite.allowedKey, allowedOver: invite.allowedOver } : {}),
    };
  } catch (err) {
    logger.warn('peekInviteNetwork: no answer after a failed read', { error: String(err) });
    return null;
  }
}

/** Every invite this node has minted, newest first. Never includes a token. */
export async function listLinkInvites(storage: Storage): Promise<LinkInviteRecord[]> {
  const records = await storage.listMemory(LINK_INVITE_GAII, { prefix: KEY_PREFIX });
  return records
    .map(r => r.value as unknown as LinkInviteRecord)
    .filter(v => v && typeof v === 'object' && v.id)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export type ConsumeResult =
  | { ok: true; tier: PeerTier; invite: LinkInviteRecord }
  // 'other-node': the invite names another node. Not used.
  | { ok: false; reason: 'unknown' | 'expired' | 'consumed' | 'other-node' }
  // 'held': this node id is held by a peer under another key, and the invite names no node or the
  // peer's link is in use. Not used here: the operator decides the replacement
  // (services/federation/replace-ask.ts), which then uses it by `key`.
  | { ok: false; reason: 'held'; key: string; invite: LinkInviteRecord };

/**
 * Claim a token for `nodeId`, once.
 *
 * Every refusal is the same shape to the caller by design: introduce treats all three as "no invite"
 * and falls through to the ordinary pending path, so this never becomes a way to ask whether a given
 * token exists. Never throws — a storage failure is a refusal, because admitting a peer on a read
 * that did not complete is worse than making somebody re-run provisioning.
 */
export async function consumeLinkInvite(
  storage: Storage, token: unknown, nodeId: string,
  opts: {
    /**
     * `nodeId` is known here under another key than the one presented, by a peer or by a network this node
     * is in: only an invite naming `nodeId` may take it. A function is asked only for an invite that is
     * valid and names no node, so a made-up token costs no question.
     */
    heldUnderAnotherKey?: boolean | (() => Promise<boolean>);
    /** The held peer's link is in use: an invite that names `nodeId` waits for the operator too. */
    linkStands?: boolean;
    /** The key the caller proved it holds, for a code the operator allowed for one key (`allowedKey`). */
    publicKey?: string;
    /** The key of the peer held under `nodeId` now, when there is one. */
    heldKey?: string;
  } = {},
): Promise<ConsumeResult> {
  if (typeof token !== 'string' || !token.trim()) return { ok: false, reason: 'unknown' };
  return consumeAtKey(storage, keyFor(token.trim()), nodeId, opts);
}

/**
 * Use the invite stored at `key` for `nodeId`, after the operator approved the replacement of a peer
 * held under another key that it was presented for (services/federation/replace-ask.ts). Expired, revoked or
 * used meanwhile answers as consumeLinkInvite does.
 */
export async function consumeLinkInviteAtKey(storage: Storage, key: string, nodeId: string): Promise<ConsumeResult> {
  return consumeAtKey(storage, key, nodeId, {});
}

/**
 * The operator allowed the server that holds `publicKey` to take the id `nodeId`, held under `heldKey`, with
 * the network code stored at `key`. The code stays unused: the server shows it again, and that answer carries its membership.
 * False when the code was used, revoked or has run out.
 */
export async function allowLinkInviteAtKey(storage: Storage, key: string, to: { nodeId: string; publicKey: string; heldKey: string }): Promise<boolean> {
  const record = await storage.getMemory(LINK_INVITE_GAII, key);
  const invite = record?.value as unknown as LinkInviteRecord | undefined;
  if (!record || !invite?.id || invite.consumedAt || new Date(invite.expiresAt).getTime() <= Date.now()) return false;
  if (invite.nodeId && invite.nodeId !== to.nodeId) return false;
  const next = { ...record, value: { ...invite, nodeId: to.nodeId, allowedKey: to.publicKey, allowedOver: to.heldKey } as unknown as Record<string, unknown>, version: (record.version ?? 1) + 1, updatedAt: new Date().toISOString() };
  return !!await storage.setMemoryIfVersion(next, record.version);
}

async function consumeAtKey(
  storage: Storage, key: string, nodeId: string, opts: { heldUnderAnotherKey?: boolean | (() => Promise<boolean>); linkStands?: boolean; publicKey?: string; heldKey?: string },
): Promise<ConsumeResult> {
  try {
    const record = await storage.getMemory(LINK_INVITE_GAII, key);
    if (!record) return { ok: false, reason: 'unknown' };

    const invite = record.value as unknown as LinkInviteRecord;
    if (!invite?.id) return { ok: false, reason: 'unknown' };
    if (invite.consumedAt) return { ok: false, reason: 'consumed' };
    if (new Date(invite.expiresAt).getTime() <= Date.now()) return { ok: false, reason: 'expired' };
    // Bound to a node: the invite is this operator's decision for that node id and no other. An
    // invite that names none admits a new node id; for one held under another key the operator is
    // asked first (secaudit2026oct26, link-invite-not-bound-to-node-id-replaces-held-peer). Both
    // leave the invite unused here.
    if (invite.nodeId && invite.nodeId !== nodeId) return { ok: false, reason: 'other-node' };
    // The operator's yes to a network code was for one key and one held peer: any other is asked about again.
    const otherKey = !!invite.allowedKey && (invite.allowedKey !== opts.publicKey
      || (!!opts.heldKey && opts.heldKey !== opts.publicKey && opts.heldKey !== invite.allowedOver));
    const held = opts.heldUnderAnotherKey;
    if (opts.linkStands || ((!invite.nodeId || otherKey) && (typeof held === 'function' ? await held() : held))) return { ok: false, reason: 'held', key, invite };
    if (otherKey) return { ok: false, reason: 'other-node' };

    const consumed: LinkInviteRecord = {
      ...invite,
      tier: coerceTier(invite.tier),
      consumedAt: new Date().toISOString(),
      consumedByNodeId: nodeId,
    };
    const next = {
      ...record,
      key,
      value: consumed as unknown as Record<string, unknown>,
      version: (record.version ?? 1) + 1,
      updatedAt: consumed.consumedAt!,
    };
    // Written on the version that was read: of two introductions with one token, one write lands and
    // the other is answered as a consumed invite.
    const landed = !!await storage.setMemoryIfVersion(next, record.version);
    if (!landed) return { ok: false, reason: 'consumed' };

    return { ok: true, tier: consumed.tier, invite: consumed };
  } catch (err) {
    logger.warn('consumeLinkInvite: refusing after a failed read', { error: String(err) });
    return { ok: false, reason: 'unknown' };
  }
}

/** Delete an invite by its id. Returns false when there was nothing by that id. */
export async function revokeLinkInvite(storage: Storage, id: string): Promise<boolean> {
  const records = await storage.listMemory(LINK_INVITE_GAII, { prefix: KEY_PREFIX });
  const match = records.find(r => (r.value as unknown as LinkInviteRecord)?.id === id);
  if (!match) return false;
  await storage.deleteMemory(LINK_INVITE_GAII, match.key);
  return true;
}
