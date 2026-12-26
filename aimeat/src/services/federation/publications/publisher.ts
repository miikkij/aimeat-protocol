/**
 * @file src/services/federation/publications/publisher.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publisher does with its publications (federation phase E): make one, give a
 *   use-right credential, revoke one, post a change, and handle the feedback holders sent back (the
 *   same statuses as app feedback, P17), marking an item a known issue for an audience (P19). The
 *   caller is the publication's owner; the routes and the MCP tool decide who that is.
 *
 *   NOTICES. A holder that asked to be told (holder-ops.ts notifyOp) gets a small signed notice when a
 *   change for its audience is posted or a status of its own feedback changes (notices.ts).
 * @structure PublisherDeps · Out · createPublication() · listPublications() · issueCredential() ·
 *   revokeCredential() · postChange() · feedbackList() · feedbackUpdate() · safetyAcks() · nodeKeys()
 * @usage const out = await issueCredential(deps, owner, { publications: ['manual'], holder_key, tags, days: 365 });
 * @version-history
 *   2026-12-24 — A notice reaches a home computer through its connection (safeFetch `toPeer`).
 *   v1.3.0 — 2026-12-23 — A revocation stays until its credential's end, however many there are, and takes the notice
 *     addresses below it away; what a holder revokes is kept apart (chain-record.ts); a change too long to be
 *     signed is refused; sendNotices moved to notices.ts (security review portion 47). A request that crosses
 *     the erasure of the account leaves nothing (change-prover run on portion 47). The same for an account
 *     erased before the request read it, and for a publication the next holder of the name made; a serial
 *     revoked again with a later end keeps the later one (run 2).
 *   v1.2.0 — 2026-12-17 — An outsider's account (federation phase D.1) signs nothing in the node's name, EXTERNAL_ACCOUNT:
 *     no new publication, and for one it made before the mark no use right, no change and no status notice
 *     (change-prover run). Reading, settings and revoking stay its own.
 *   v1.1.0 — 2026-12-17 — feedbackList names the partner: `holder_label` is the label of the credential an item came with.
 *   v1.0.1 — 2026-12-17 — Two creates at once: the one that lost the write answers PUBLICATION_EXISTS (change-prover
 *     run on phase E).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { UNCHANGED } from '../../record-cas.js';
import { deriveNodeMlDsaKey } from '../../../auth/node-pq-key.js';
import { ed25519PublicKeyProblem } from '../../../auth/keypair.js';
import { FEEDBACK_STATUSES, type FeedbackStatus } from '../../../utils/app-feedback-words.js';
import { signDocument, type HubKeys } from '../network/documents.js';
import { isExternalAccount } from '../../account/external.js';
import {
  USE_RIGHT_KIND, SEND_KINDS, SERIAL, audienceMatches, holderIdOf, tagsProblem, type SendKind, type Tags, type UseRight,
} from './documents.js';
import { dropNotifyOf, sendNotices } from './internal/notices.js';
import {
  PUBLICATION_ID, CHANGE_KINDS, CHANGE_TEXT_MAX, CHANGE_SIGNED_MAX, readPublication, changePublication, appendChange, readFeedback,
  changeFeedback, readFollowers, readChanges, listOwnerPublications, erasedMeanwhile, keys, type ChangeKind, type PublicationRecord,
} from './store.js';

export interface PublisherDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> }
type Refusal = { ok: false; status: number; code: string; message: string };
export type Out = ({ ok: true } & Record<string, unknown>) | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const notFound = (id: string): Refusal => refuse(404, 'PUBLICATION_NOT_FOUND', `You have no publication "${id}" on this node. List yours with action list.`);

/** This node's own keys, the ones its credentials are signed with. */
export async function nodeKeys(storage: Storage): Promise<HubKeys | null> {
  const k = await storage.getNodeKey();
  return k ? { publicKey: k.publicKey, pqPublicKey: deriveNodeMlDsaKey(k.privateKey).publicKey } : null;
}

