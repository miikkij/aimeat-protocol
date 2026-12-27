/**
 * @file src/services/message/broadcast.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Send-to-many (broadcast / mass posting). Resolves an audience — an explicit recipient list
 *   and/or a Share Group's members (the group's natural job as a distribution list) — and fans out one
 *   ordinary direct message per recipient via sendDirectMessage, tagged with a shared `broadcastId` so the
 *   copies can be aggregated for a results view. A broadcast is genuinely N separate 1:1s (not a shared
 *   thread), so reusing the per-recipient DM model + its federation/delivery is correct. `mode` =
 *   'announcement' marks the copies non-respondable (the recipient cannot reply); 'broadcast' is a normal
 *   message each recipient can reply to (a 1:1 thread). Polls (an `interactive` question spec) ride the
 *   same fan-out — see Phase 2.
 * @structure resolveAudience(ctx, senderGhii, sel) → string[] · sendBroadcast(ctx, input) → BroadcastResult ·
 *   broadcastSummary(storage, senderGhii, id)
 * @usage import { resolveAudience, sendBroadcast } from './broadcast.js';
 * @version-history
 *   2026-12-27 — The limits toward new people are asked for the sending account (consumer accounts phase 6).
 *   v1.10.0 — 2026-12-27 — A broadcast counts every person who has not accepted the sender against the
 *     account's number of the day (account-limits.ts), all of them before the first copy; one that does
 *     not fit reaches nobody. An operator in person is not limited (consumer accounts phase 5).
 *   v1.9.2 — 2026-12-23 — broadcastSummary: an agent reads the broadcasts it sent itself, not those of a
 *     removed agent of its name (services/agent-record/dm-since.ts; security review portion 31, D6).
 *   v1.9.1 — 2026-12-22 — broadcastSummary reads the recipients' threads 20 at a time, not all at once
 *     (security review portion 32).
 *   v1.9.0 — 2026-11-19 — broadcastSummary(): the results of one broadcast, moved out of GET
 *     /v1/messages/broadcast/:id unchanged, for aimeat_dm_broadcast_summary (feature audit 2026-11-19, 4.4 item 5).
 *   v1.8.0 — 2026-11-15 — broadcastFromPrincipal asks the team approval gate first (services/team-record/action-gate.ts, T7).
 *   v1.7.0 — 2026-10-08 — broadcastProvenanceStamp() hashes with messageProvenanceContent(), the one
 *     rule every message send uses (body plus the questions as stored), and takes the session's
 *     scopes (aiprov D5, D14).
 *   v1.6.0 — 2026-10-06 — A broadcast names the peer it is for (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.5.0 — 2026-10-05 — Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.4.0 — 2026-09-24 — SECURITY (audit A5-3): broadcastFromPrincipal() counts the broadcast as ONE
 *     send against the account's limit (services/message-send-limit.ts), first, before any other
 *     decision, and answers 429 RATE_LIMITED past it. Every copy carries that turn, so the fan-out is
 *     not counted again per recipient.
 *   v1.3.0 — 2026-09-14 — broadcastFromPrincipal() takes stampProvenance() and calls it below its
 *     own refusals. Both doors stamped the record first, and stamping WRITES one, so a broadcast
 *     refused for an operator-only audience or an empty recipient list left a row describing the
 *     caller's content behind for a message nobody received. Invariant 14.
 *   v1.2.0 — 2026-09-06 — broadcastFromPrincipal(): the whole send-to-many, minus the HTTP, so
 *     aimeat_dm_broadcast is not a second copy of the route's five decisions. A broadcast carries a
 *     `subject` (titling the thread each recipient sees) and one aiProvenanceId across every copy.
 *   v1.1.0 — 2026-08-15 — A Share Group audience is resolved only for a sender who is that group's
 *     owner or one of its members, the same test its read door makes. Holding the id was enough
 *     before, and a removed member keeps the id: they could broadcast into the group and read every
 *     current member's identity off the broadcast's own receipt, on a group whose GET answers them
 *     403. E2E test-quality audit finding A29.
 *   v1.0.0 — 2026-06-23 — Initial: explicit-list + Share-Group audiences, announcement/broadcast modes.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { DirectMessageAttachment, DirectMessageRecord, InteractivePayload, SharingGroupRecord, Storage } from '../../storage/interface.js';
import { provenanceForWrite, type DeclaredProvenance } from '../ai-provenance/provenance.js';
import { messageProvenanceContent } from './provenance.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { isAddressableRecipient } from '../../utils/messaging.js';
import type { DeliveryCtx } from '../message-delivery/delivery.js';
import { sendDirectMessage } from './send.js';
import { takeSendTurn, type SendLimitMark } from '../message-record/send-limit.js';
import { messageLimitsOn, newPeopleAmong, takeNewPeople } from './account-limits.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof } from '../signed-node-request.js';
import { logger } from '../../utils/logger.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { teamAgentGate } from '../team-record/action-gate.js';
import { agentSince, reachedSince } from '../agent-record/dm-since.js';

export interface AudienceSelector {
  /** Explicit recipient identities (owner@node, agent#owner@node, eco:app#owner@node). */
  to?: string[];
  /** A Share Group id whose members become recipients (a reusable distribution list). */
  groupId?: string;
  /** 'node-users' = every human owner on this node; 'federation-users' = that PLUS every owner on each
   *  active peer (delivered by fanning the broadcast out to peers — see broadcastToFederation). Both
   *  OPERATOR-ONLY (gate at the route). resolveAudience returns only the LOCAL owners for either. */
  audience?: 'node-users' | 'federation-users';
}

