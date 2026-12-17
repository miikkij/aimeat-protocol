/**
 * @file src/services/federation/publications/holder-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a credential holder asks a publisher's node (federation phase E), and the gate in
 *   front of it. The holder is another node or an agent with its own key and no node; it has no account
 *   and no peer row here. Every request is a POST whose body carries the credential chain, signed with
 *   the key the chain's last link names (the x-source-node, x-timestamp, x-audience, x-nonce and
 *   x-signature headers of services/signed-node-request.ts, purpose PUBLICATION_PURPOSE).
 *
 *   WHAT A HOLDER MAY DO. Read the changes after a number, for its audience only, as a document this
 *   node signs (R30, R31); send feedback when its credential allows it, straight to the publisher or,
 *   when the publication says so, only from the publisher's own partner (P18); read the status of its
 *   own feedback; read the known issues of its audience, with no sender named (P19); acknowledge a
 *   safety notice (R34); ask to be told of a change; and revoke a credential it narrowed itself.
 * @structure PUBLICATION_PURPOSE · publicationRequestFields() · HolderCtx · holderGate() · changesOp() ·
 *   sendFeedbackOp() · statusOp() · knownOp() · ackOp() · notifyOp() · revokeNarrowedOp()
 * @usage
 *   const ctx = await holderGate(deps, { owner, id, headers: req.headers, method: req.method, path: req.originalUrl, body: req.body });
 *   if (ctx.ok) answer(await changesOp(deps, ctx, since));
 * @version-history
 *   v1.1.1 — 2026-12-17 — ackOp and notifyOp refuse a holder id or a serial that is an inherited name
 *     (`__proto__`, `constructor`, `prototype`) before they write it as a key (CodeQL #1894,
 *     js/prototype-polluting-assignment); ackOp also checks inside the write's callback, where the
 *     row is taken only as the record's own entry.
 *   v1.1.0 — 2026-12-17 — A credential older than its publication opens nothing; a holder revokes only a credential
 *     narrowed below its own (change-prover run on phase E).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import { randomBytes } from 'node:crypto';
import { checkNodeRequest } from '../../signed-node-request.js';
import { bodyDigest } from '../../packages/sale/package-sale-auth.js';
import { validateOutboundUrl } from '../../../utils/url-validator.js';
import { readSignedDocument, signDocument } from '../network/documents.js';
import { CHANGES_KIND, USE_RIGHT_KIND, audienceMatches, narrowingProblem, verifyChain, type UseRight } from './documents.js';
import {
  PUB_FEEDBACK_KINDS, readPublication, readChanges, readFeedback, changeFeedback, changeFollowers,
  type PublicationRecord, type PubFeedbackKind,
} from './store.js';
import { nodeKeys, revokeEverywhere, type Out, type PublisherDeps } from './publisher.js';

export const PUBLICATION_PURPOSE = 'publication';
const OPEN_PER_HOLDER = 10;
const PER_DAY_PER_HOLDER = 20;
const TEXT_MAX = 4000;

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The fields a publication request signs besides the common ones: the exact request. */
export function publicationRequestFields(method: string, path: string, body: unknown): Record<string, string> {
  return { purpose: PUBLICATION_PURPOSE, method: method.toUpperCase(), path, body_sha256: bodyDigest(body) };
}

export interface HolderCtx {
  ok: true; owner: string; id: string; pub: PublicationRecord; leaf: UseRight; serials: string[]; via: string[]; holder: string;
}

/** Check the chain and the request's signature; nothing is written. */
export async function holderGate(
  deps: PublisherDeps,
  r: { owner: string; id: string; headers: Record<string, string | string[] | undefined>; method: string; path: string; body: { credential?: unknown } },
): Promise<HolderCtx | Refusal> {
  const pub = await readPublication(deps.storage, r.owner, r.id);
  if (!pub) return refuse(404, 'PUBLICATION_NOT_FOUND', 'This node has no such publication.');
  const keys = await nodeKeys(deps.storage);
  if (!keys) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  const chain = await verifyChain(r.body?.credential, { publisher: deps.config.nodeId, keys, revoked: new Set(pub.revoked), narrowing: pub.narrowing });
  if (!chain.ok) return chain;
  if (chain.leaf.owner !== r.owner || !chain.leaf.publications.includes(r.id)) {
    return refuse(403, 'NOT_COVERED', 'The credential does not cover this publication.');
  }
  // A credential older than the publication was made for an earlier one of the same id, which an erasure
  // took away with its revocations: it opens nothing of the one there now.
  if (Date.parse(chain.rootIssuedAt) < Date.parse(pub.created_at)) {
    return refuse(403, 'CREDENTIAL_REVOKED', 'The credential was made for an earlier publication of this id.');
  }
  const holder = chain.holder;
  const who = await checkNodeRequest(r.headers, {
    thisNodeId: deps.config.nodeId, fields: publicationRequestFields(r.method, r.path, r.body),
    missingMessage: 'A request with a use-right credential is signed with the key the credential names: x-source-node, x-timestamp, x-audience, x-nonce and x-signature.',
    badSignatureMessage: 'The signature does not check out with the key the credential names.',
    keyOf: source => source === holder
      ? { publicKey: chain.leaf.holder.key }
      : refuse(401, 'UNAUTHORIZED', `x-source-node is the credential's holder, ${holder}.`),
  });
  if (!who.ok) return who;
  return { ok: true, owner: r.owner, id: r.id, pub, leaf: chain.leaf, serials: chain.serials, via: chain.via, holder };
}