/** Why an outsider's account is refused: it works only in the organisms it was invited to (account/external.ts). */
export const OUTSIDER = 'An outsider\'s account works in the organisms it was invited to and publishes or follows nothing in this node\'s name.';

/** The answer to a request of an account that was erased while the request ran. */
export const ACCOUNT_GONE: Refusal = refuse(404, 'NOT_FOUND', 'This account was deleted while the request ran, so nothing was kept.');

/**
 * Make a publication; its id is taken once in the account. `signedIn` says that a session of the account
 * asks (the route and the MCP tool): then an account that is not there was erased since the session was
 * read, and nothing is made. The account is read before anything else is waited for.
 */
export async function createPublication(
  deps: PublisherDeps, owner: string, input: { id: string; title: string; narrowing?: boolean; feedback_route?: 'direct' | 'chain' },
  by: { signedIn?: boolean } = {},
): Promise<Out> {
  const was = await deps.storage.getOwner(owner);
  if (!was && by.signedIn) return ACCOUNT_GONE;
  if (!PUBLICATION_ID.test(input.id)) return refuse(400, 'VALIDATION_ERROR', 'A publication id is 2 to 48 lower-case letters, digits and -.');
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  let created = false;
  const rec = await changePublication(deps.storage, owner, input.id, cur => {
    // Asked again on every retry of the write: a retry that finds the record was not the one that made it.
    created = false;
    if (cur) return UNCHANGED;
    created = true;
    const now = new Date().toISOString();
    return {
      spec: 'aimeat.publication/1', id: input.id, owner, title: input.title.slice(0, 200),
      feedback_route: input.feedback_route ?? 'direct', narrowing: input.narrowing ?? false,
      revoked: [], issued: [], created_at: now, updated_at: now,
    };
  });
  if (!created) return refuse(409, 'PUBLICATION_EXISTS', `You already have a publication "${input.id}". Pick another id.`);
  const mine = (v: unknown): boolean => (v as PublicationRecord | null)?.created_at === rec!.created_at;
  if (was && await erasedMeanwhile(deps.storage, owner, was, keys.publication(owner, input.id), mine)) return ACCOUNT_GONE;
  return { ok: true, publication: view(rec!, 0) };
}

function view(p: PublicationRecord, head: number) {
  const now = Date.now();
  return {
    id: p.id, title: p.title, narrowing: p.narrowing, feedback_route: p.feedback_route, head,
    credentials_live: p.issued.filter(i => !p.revoked.includes(i.serial) && Date.parse(i.expires_at) > now).length,
    revoked: p.revoked.length, created_at: p.created_at,
  };
}

export async function listPublications(deps: PublisherDeps, owner: string): Promise<Out> {
  const pubs = await listOwnerPublications(deps.storage, owner);
  const out = [];
  for (const p of pubs) {
    const [changes, feedback] = await Promise.all([readChanges(deps.storage, owner, p.id), readFeedback(deps.storage, owner, p.id)]);
    out.push({ ...view(p, changes.head), feedback_open: feedback.items.filter(i => i.status === 'new' || i.status === 'read' || i.status === 'working').length });
  }
  return { ok: true, publications: out };
}

/** Change the settings a publication was made with. */
export async function updatePublication(
  deps: PublisherDeps, owner: string, id: string, input: { title?: string; narrowing?: boolean; feedback_route?: 'direct' | 'chain' },
): Promise<Out> {
  const rec = await changePublication(deps.storage, owner, id, cur => cur ? {
    ...cur, ...(input.title ? { title: input.title.slice(0, 200) } : {}),
    ...(input.narrowing !== undefined ? { narrowing: input.narrowing } : {}),
    ...(input.feedback_route ? { feedback_route: input.feedback_route } : {}),
  } : UNCHANGED);
  if (!rec) return notFound(id);
  return { ok: true, publication: view(rec, (await readChanges(deps.storage, owner, id)).head) };
}