export interface BroadcastInput {
  senderGhii: string;
  recipients: string[];
  mode: 'broadcast' | 'announcement';
  body?: string;
  /** Titles the thread each copy opens. Every copy still carries the shared broadcastId, so a titled
   *  announcement is as foldable in the recipients' lists as an untitled one. */
  subject?: string;
  attachments?: DirectMessageAttachment[];
  interactive?: InteractivePayload;
  /** Auto-accept first contact (operator announcements land in inbox, not requests). */
  skipContactGate?: boolean;
  /** TARGET-058: the provenance record describing the body. Every copy carries the SAME id, because
   *  the statement is about the bytes and one broadcast is one set of bytes. */
  aiProvenanceId?: string;
  /** The turn the whole broadcast was counted with (services/message-record/send-limit.ts). Every copy
   *  carries it, so the copies are not counted again one by one. */
  sendLimit: SendLimitMark;
  /** What every copy says of the limits toward people who have not accepted the sender (send.ts). */
  newPeople?: 'counted' | 'exempt';
}

export interface BroadcastResult {
  broadcastId: string;
  sent: number;
  failed: { recipient: string; code: string }[];
}

/**
 * May this sender address that group? Owner or member, the same test the group's own read door
 * makes. An agent broadcasts for its human, so `bot#alice@node` counts wherever `alice@node` does:
 * both the group's owner field and a member entry may hold either form.
 */
function isGroupAudienceAllowed(group: SharingGroupRecord, senderGhii: string): boolean {
  const senderOwner = ownerGhiiOf(senderGhii);
  const matches = (identifier: string): boolean =>
    identifier === senderGhii || identifier === senderOwner || ownerGhiiOf(identifier) === senderOwner;
  return matches(group.ownerGaii) || group.members.some(m => matches(m.identifier));
}

/** Resolve an audience selector to a de-duplicated recipient list (minus the sender). */
export async function resolveAudience(ctx: DeliveryCtx, senderGhii: string, sel: AudienceSelector): Promise<string[]> {
  const set = new Set<string>();
  for (const r of sel.to ?? []) {
    const t = r.trim();
    if (t) set.add(t);
  }
  if (sel.groupId) {
    const group = await ctx.storage.getSharingGroup(sel.groupId);
    // Same question GET /v1/groups/:id asks (routes/sharing-groups.ts:120): owner or member. A
    // group id is a v4 UUID, so it is not guessable — but every removed member still knows it, and
    // resolving the audience unchecked both delivered to the group and, through the broadcast's own
    // receipt, handed the sender the identity of every current member of a group they are refused a
    // 403 on. Silent skip rather than a throw: the route already answers INVALID_INPUT when the
    // audience resolves to nobody, and an outsider must not learn whether the id exists.
    if (group && isGroupAudienceAllowed(group, senderGhii)) {
      for (const m of group.members) set.add(m.identifier);
    } else if (group) {
      logger.warn('broadcast: group audience refused, sender is neither owner nor member', {
        groupId: sel.groupId, sender: senderGhii,
      });
    }
  }
  if (sel.audience === 'node-users' || sel.audience === 'federation-users') {
    const ghiis = await ctx.storage.listGHIIs();   // local owners; peers are reached via broadcastToFederation
    for (const g of ghiis) if (g.ghii) set.add(g.ghii);
  }
  set.delete(senderGhii); // never broadcast to yourself
  return [...set];
}

