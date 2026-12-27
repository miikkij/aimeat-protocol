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
 *   v1.2.0 — 2026-12-23 — The credential is checked before the publication is read; the holders below one partner share
 *     limits on feedback, acknowledgements and notice addresses; a holder that signed with its ML-DSA-65 key is
 *     asked for that signature; a holder's revocation goes to the chain's record; a changes document stops at the
 *     length a follower reads (security review portion 47). What a holder does with a serial it wrote reaches
 *     only its own chain, and a request that crosses the publisher's erasure is answered
 *     PUBLICATION_NOT_FOUND and leaves nothing (change-prover run on portion 47). A credential made again with
 *     the same serial and a later end moves the end of its key and of its notice address (run 2).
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
import { bodyDigest } from '../../package-grants/package-sale-auth.js';
import { validateOutboundUrl } from '../../../utils/url-validator.js';
import { readSignedDocument, signDocument } from '../network/documents.js';
import { requestContext } from '../../../utils/request-context.js';
import { checkPqRequest } from '../../../auth/pq-request.js';
import {
  CHANGES_KIND, NARROWING_IS_OFF, REVOKED, USE_RIGHT_KIND, audienceMatches, narrowingProblem, shapeProblem, verifyChain, type UseRight,
} from './documents.js';
import {
  CHANGE_SIGNED_MAX, PUB_FEEDBACK_KINDS, readPublication, readChanges, readFeedback, readFollowers, changeFeedback, changeFollowers,
  type ChangeEntry, type NotifyEntry, type PublicationFeedbackItem, type PublicationRecord, type PubFeedbackKind,
} from './store.js';
import { LIVE_MAX, addHolderRevocation, chainRevoked, isBelow, pinPostQuantum, pqPinOf, readChainRecord } from './internal/chain-record.js';
import { dropNotifyOf } from './internal/notices.js';
import { nodeKeys, type Out, type PublisherDeps } from './publisher.js';

export const PUBLICATION_PURPOSE = 'publication';
const OPEN_PER_HOLDER = 10;
const PER_DAY_PER_HOLDER = 20;
const TEXT_MAX = 4000;

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
/** Also the answer to a request that crossed the erasure of the publisher's account (store.ts changeRecordOf). */
const noPublication: Refusal = refuse(404, 'PUBLICATION_NOT_FOUND', 'This node has no such publication.');

/** The fields a publication request signs besides the common ones: the exact request. */
export function publicationRequestFields(method: string, path: string, body: unknown): Record<string, string> {
  return { purpose: PUBLICATION_PURPOSE, method: method.toUpperCase(), path, body_sha256: bodyDigest(body) };
}

export interface HolderCtx {
  ok: true; owner: string; id: string; pub: PublicationRecord; leaf: UseRight; serials: string[]; via: string[]; holder: string;
}

/** The request as it arrived, for its ML-DSA-65 signature; absent outside a request (a unit test, a job). */
const signedRequest = () => requestContext.getStore()?.signedRequest?.();

/**
 * Check the chain and the request's signature. The one thing written is that a holder signed with its
 * ML-DSA-65 key for the first time (chain-record.ts pinPostQuantum).
 *
 * THE ORDER keeps what this node publishes from a caller who has no credential for it: the chain is
 * checked with nothing about the publication, then that it covers the one the request names, and only
 * then is the publication read. That there is none is said to a holder whose signature is right.
 */