export async function issueCredential(
  deps: PublisherDeps, owner: string,
  input: {
    publications: string[]; holder_key: string; holder_pq_key?: string; holder_node?: string; label?: string;
    tags?: Tags; may_send?: SendKind[]; may_narrow?: boolean; days?: number;
  },
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const keyProblem = ed25519PublicKeyProblem(input.holder_key);
  if (keyProblem) return refuse(400, 'VALIDATION_ERROR', `holder_key: ${keyProblem}`);
  const tp = tagsProblem(input.tags);
  if (tp) return refuse(400, 'VALIDATION_ERROR', tp);
  const pubs = [...new Set(input.publications)];
  if (pubs.length === 0 || pubs.length > 50) return refuse(400, 'VALIDATION_ERROR', 'Name 1 to 50 publications.');
  const madeAt = new Map<string, string>();
  for (const id of pubs) {
    const p = await readPublication(deps.storage, owner, id);
    if (!p) return notFound(id);
    madeAt.set(id, p.created_at);
    if (input.may_narrow && !p.narrowing) {
      return refuse(409, 'NARROWING_OFF', `The publication "${id}" does not let its credentials be passed on. Turn narrowing on first (action update).`);
    }
  }
  const mayNarrow = input.may_narrow ?? false;
  const days = Math.max(1, Math.min(DAYS_MAX, input.days ?? 365));
  const now = new Date();
  const doc: UseRight = {
    kind: USE_RIGHT_KIND, serial: randomBytes(12).toString('hex'), publisher: deps.config.nodeId, owner, publications: pubs,
    holder: { key: input.holder_key, ...(input.holder_pq_key ? { pq_key: input.holder_pq_key } : {}), ...(input.holder_node ? { node: input.holder_node } : {}), ...(input.label ? { label: input.label.slice(0, 120) } : {}) },
    tags: input.tags ?? {}, may_send: (input.may_send ?? ['feedback']).filter((k): k is SendKind => (SEND_KINDS as readonly string[]).includes(k)),
    may_narrow: mayNarrow, issued_at: now.toISOString(), expires_at: new Date(now.getTime() + days * 86_400_000).toISOString(),
  };
  const signed = await signDocument(deps.storage, doc);
  if (!signed) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet, so it cannot sign a credential.');
  for (const id of pubs) {
    let there = false;
    await changePublication(deps.storage, owner, id, cur => {
      // Erased meanwhile, or another one of the same id by the name's next holder.
      there = cur?.created_at === madeAt.get(id);
      return cur && there ? {
        ...cur, issued: [...cur.issued, { serial: doc.serial, holder: holderIdOf(doc.holder), ...(doc.holder.label ? { label: doc.holder.label } : {}), tags: doc.tags, expires_at: doc.expires_at, at: doc.issued_at }],
      } : UNCHANGED;
    });
    if (!there) return notFound(id);
  }
  return { ok: true, serial: doc.serial, expires_at: doc.expires_at, credential: [signed], publisher_url_hint: 'Give the holder this credential and this node\'s address.' };
}

/**
 * Revoke `serial` in every publication of `owner`: a credential may cover several, and what was narrowed
 * from it ends with it. The holders below it get no more notices.
 */
export async function revokeCredential(deps: PublisherDeps, owner: string, id: string, serial: string): Promise<Out> {
  if (!SERIAL.test(serial)) return refuse(400, 'VALIDATION_ERROR', 'A credential\'s serial is 1 to 64 letters, digits and . _ : -.');
  if (!await readPublication(deps.storage, owner, id)) return notFound(id);
  const pubs = await listOwnerPublications(deps.storage, owner);
  const issued = pubs.flatMap(p => p.issued).find(i => i.serial === serial);
  // One narrowed from a credential of this publisher ends no later than a credential made today would.
  const until = issued?.expires_at ?? endOfNew();
  for (const p of pubs) {
    await changePublication(deps.storage, owner, p.id, cur => (cur?.created_at === p.created_at ? withRevoked(cur, serial, until) : UNCHANGED));
  }
  // The publisher names a serial, and its revocation ends every credential that has it in its chain.
  await dropNotifyOf(deps.storage, owner, pubs.map(p => p.id), serials => serials.includes(serial));
  return { ok: true, revoked: serial, publication: id };
}