/** Fan out one direct message per recipient under a shared broadcastId. Never throws on a single bad
 *  recipient — collects per-recipient failures so a partial broadcast still reports what landed. */
export async function sendBroadcast(ctx: DeliveryCtx, input: BroadcastInput): Promise<BroadcastResult> {
  const broadcastId = randomUUID();
  const respondable = input.mode !== 'announcement';
  const failed: { recipient: string; code: string }[] = [];
  let sent = 0;
  for (const recipientGhii of input.recipients) {
    if (recipientGhii === input.senderGhii) continue;
    try {
      const result = await sendDirectMessage(ctx, {
        senderGhii: input.senderGhii,
        recipientGhii,
        body: input.body ?? '',
        subject: input.subject,
        attachments: input.attachments,
        interactive: input.interactive,
        broadcastId,
        respondable,
        skipContactGate: input.skipContactGate,
        aiProvenanceId: input.aiProvenanceId,
        sendLimit: input.sendLimit,
        newPeople: input.newPeople,
      });
      if (result.ok) sent++;
      else failed.push({ recipient: recipientGhii, code: result.code });
    } catch (err) {
      logger.warn('message-broadcast: suppressed failure, continuing', { error: String(err) });
      failed.push({ recipient: recipientGhii, code: 'SEND_FAILED' });
    }
  }
  return { broadcastId, sent, failed };
}

/**
 * One send-to-many, from the principal down to the delivered copies: the whole of what
 * POST /v1/messages/broadcast does, minus the HTTP.
 *
 * It exists because the MCP tool must not be a second implementation of it. The operator gate, the
 * audience resolution, the addressability filter, the empty-audience refusal and the federation
 * fan-out are five decisions, and having them in a route means the tool either skips them or copies
 * them. Both have happened on this surface before. The route is a thin caller now, and so is the tool.
 *
 * `isOperator` is passed in rather than read from a request: a service takes the caller, not the
 * Express object, and the two doors authenticate differently.
 */
/**
 * The AI-provenance stamp a broadcast carries, as a function to be called once the audience has
 * been judged — see `stampProvenance` below for why it is deferred.
 *
 * ONE IMPLEMENTATION, because the two doors had a copy each and they had already drifted in what
 * they hashed. What a broadcast records is the same on both: the body and the questions a person
 * reads, private, to a human audience, under this node's label policy. What DIFFERS is the caller's
 * own declaration — the MCP tool carries the agent's, the REST route stamps from the principal —
 * and which door it was, so those are the arguments.
 */
export function broadcastProvenanceStamp(
  deps: { storage: Storage; config: AimeatConfig },
  input: {
    principal: string;
    /** The session's own scopes, when the caller has them. */
    scopes?: readonly string[];
    body?: string;
    interactive?: { role: string; questions?: readonly unknown[] };
    pipeline: 'rest.messages_broadcast' | 'mcp.dm_broadcast';
    declaredId?: string;
    declared?: DeclaredProvenance;
  },
): () => Promise<string | undefined> {
  const { storage, config } = deps;
  return () => provenanceForWrite(storage, {
    principal: input.principal,
    scopes: input.scopes,
    // The questions are content a person reads, so they are hashed with the body: the one rule
    // every message send uses (services/message/provenance.ts).
    content: messageProvenanceContent(input.body, input.interactive),
    declaredId: input.declaredId,
    declared: input.declared,
    pipeline: input.pipeline,
    surface: { visibility: 'private', humanAudience: true },
    labelPolicy: config.aiLabelPublic,
    nodeId: config.nodeId,
    baseUrl: config.baseUrl,
    enabled: config.aiProvenance,
  });
}