export async function holderGate(
  deps: PublisherDeps,
  r: { owner: string; id: string; headers: Record<string, string | string[] | undefined>; method: string; path: string; body: { credential?: unknown } },
): Promise<HolderCtx | Refusal> {
  const keys = await nodeKeys(deps.storage);
  if (!keys) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  const chain = await verifyChain(r.body?.credential, { publisher: deps.config.nodeId, keys, revoked: new Set(), narrowing: true });
  if (!chain.ok) return chain;
  if (chain.leaf.owner !== r.owner || !chain.leaf.publications.includes(r.id)) {
    return refuse(403, 'NOT_COVERED', 'The credential does not cover this publication.');
  }
  const pub = await readPublication(deps.storage, r.owner, r.id);
  const record = await readChainRecord(deps.storage, r.owner, chain.serials[0]!);
  if (pub) {
    const narrowed = chain.serials.slice(1);
    if (narrowed.length && !pub.narrowing) return NARROWING_IS_OFF;
    // Whoever narrows a credential writes the new one's serial; it never takes one this publisher gave out.
    if (narrowed.some((s, i) => chain.serials.indexOf(s) !== i + 1 || pub.issued.some(e => e.serial === s))) {
      return refuse(400, 'INVALID_CREDENTIAL', 'A narrowed credential has the serial of another one.');
    }
    if (chain.serials.some(s => pub.revoked.includes(s)) || chainRevoked(record, chain.serials)) return REVOKED;
    // A credential older than the publication was made for an earlier one of the same id, which an erasure
    // took away with its revocations: it opens nothing of the one there now.
    if (Date.parse(chain.rootIssuedAt) < Date.parse(pub.created_at)) {
      return refuse(403, 'CREDENTIAL_REVOKED', 'The credential was made for an earlier publication of this id.');
    }
  }
  const holder = chain.holder;
  // The holder's ML-DSA-65 key is in the credential, and a holder on an older version sends no signature
  // with it: it is asked for from the first request that carries a valid one.
  const pqKey = chain.leaf.holder.pq_key ?? null;
  const pin = pqKey ? pqPinOf(record, chain.serials) : null;
  const pinnedAt = pin?.at ?? null;
  const request = pqKey && !pinnedAt ? signedRequest() : undefined;
  const first = request && pqKey ? checkPqRequest(request, pqKey) : null;
  const shown = !!first?.present && first.ok;
  const who = await checkNodeRequest(r.headers, {
    thisNodeId: deps.config.nodeId, fields: publicationRequestFields(r.method, r.path, r.body),
    missingMessage: 'A request with a use-right credential is signed with the key the credential names: x-source-node, x-timestamp, x-audience, x-nonce and x-signature.',
    badSignatureMessage: 'The signature does not check out with the key the credential names.',
    keyOf: source => source === holder
      ? { publicKey: chain.leaf.holder.key, ...(pqKey && (pinnedAt || shown) ? { pqPublicKey: pqKey, pqPinnedAt: pinnedAt } : {}) }
      : refuse(401, 'UNAUTHORIZED', `x-source-node is the credential's holder, ${holder}.`),
  });
  if (!who.ok) return who;
  if (!pub) return noPublication;
  // A credential made again with the same serial and a later end is held to the key until that end.
  if (shown || (pin && Date.parse(chain.leaf.expires_at) > Date.parse(pin.until))) await pinPostQuantum(deps.storage, pub, chain.serials, chain.leaf.expires_at);
  return { ok: true, owner: r.owner, id: r.id, pub, leaf: chain.leaf, serials: chain.serials, via: chain.via, holder };
}

/**
 * The changes after `since` for the holder's audience, as a document this node signs. The document stops
 * at CHANGE_SIGNED_MAX characters of changes, the most a follower reads as one: `head` is then the last
 * number it covers and `more` says there are others, so the holder asks again from `head`. A holder on an
 * older version keeps `head` as well and gets the rest at its next pull.
 */
export async function changesOp(deps: PublisherDeps, ctx: HolderCtx, since: number): Promise<Out> {
  const stream = await readChanges(deps.storage, ctx.owner, ctx.id);
  const after = Math.max(0, Math.floor(since));
  const oldest = stream.entries[0]?.seq ?? stream.head + 1;
  const entries: ChangeEntry[] = [];
  let head = stream.head;
  let size = 0;
  // A change stored before the limit on its whole length may be too long for any document: it is left
  // out, and the holder is told the stream was cut.
  let leftOut = false;
  for (const e of stream.entries) {
    if (e.seq <= after || !audienceMatches(e.audience, ctx.leaf.tags)) continue;
    const length = JSON.stringify(e).length;
    if (length > CHANGE_SIGNED_MAX) { leftOut = true; continue; }
    if (size + length > CHANGE_SIGNED_MAX) { head = e.seq - 1; break; }
    entries.push(e);
    size += length;
  }
  const doc = {
    kind: CHANGES_KIND, publisher: deps.config.nodeId, owner: ctx.owner, publication: ctx.id, holder: ctx.holder,
    since: after, head, truncated: leftOut || (after + 1 < oldest && after < stream.head),
    ...(head < stream.head ? { more: true } : {}), entries, at: new Date().toISOString(),
  };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet.');
  await completeNotifyEntry(deps, ctx);
  return { ok: true, changes: signed };
}

/**
 * Write the credential's serials and end to a notice address kept before 2026-12-23, which has neither, and
 * the later end of a credential made again with the same serials.
 */