const DAYS_MAX = 730;
const endOfNew = (): string => new Date(Date.now() + DAYS_MAX * 86_400_000).toISOString();

/** `cur` with `serial` revoked, and without the revocations whose credential has ended. */
function withRevoked(cur: PublicationRecord, serial: string, until: string): PublicationRecord | typeof UNCHANGED {
  const now = Date.now();
  const ends = new Map((cur.revoked_until ?? []).map(r => [r.serial, r.until]));
  // Revoked again: whoever narrows writes the serial, so a credential made since may have it and end later.
  if (cur.revoked.includes(serial) && !(Date.parse(until) > Date.parse(ends.get(serial) ?? ''))) return UNCHANGED;
  // A revocation kept before its end was gets the longest a credential of that time can last.
  const kept = cur.revoked.filter(s => s !== serial).map(s => ({ serial: s, until: ends.get(s) ?? endOfNew() })).filter(r => Date.parse(r.until) > now);
  const all = [...kept, { serial, until }];
  return { ...cur, revoked: all.map(r => r.serial), revoked_until: all };
}

export async function postChange(
  deps: PublisherDeps, owner: string, id: string,
  input: { kind?: ChangeKind; title: string; text?: string; version?: string; ref?: { section?: string; lang?: string }; audience?: Tags },
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const pub = await readPublication(deps.storage, owner, id);
  if (!pub) return notFound(id);
  const kind = input.kind ?? 'update';
  if (!(CHANGE_KINDS as readonly string[]).includes(kind)) return refuse(400, 'VALIDATION_ERROR', `kind is one of ${CHANGE_KINDS.join(', ')}.`);
  const tp = tagsProblem(input.audience);
  if (tp) return refuse(400, 'VALIDATION_ERROR', tp);
  if ((input.text ?? '').length > CHANGE_TEXT_MAX) return refuse(400, 'VALIDATION_ERROR', `A change's text is at most ${CHANGE_TEXT_MAX} characters; link a longer one.`);
  // A follower reads a signed document of at most 64 kB, and one change is never divided (holder-ops.ts changesOp).
  if (JSON.stringify(input).length > CHANGE_SIGNED_MAX - 5000) return refuse(400, 'VALIDATION_ERROR', 'The change is too long to be signed as one document. Shorten its text or its audience.');
  const entry = await appendChange(deps.storage, pub, {
    kind, title: input.title.slice(0, 200), ...(input.text ? { text: input.text } : {}), ...(input.version ? { version: input.version.slice(0, 64) } : {}),
    ...(input.ref ? { ref: input.ref } : {}), ...(input.audience && Object.keys(input.audience).length ? { audience: input.audience } : {}),
  });
  if (!entry) return notFound(id);
  void sendNotices(deps, owner, id, { change: entry.seq, change_kind: entry.kind }, n => audienceMatches(entry.audience, n.tags ?? {}));
  return { ok: true, change: entry };
}

export async function feedbackList(deps: PublisherDeps, owner: string, id: string, status?: string): Promise<Out> {
  const pub = await readPublication(deps.storage, owner, id);
  if (!pub) return notFound(id);
  const rec = await readFeedback(deps.storage, owner, id);
  // The name the owner gave the credential when issuing it, so a page names the partner rather than a key digest.
  const labels = new Map(pub.issued.filter(i => i.label).map(i => [i.serial, i.label as string]));
  const items = (status ? rec.items.filter(i => i.status === status) : rec.items)
    .map(i => (labels.has(i.serial) ? { ...i, holder_label: labels.get(i.serial) } : i));
  return { ok: true, publication: id, items };
}