export async function broadcastFromPrincipal(
  ctx: DeliveryCtx,
  input: {
    senderGhii: string;
    isOperator: boolean;
    to?: string[];
    groupId?: string;
    audience?: 'node-users' | 'federation-users';
    mode: 'broadcast' | 'announcement';
    body?: string;
    subject?: string;
    attachments?: DirectMessageAttachment[];
    interactive?: InteractivePayload;
    /**
     * Stamps the AI-provenance record and answers with its id. A FUNCTION rather than a value,
     * because stamping it WRITES one, and both doors were calling that before this function could
     * refuse the audience — so an agent told "a node-wide audience is operator-only", or handed
     * an empty recipient list, left a provenance row in the database for a message nobody ever
     * received. Called here, below both refusals and above the first delivery. Invariant 14, found
     * by the AI triage of 2026-09-13.
     *
     * It stays the caller's to supply, because the two doors declare it differently: the MCP tool
     * carries the agent's own declaration, the REST route stamps from the principal. Both end on
     * every copy.
     */
    stampProvenance?: () => Promise<string | undefined>;
  },
): Promise<
  | {
      ok: true; broadcastId: string; recipients: number; sent: number;
      failed: { recipient: string; code: string }[]; federationPeers: number;
      /** What stampProvenance answered, for the door that echoes the record back to its caller. */
      aiProvenanceId?: string;
    }
  | {
      ok: false; status: number; code: string; message: string;
      /** RATE_LIMITED only: whole seconds until the account may send again. */
      retryAfterSec?: number;
    }
> {
  // A broadcast by an agent that works for a team waits for a lead (services/team-record/action-gate.ts,
  // T7). The principal decides: an agent's GAII is held, a person's GHII is not.
  const teamHeld = await teamAgentGate(ctx, input.senderGhii, 'send',
    { to: input.to ?? [], group: input.groupId ?? '', audience: input.audience ?? '', subject: input.subject ?? '', body: input.body ?? '' }, 'send a broadcast');
  if (teamHeld) return { ok: false, status: teamHeld.status, code: teamHeld.code, message: teamHeld.message };
  // The account's send limit comes first: one broadcast is one send, however many it reaches, and
  // nothing below runs for a sender who has used this minute's allowance.
  const turn = takeSendTurn(input.senderGhii);
  if (!turn.ok) {
    return { ok: false, status: 429, code: turn.code, message: turn.message, retryAfterSec: turn.retryAfterSec };
  }

  // "All node users" and "all federation users" are operator-only: a node-wide announcement reaches
  // every human here and auto-accepts the contact for each of them.
  const isOperatorAudience = input.audience === 'node-users' || input.audience === 'federation-users';
  if (isOperatorAudience && !input.isOperator) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'A node/federation-wide audience is operator-only' };
  }

  const recipients = (await resolveAudience(ctx, input.senderGhii, { to: input.to, groupId: input.groupId, audience: input.audience }))
    .filter(isAddressableRecipient);
  // federation-users still proceeds with no LOCAL recipients — peers deliver to their own owners.
  if (recipients.length === 0 && input.audience !== 'federation-users') {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'No valid recipients in the audience' };
  }

  // The people of the day, all of them before the first copy, so a broadcast that does not fit reaches
  // nobody. An operator in person writes as an operator; an agent of theirs is counted.
  const inPerson = input.isOperator && ownerGhiiOf(input.senderGhii) === input.senderGhii;
  if (!isOperatorAudience && !inPerson && await messageLimitsOn(ctx, input.senderGhii)) {
    const full = await takeNewPeople(ctx, input.senderGhii, await newPeopleAmong(ctx, input.senderGhii, recipients));
    if (full) return { ok: false, status: 429, code: 'RATE_LIMITED', message: full.message, retryAfterSec: full.retryAfterSec };
  }

  // Nothing above this line has written a message or a statement about one, which is the point of the line being here.
  const aiProvenanceId = await input.stampProvenance?.();

  const result = await sendBroadcast(ctx, {
    senderGhii: input.senderGhii, recipients, mode: input.mode, body: input.body, subject: input.subject,
    attachments: input.attachments, interactive: input.interactive, skipContactGate: isOperatorAudience,
    aiProvenanceId, sendLimit: turn, newPeople: inPerson ? 'exempt' : 'counted',
  });

  let federationPeers = 0;
  if (input.audience === 'federation-users') {
    const fed = await broadcastToFederation(ctx, {
      senderGhii: input.senderGhii, mode: input.mode, body: input.body, subject: input.subject,
      interactive: input.interactive, broadcastId: result.broadcastId,
    });
    federationPeers = fed.peers;
  }

  return { ok: true, broadcastId: result.broadcastId, recipients: recipients.length, sent: result.sent, failed: result.failed, federationPeers, aiProvenanceId };
}

/** Delegated federation broadcast: send the announcement to each ACTIVE peer's /v1/federation/broadcast
 *  (signed with the node key). Each peer enumerates ITS OWN owners and delivers locally — so one frame
 *  per peer, not one message per federation user, and peer autonomy is preserved (a peer accepts only
 *  from active peers). Returns how many peers accepted it. */