async function completeNotifyEntry(deps: PublisherDeps, ctx: HolderCtx): Promise<void> {
  const serial = ctx.leaf.serial;
  const incomplete = (n: NotifyEntry | undefined) => !!n && n.holder === ctx.holder && (!n.serials
    || (n.serials.join('/') === ctx.serials.join('/') && Date.parse(ctx.leaf.expires_at) > Date.parse(n.expires_at ?? '')));
  if (!incomplete((await readFollowers(deps.storage, ctx.owner, ctx.id)).notify[serial])) return;
  await changeFollowers(deps.storage, ctx.owner, ctx.id, f => {
    const n = f.notify[serial];
    if (!incomplete(n)) return false;
    n.serials = ctx.serials;
    n.expires_at = ctx.leaf.expires_at;
    return undefined;
  }, ctx.pub.created_at);
}

/** The most the holders below one of the publisher's own credentials may have together (F-251d3ea7b0). */
const CHAIN_OPEN = 50;
const CHAIN_PER_DAY = 100;
const CHAIN_ACKS = 200;
const CHAIN_ADDRESSES = 200;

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
  const stored = await changeFeedback(deps.storage, ctx.pub, rec => {
    // Asked again when another write came between, so a refusal of the try before does not stand.
    refusal = null;
    const no = (r: Refusal): false => { refusal = r; return false; };
    const mine = rec.items.filter(i => i.holder === ctx.holder);
    const dayAgo = Date.now() - 86_400_000;
    const isOpen = (i: PublicationFeedbackItem) => i.status === 'new' || i.status === 'read' || i.status === 'working';
    if (mine.filter(isOpen).length >= OPEN_PER_HOLDER) {
      return no(refuse(429, 'FEEDBACK_LIMIT', `You have ${OPEN_PER_HOLDER} open items on this publication. Wait for an answer first.`));
    }
    if (mine.filter(i => Date.parse(i.at) > dayAgo).length >= PER_DAY_PER_HOLDER) {
      return no(refuse(429, 'FEEDBACK_LIMIT', `At most ${PER_DAY_PER_HOLDER} items a day on one publication. Try again tomorrow.`));
    }
    // Whoever may narrow a credential can make any number of holders below it, so they are counted
    // together too. The publisher's own partner is not among them, and safety observations have a count
    // of their own, so other feedback cannot use up their room.
    if (ctx.serials.length > 1) {
      const below = rec.items.filter(i => i.root === ctx.serials[0] && (i.kind === 'safety') === (kind === 'safety'));
      if (below.filter(isOpen).length >= CHAIN_OPEN) {
        return no(refuse(429, 'FEEDBACK_LIMIT', `The holders below ${ctx.via[0]}'s credential have ${CHAIN_OPEN} open items on this publication together. Wait for an answer, or send it through ${ctx.via[ctx.via.length - 1]}.`));
      }
      if (below.filter(i => Date.parse(i.at) > dayAgo).length >= CHAIN_PER_DAY) {
        return no(refuse(429, 'FEEDBACK_LIMIT', `The holders below ${ctx.via[0]}'s credential may send ${CHAIN_PER_DAY} items a day on one publication together. Try again tomorrow.`));
      }
    }
    if (input.same_as) {
      const known = rec.items.find(i => i.id === input.same_as && i.known && audienceMatches(i.known.audience, ctx.leaf.tags));
      if (!known) return no(refuse(404, 'FEEDBACK_NOT_FOUND', 'same_as names no known issue of your audience.'));
    }
    const now = new Date().toISOString();
    const id = randomBytes(6).toString('hex');
    const status = input.same_as ? 'duplicate' as const : 'new' as const;
    rec.items.unshift({
      id, kind, text: text || '(confirms the known issue)', by: ctx.holder, holder: ctx.holder, serial: ctx.leaf.serial, at: now, status, statusAt: now,
      ...(input.same_as ? { duplicateOf: input.same_as } : {}),
      ...(ctx.via.length ? { root: ctx.serials[0], via: ctx.via } : {}),
      ...(input.target ? { target: trimTarget(input.target) } : {}),
    });
    made = { id, status };
    return undefined;
  });
  if (!stored) return noPublication;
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
  const root = ctx.serials.length > 1 ? ctx.serials[0]! : null;
  let listed = true;
  const f = await changeFollowers(deps.storage, ctx.owner, ctx.id, fl => {
    listed = true;
    // Checked here, where the write is: the row is the record's own entry, never an inherited one, and
    // the holder id is not an inherited name (CodeQL js/prototype-polluting-assignment, #1894).
    const key = String(seq);
    const row: Record<string, string> = Object.hasOwn(fl.acks, key) ? fl.acks[key] : {};
    if (holder === '__proto__' || holder === 'constructor' || holder === 'prototype' || Object.hasOwn(row, holder)) return false;
    // The publisher's own partners are always listed; the holders below one of them up to a number.
    if (root) {
      const counts = new Map(Object.entries((fl.ack_counts ?? {})[key] ?? {}));
      const n = counts.get(root) ?? 0;
      if (n >= CHAIN_ACKS) { listed = false; return false; }
      fl.ack_counts = { ...fl.ack_counts, [key]: Object.fromEntries(counts.set(root, n + 1)) };
    }
    row[holder] = at;
    fl.acks[key] = row;
    return undefined;
  }, ctx.pub.created_at);
  if (!f) return noPublication;
  if (!listed) {
    return {
      ok: true, change: seq, acknowledged_at: at, listed: false,
      note: `The publisher's list holds the first ${CHAIN_ACKS} holders below one of its partners. Tell ${ctx.via[ctx.via.length - 1]}, who gave you your credential, that you have read this notice.`,
    };
  }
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
  let refusal = null as Refusal | null;
  const stored = await changeFollowers(deps.storage, ctx.owner, ctx.id, fl => {
    refusal = null;
    const cur = fl.notify[serial];
    // A narrowed credential's serial is written by whoever narrowed it: one that the address of another
    // credential is kept under changes nothing there. An address kept before 2026-12-23 has its holder only.
    if (cur && (cur.holder !== ctx.holder || (cur.serials && cur.serials.join('/') !== ctx.serials.join('/')))) {
      refusal = refuse(400, 'INVALID_CREDENTIAL', 'A narrowed credential has the serial of another one.'); return false;
    }
    if (!url) { if (!cur) return false; delete fl.notify[serial]; return undefined; }
    const now = Date.now();
    for (const [s, n] of Object.entries(fl.notify)) if (n.expires_at && Date.parse(n.expires_at) <= now) delete fl.notify[s];
    if (ctx.serials.length > 1 && !fl.notify[serial]) {
      const below = Object.values(fl.notify).filter(n => (n.serials?.length ?? 0) > 1 && n.serials![0] === ctx.serials[0]).length;
      if (below >= CHAIN_ADDRESSES) {
        refusal = refuse(429, 'NOTIFY_LIMIT', `The holders below ${ctx.via[0]}'s credential have ${CHAIN_ADDRESSES} notice addresses on this publication together, which is the most. The changes are there to be pulled without one.`);
        return false;
      }
    }
    fl.notify[serial] = { url, holder: ctx.holder, tags: ctx.leaf.tags, at: new Date().toISOString(), serials: ctx.serials, expires_at: ctx.leaf.expires_at };
    return undefined;
  }, ctx.pub.created_at);
  if (!stored) return noPublication;
  return refusal ?? { ok: true, notify: url };
}