export async function feedbackUpdate(
  deps: PublisherDeps, owner: string, id: string, itemId: string,
  input: { status?: string; reply?: string; fixed_version?: string; duplicate_of?: string; known?: { title: string; audience?: Tags } | null; acknowledge?: boolean },
): Promise<Out> {
  if (await isExternalAccount(deps.storage, owner)) return refuse(403, 'EXTERNAL_ACCOUNT', OUTSIDER);
  const pub = await readPublication(deps.storage, owner, id);
  if (!pub) return notFound(id);
  if (input.status &&!(FEEDBACK_STATUSES as readonly string[]).includes(input.status)) {
    return refuse(400, 'VALIDATION_ERROR', `status is one of ${FEEDBACK_STATUSES.join(', ')}.`);
  }
  if (input.known) { const tp = tagsProblem(input.known.audience); if (tp) return refuse(400, 'VALIDATION_ERROR', tp); }
  let missing = null as Refusal | null;
  let changed = null as { holder: string; status: FeedbackStatus } | null;
  const rec = await changeFeedback(deps.storage, pub, r => {
    // Asked again when another write came between, so what the try before found does not stand.
    missing = null; changed = null;
    const it = r.items.find(i => i.id === itemId);
    if (!it) { missing = refuse(404, 'FEEDBACK_NOT_FOUND', `This publication has no feedback "${itemId}".`); return false; }
    if (input.duplicate_of && !r.items.some(i => i.id === input.duplicate_of && i.id !== itemId)) {
      missing = refuse(400, 'VALIDATION_ERROR', `duplicate_of names no other feedback of this publication.`); return false;
    }
    const now = new Date().toISOString();
    if (input.status && input.status !== it.status) {
      it.status = input.status as FeedbackStatus; it.statusAt = now; it.statusBy = owner;
      changed = { holder: it.holder, status: it.status };
    }
    if (input.reply !== undefined) it.reply = input.reply.slice(0, 2000);
    if (input.fixed_version) it.fixedVersion = input.fixed_version.slice(0, 64);
    if (input.duplicate_of) { it.duplicateOf = input.duplicate_of; if (it.status !== 'duplicate') { it.status = 'duplicate'; it.statusAt = now; changed = { holder: it.holder, status: 'duplicate' }; } }
    if (input.known === null) delete it.known;
    else if (input.known) it.known = { title: input.known.title.slice(0, 200), ...(input.known.audience ? { audience: input.known.audience } : {}), at: now };
    if (input.acknowledge && it.kind === 'safety' && !it.acknowledgedAt) it.acknowledgedAt = now;
    return undefined;
  });
  if (!rec) return notFound(id);
  if (missing) return missing;
  const item = rec.items.find(i => i.id === itemId);
  if (changed) {
    const c = changed;
    void sendNotices(deps, owner, id, { feedback: itemId, status: c.status }, n => n.holder === c.holder);
  }
  return { ok: true, item };
}

/** Who has acknowledged safety notice `seq`, and which live credentials of its audience have not. */
export async function safetyAcks(deps: PublisherDeps, owner: string, id: string, seq: number): Promise<Out> {
  const p = await readPublication(deps.storage, owner, id);
  if (!p) return notFound(id);
  const entry = (await readChanges(deps.storage, owner, id)).entries.find(e => e.seq === seq);
  if (!entry || entry.kind !== 'safety') return refuse(404, 'CHANGE_NOT_FOUND', `Change ${seq} is not a safety notice of this publication.`);
  const acked = (await readFollowers(deps.storage, owner, id)).acks[String(seq)] ?? {};
  const now = Date.now();
  const due = p.issued.filter(i => !p.revoked.includes(i.serial) && Date.parse(i.expires_at) > now && audienceMatches(entry.audience, i.tags ?? {}));
  return {
    ok: true, change: seq,
    acknowledged: Object.entries(acked).map(([holder, at]) => ({ holder, at })),
    waiting: due.filter(i => !acked[i.holder]).map(i => ({ holder: i.holder, label: i.label, serial: i.serial })),
  };
}