export async function broadcastToFederation(
  ctx: DeliveryCtx,
  input: { senderGhii: string; mode: 'broadcast' | 'announcement'; body?: string; subject?: string; interactive?: InteractivePayload; broadcastId: string },
): Promise<{ peers: number }> {
  const { config, storage, peers } = ctx;
  const active = [...peers.values()].filter(p => p.status === 'active' && p.peerMode !== 'private');
  if (!active.length) return { peers: 0 };
  const nodeKey = await storage.getNodeKey();
  let count = 0;
  for (const peer of active) {
    try {
      const payload = {
        source_node: config.nodeId,
        broadcast: {
          broadcastId: input.broadcastId,
          senderGhii: input.senderGhii,
          body: input.body ?? '',
          // Additive on the wire: a peer on older code ignores it, and a peer on newer code reading an
          // older frame sees undefined, which is what an untitled announcement has always been.
          subject: input.subject ?? null,
          interactive: input.interactive ?? null,
          respondable: input.mode !== 'announcement',
          createdAt: new Date().toISOString(),
        },
        timestamp: new Date().toISOString(),
      };
      const signed = JSON.stringify(payload);
      const signature = nodeKey?.privateKey ? await sign(nodeKey.privateKey, signed) : undefined;
      // The node it is for, with a second signature a peer on an older version ignores (A7).
      const audience = nodeKey?.privateKey ? await audienceProof(nodeKey.privateKey, signed, peer.nodeId) : {};
      const resp = await peerFetch(`${peer.url}/v1/federation/broadcast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-source-node': config.nodeId },
        body: JSON.stringify({ ...payload, signature, ...audience }),
      }, { timeoutMs: config.federationTimeoutMs ?? 5000 });
      if (!resp.ok) throw new Error(resp.message);
      if (resp.status >= 200 && resp.status < 300) count++;
    } catch (err) {
      logger.warn('Federation broadcast to peer failed', { peer: peer.nodeId, error: (err as Error).message });
    }
  }
  return { peers: count };
}

/** Thread reads of one summary in flight together: each holds a database connection and up to 200 messages. */
const SUMMARY_READS_AT_ONCE = 20;

/**
 * The results of one broadcast `senderGhii` sent: each recipient with the copy's status and its poll
 * answer, and the counts delivered, read and answered. Null when that sender has no such broadcast.
 * GET /v1/messages/broadcast/:id and aimeat_dm_broadcast_summary both read it, each for the identity
 * that sent: the owner reads the owner's broadcasts, an agent its own.
 */
export async function broadcastSummary(storage: Storage, senderGhii: string, broadcastId: string) {
  const since = await agentSince(storage, senderGhii);
  const copies = (await storage.listDmsByBroadcast(broadcastId, senderGhii)).filter(m => m.direction === 'outbound' && reachedSince(m, since));
  if (copies.length === 0) return null;
  // For each outbound copy, find the recipient's reply (used by the poll results in Phase 2).
  // One thread read per recipient, a few at a time: a broadcast to everyone has one per account.
  const resultOf = async (m: DirectMessageRecord) => {
    const replies = await storage.listConversation(senderGhii, m.conversationId, { perPage: 200 });
    const answer = replies.messages.find(r => r.direction === 'inbound' && r.replyToId === m.id && r.interactive?.role === 'answers');
    return {
      recipient: m.recipientGhii,
      status: m.status,
      answered: !!answer,
      answers: answer?.interactive?.role === 'answers' ? answer.interactive.answers : undefined,
    };
  };
  const recipients: Array<Awaited<ReturnType<typeof resultOf>>> = [];
  for (let i = 0; i < copies.length; i += SUMMARY_READS_AT_ONCE) {
    recipients.push(...await Promise.all(copies.slice(i, i + SUMMARY_READS_AT_ONCE).map(resultOf)));
  }
  const first = copies[0];
  return {
    broadcast_id: broadcastId,
    mode: first.respondable === false ? 'announcement' : 'broadcast',
    interactive: first.interactive ?? null,
    total: recipients.length,
    delivered: recipients.filter(r => r.status === 'delivered' || r.status === 'read').length,
    read: recipients.filter(r => r.status === 'read').length,
    answered: recipients.filter(r => r.answered).length,
    recipients,
  };
}