/** Revoke a credential the holder narrowed from its own: it shows the narrowed one, signed with its key. */
export async function revokeNarrowedOp(deps: PublisherDeps, ctx: HolderCtx, narrowed: unknown): Promise<Out> {
  const read = await readSignedDocument<UseRight>(narrowed, USE_RIGHT_KIND, { publicKey: ctx.leaf.holder.key, pqPublicKey: ctx.leaf.holder.pq_key ?? null });
  if (!read.ok) return refuse(400, 'INVALID_CREDENTIAL', 'narrowed is a credential you signed yourself.');
  const problem = shapeProblem(read.document);
  if (problem) return refuse(400, 'INVALID_CREDENTIAL', problem);
  if (read.document.parent !== ctx.leaf.serial) return refuse(403, 'NOT_YOURS', 'You did not narrow that credential from yours.');
  const serial = read.document.serial;
  // The holder writes the serial itself: it may name only a credential narrowed below its own, never its
  // own or one above it, and only one that is a narrowing of its own.
  if (ctx.serials.includes(serial) || narrowingProblem(ctx.leaf, read.document)) {
    return refuse(403, 'NOT_YOURS', 'You did not narrow that credential from yours.');
  }
  // In the chain's own record, which holds for every publication the credential covers. It names the chain
  // and not the serial alone, which the holder chose: it may be the one of somebody else's credential.
  const written = await addHolderRevocation(deps.storage, ctx.pub, ctx.serials, serial, read.document.expires_at);
  if (written === 'gone') return noPublication;
  if (written === 'full') {
    return refuse(429, 'REVOKE_LIMIT', `${LIVE_MAX} credentials narrowed from this one are revoked and have not ended, which is the most. Ask the publisher to revoke yours, which ends every one below it, and to give you a new one.`);
  }
  // An address kept before 2026-12-23 does not say what is above its serial, so it stays: its holder may be
  // somebody else's. The notices hold no content, and its next pull is refused if it was revoked here.
  await dropNotifyOf(deps.storage, ctx.owner, new Set(read.document.publications), (serials, complete) => complete && isBelow(serials, [...ctx.serials, serial]));
  return { ok: true, revoked: serial };
}