/** The changes after `since` for the holder's audience, as a document this node signs. */
export async function changesOp(deps: PublisherDeps, ctx: HolderCtx, since: number): Promise<Out> {
  const stream = await readChanges(deps.storage, ctx.owner, ctx.id);
  const after = Math.max(0, Math.floor(since));
  const oldest = stream.entries[0]?.seq ?? stream.head + 1;
  const doc = {
    kind: CHANGES_KIND, publisher: deps.config.nodeId, owner: ctx.owner, publication: ctx.id, holder: ctx.holder,
    since: after, head: stream.head, truncated: after + 1 < oldest && after < stream.head,
    entries: stream.entries.filter(e => e.seq > after && audienceMatches(e.audience, ctx.leaf.tags)),
    at: new Date().toISOString(),
  };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  return { ok: true, changes: signed };
}

export async function sendFeedbackOp(
  deps: PublisherDeps, ctx: HolderCtx,
  input: { kind?: string; text?: string; same_as?: string; target?: { version?: string; section?: string; lang?: string; region?: string; device?: string } },
): Promise<Out> {
  if (!ctx.leaf.may_send.includes('feedback')) return refuse(403, 'SEND_NOT_ALLOWED', 'Your credential does not let you send feedback on this publication.');
  if (ctx.pub.feedback_route === 'chain' && ctx.serials.length > 1) {
    return refuse(403, 'FEEDBACK_VIA_ISSUER', `This publication takes feedback through the one who gave you your credential: ${ctx.via[ctx.via.length - 1]}.`);
  }
  const kind = (input.kind ?? 'bug') as PubFeedbackKind;
  if (!(PUB_FEEDBACK_KINDS as readonly string[]).includes(kind)) return refuse(400, 'VALIDATION_ERROR', `kind is one of ${PUB_FEEDBACK_KINDS.join(', ')}.`);
  const text = (input.text ?? '').trim();
  if (!input.same_as && !text) return refuse(400, 'VALIDATION_ERROR', 'Write the feedback in text, or name a known issue in same_as.');
  if (text.length > TEXT_MAX) return refuse(400, 'VALIDATION_ERROR', `Feedback is at most ${TEXT_MAX} characters.`);
  let made: { id: string; status: string } | null = null;
  let refusal = null as Refusal | null;
  await changeFeedback(deps.storage, ctx.owner, ctx.id, rec => {
    const mine = rec.items.filter(i => i.holder === ctx.holder);
    const dayAgo = Date.now() - 86_400_000;
    if (mine.filter(i => i.status === 'new' || i.status === 'read' || i.status === 'working').length >= OPEN_PER_HOLDER) {
      refusal = refuse(429, 'FEEDBACK_LIMIT', `You have ${OPEN_PER_HOLDER} open items on this publication. Wait for an answer first.`); return;
    }
    if (mine.filter(i => Date.parse(i.at) > dayAgo).length >= PER_DAY_PER_HOLDER) {
      refusal = refuse(429, 'FEEDBACK_LIMIT', `At most ${PER_DAY_PER_HOLDER} items a day on one publication. Try again tomorrow.`); return;
    }
    if (input.same_as) {
      const known = rec.items.find(i => i.id === input.same_as && i.known && audienceMatches(i.known.audience, ctx.leaf.tags));
      if (!known) { refusal = refuse(404, 'FEEDBACK_NOT_FOUND', 'same_as names no known issue of your audience.'); return; }
    }
    const now = new Date().toISOString();
    const id = randomBytes(6).toString('hex');
    const status = input.same_as ? 'duplicate' as const : 'new' as const;
    rec.items.unshift({
      id, kind, text: text || '(confirms the known issue)', by: ctx.holder, holder: ctx.holder, serial: ctx.leaf.serial, at: now, status, statusAt: now,
      ...(input.same_as ? { duplicateOf: input.same_as } : {}),
      ...(ctx.via.length ? { via: ctx.via } : {}),
      ...(input.target ? { target: trimTarget(input.target) } : {}),
    });
    made = { id, status };
  });
  if (refusal) return refusal;
  return { ok: true, feedback: made };
}

function trimTarget(t: Record<string, unknown>) {
  const out: Record<string, string> = {};
  for (const k of ['version', 'section', 'lang', 'region', 'device']) if (typeof t[k] === 'string' && t[k]) out[k] = (t[k] as string).slice(0, 120);
  return out;
}

/** The status of the holder's own feedback; nobody else's. */
export async function statusOp(deps: PublisherDeps, ctx: HolderCtx): Promise<Out> {
  const rec = await readFeedback(deps.storage, ctx.owner, ctx.id);
  return {
    ok: true, items: rec.items.filter(i => i.holder === ctx.holder).map(i => ({
      id: i.id, kind: i.kind, status: i.status, at: i.at, status_at: i.statusAt,
      ...(i.reply ? { reply: i.reply } : {}), ...(i.fixedVersion ? { fixed_version: i.fixedVersion } : {}),
      ...(i.duplicateOf ? { same_as: i.duplicateOf } : {}), known: !!i.known,
    })),
  };
}

/** The known issues of the holder's audience: the publisher's wording, how many confirmed it, no sender. */
export async function knownOp(deps: PublisherDeps, ctx: HolderCtx): Promise<Out> {
  const rec = await readFeedback(deps.storage, ctx.owner, ctx.id);
  return {
    ok: true, known: rec.items.filter(i => i.known && audienceMatches(i.known.audience, ctx.leaf.tags)).map(i => ({
      id: i.id, title: i.known!.title, kind: i.kind, status: i.status, since: i.known!.at,
      ...(i.fixedVersion ? { fixed_version: i.fixedVersion } : {}),
      confirmations: 1 + rec.items.filter(o => o.duplicateOf === i.id).length,
    })),
  };
}

export async function ackOp(deps: PublisherDeps, ctx: HolderCtx, seq: number): Promise<Out> {
  // The holder id is a key of the stored acknowledgement row: an inherited name would make the write
  // below land on Object.prototype (CodeQL js/prototype-polluting-assignment). Refused before anything.
  if (ctx.holder === '__proto__' || ctx.holder === 'constructor' || ctx.holder === 'prototype') {
    return refuse(400, 'INVALID_HOLDER', 'This holder id cannot be used.');
  }
  const entry = (await readChanges(deps.storage, ctx.owner, ctx.id)).entries.find(e => e.seq === seq);
  if (!entry || entry.kind !== 'safety' || !audienceMatches(entry.audience, ctx.leaf.tags)) {
    return refuse(404, 'CHANGE_NOT_FOUND', `Change ${seq} is not a safety notice of your audience.`);
  }
  const at = new Date().toISOString();
  const holder = ctx.holder;
  const f = await changeFollowers(deps.storage, ctx.owner, ctx.id, fl => {
    // Checked here, where the write is: the row is the record's own entry, never an inherited one, and
    // the holder id is not an inherited name (CodeQL js/prototype-polluting-assignment, #1894).
    const key = String(seq);
    const row: Record<string, string> = Object.hasOwn(fl.acks, key) ? fl.acks[key] : {};
    if (holder !== '__proto__' && holder !== 'constructor' && holder !== 'prototype' && !Object.hasOwn(row, holder)) {
      row[holder] = at;
    }
    fl.acks[key] = row;
  });
  return { ok: true, change: seq, acknowledged_at: f.acks[String(seq)][ctx.holder] };
}

/** Ask to be told of a change or of a status of the holder's own feedback, or stop it with url null. */
export async function notifyOp(deps: PublisherDeps, ctx: HolderCtx, url: string | null): Promise<Out> {
  // The credential's serial is a key of the stored notify map; refused as ackOp refuses an inherited holder id.
  const serial = ctx.leaf.serial;
  if (serial === '__proto__' || serial === 'constructor' || serial === 'prototype') {
    return refuse(400, 'INVALID_CREDENTIAL', 'This credential cannot be used.');
  }
  if (url) {
    const check = await validateOutboundUrl(url);
    if (!check.valid) return refuse(400, 'URL_NOT_ALLOWED', check.reason ?? 'This node does not send to that address.');
  }
  await changeFollowers(deps.storage, ctx.owner, ctx.id, fl => {
    if (url) fl.notify[ctx.leaf.serial] = { url, holder: ctx.holder, tags: ctx.leaf.tags, at: new Date().toISOString() };
    else delete fl.notify[ctx.leaf.serial];
  });
  return { ok: true, notify: url };
}

/** Revoke a credential the holder narrowed from its own: it shows the narrowed one, signed with its key. */
export async function revokeNarrowedOp(deps: PublisherDeps, ctx: HolderCtx, narrowed: unknown): Promise<Out> {
  const read = await readSignedDocument<UseRight>(narrowed, USE_RIGHT_KIND, { publicKey: ctx.leaf.holder.key, pqPublicKey: ctx.leaf.holder.pq_key ?? null });
  if (!read.ok) return refuse(400, 'INVALID_CREDENTIAL', 'narrowed is a credential you signed yourself.');
  if (read.document.parent !== ctx.leaf.serial) return refuse(403, 'NOT_YOURS', 'You did not narrow that credential from yours.');
  const serial = read.document.serial;
  // The holder writes the serial itself: it may name only a credential narrowed below its own, never its
  // own or one above it, and only one that is a narrowing of its own.
  if (ctx.serials.includes(serial) || narrowingProblem(ctx.leaf, read.document)) {
    return refuse(403, 'NOT_YOURS', 'You did not narrow that credential from yours.');
  }
  await revokeEverywhere(deps.storage, ctx.owner, serial);
  return { ok: true, revoked: serial };
}
