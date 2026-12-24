/**
 * @file src/services/federation/publications/documents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signed documents of a publication network (federation phase E, decisions P11 and
 *   P12): the use-right credential a publisher's node gives a partner, the chain a partner makes when
 *   it narrows its credential for someone further down (a reseller, a service partner), and the
 *   audience test that decides which changes a credential sees.
 *
 *   THE CREDENTIAL. A document of kind USE_RIGHT_KIND, signed with Ed25519 and ML-DSA-65 like a
 *   network's membership credential (network/documents.ts signDocument): its serial, the publisher
 *   node and owner, the publications it covers, the holder's key (and node, when the holder has one),
 *   the audience tags (a contract tier, a region, languages, devices), what the holder may send back,
 *   whether it may narrow it, and its end. The holder needs no peer row: a request is signed with the
 *   key the credential names (publications/holder-gate.ts).
 *
 *   THE CHAIN. A narrowed credential is signed by the holder of the one above it with the key that
 *   one names, and names it as its parent. Every link is a subset of the link above it (publications,
 *   what may be sent back, every audience dimension, the end), only a link that may narrow has
 *   children, and a revoked serial anywhere ends everything below it (R41).
 *
 *   THE AUDIENCE. A change names the audience it is for as tag dimensions; a credential sees it when,
 *   for every dimension the change names, the credential holds at least one of its values. A change
 *   that names no audience is for every holder of the publication.
 * @structure USE_RIGHT_KIND · CHANGES_KIND · NOTICE_KIND · SEND_KINDS · Tags · UseRight ·
 *   ChainCheck · verifyChain() · shapeProblem() · narrowingProblem() · audienceMatches() · holderIdOf() ·
 *   tagsProblem() · SERIAL
 * @usage
 *   const chain = await verifyChain(body.credential, { publisher, keys, revoked, narrowing });
 *   if (chain.ok && audienceMatches(change.audience, chain.leaf.tags)) ...
 * @version-history
 *   v1.2.0 — 2026-12-23 — A serial has a form and a length, and the names a feedback item came through are cut to
 *     120 characters: a narrower writes both (security review portion 47).
 *   v1.1.0 — 2026-12-17 — A narrowed holder's id is its key's digest, never a node its narrower named; a
 *     narrowing adds no audience dimension; the chain answers its first link's time (change-prover run on phase E).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E.1).
 */
import { createHash } from 'node:crypto';
import { readSignedDocument, type HubKeys, type SignedDocument } from '../network/documents.js';

export const USE_RIGHT_KIND = 'aimeat.use-right/1';
export const CHANGES_KIND = 'aimeat.publication-changes/1';
export const NOTICE_KIND = 'aimeat.publication-notice/1';

/** What a holder may send back to the publisher with its credential: feedback (holder-ops.ts sendFeedbackOp). */
export const SEND_KINDS = ['feedback'] as const;
export type SendKind = (typeof SEND_KINDS)[number];

/** Audience dimensions and their values, such as { tier: ['gold'], lang: ['pt-PT'], devices: ['17'] }. */
export type Tags = Record<string, string[]>;

/** The longest chain a publisher reads: the publisher's own link and four narrowings below it. */
export const MAX_CHAIN = 5;

export interface UseRight {
  kind: typeof USE_RIGHT_KIND;
  serial: string;
  /** The serial of the link above this one; absent on the publisher's own link. */
  parent?: string;
  /** The publisher's node id and the account that owns the publications. */
  publisher: string;
  owner: string;
  publications: string[];
  holder: { key: string; pq_key?: string; node?: string; label?: string };
  tags: Tags;
  may_send: SendKind[];
  may_narrow: boolean;
  issued_at: string;
  expires_at: string;
}

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export interface ChainCheck {
  ok: true;
  /** The holder's own link, the one the request is signed for. */
  leaf: UseRight;
  /** The leaf holder's id (holderIdOf), the x-source-node its request names. */
  holder: string;
  /** When the publisher signed the first link: a credential older than its publication is for an earlier one. */
  rootIssuedAt: string;
  /** When the first link ends; nothing below it lasts longer. */
  rootExpiresAt: string;
  /** Every serial from the publisher's link down to the leaf. */
  serials: string[];
  /** Who passed the credential on, from the publisher's partner down, by their label or id. */
  via: string[];
}

/**
 * A short, stable id for a holder. The node id only on the publisher's own link, which the publisher
 * wrote; a narrowed link's node is what the holder above it wrote, so its id is its key's digest, and a
 * narrowing that names another partner's node cannot take that partner's id.
 */
export function holderIdOf(holder: UseRight['holder'], narrowed = false): string {
  return (!narrowed && holder.node) || `key:${createHash('sha256').update(holder.key).digest('hex').slice(0, 16)}`;
}

/** Null when `tags` is a valid audience: at most 8 dimensions of at most 20 short values each. */
export function tagsProblem(tags: unknown): string | null {
  if (tags === undefined) return null;
  if (!tags || typeof tags !== 'object' || Array.isArray(tags)) return 'Tags are { dimension: [values] }.';
  const dims = Object.entries(tags as Record<string, unknown>);
  if (dims.length > 8) return 'At most 8 tag dimensions.';
  for (const [d, vs] of dims) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(d)) return `The tag dimension "${d.slice(0, 40)}" is lower-case letters, digits, - and _.`;
    if (!Array.isArray(vs) || vs.length === 0 || vs.length > 20) return `The tag "${d}" has 1 to 20 values.`;
    if (vs.some(v => typeof v !== 'string' || !v || v.length > 64)) return `The values of "${d}" are short texts.`;
  }
  return null;
}

/** True when a holder with `tags` belongs to `audience`. */
export function audienceMatches(audience: Tags | undefined | null, tags: Tags): boolean {
  if (!audience) return true;
  return Object.entries(audience).every(([dim, values]) => (tags[dim] ?? []).some(v => values.includes(v)));
}

const subset = (a: readonly string[], b: readonly string[]): boolean => a.every(x => b.includes(x));

/** Why `child` is not a narrowing of `parent`, or null when it is. */
export function narrowingProblem(parent: UseRight, child: UseRight): string | null {
  if (!parent.may_narrow) return 'The credential above this one may not be narrowed.';
  if (child.parent !== parent.serial) return 'The credential does not name the one above it as its parent.';
  if (child.publisher !== parent.publisher || child.owner !== parent.owner) return 'The credential names another publisher than the one above it.';
  if (!subset(child.publications, parent.publications)) return 'The credential covers a publication the one above it does not.';
  if (!subset(child.may_send, parent.may_send)) return 'The credential lets its holder send back more than the one above it.';
  for (const [dim, values] of Object.entries(parent.tags)) {
    const mine = child.tags[dim];
    if (!mine || !subset(mine, values)) return `The credential's audience "${dim}" is wider than the one above it.`;
  }
  // A dimension the link above does not have would show the child changes made for it, which the link
  // above never sees: that is wider, not narrower.
  const added = Object.keys(child.tags).find(dim => !(dim in parent.tags));
  if (added) return `The credential adds the audience "${added}", which the one above it does not have.`;
  if (Date.parse(child.expires_at) > Date.parse(parent.expires_at)) return 'The credential lasts longer than the one above it.';
  return null;
}

/**
 * The form of a serial. This node makes 24 hexadecimal characters; whoever narrows a credential writes
 * the serial of the new one, and it is kept in the publisher's records.
 */
export const SERIAL = /^[A-Za-z0-9._:-]{1,64}$/;
const INHERITED = new Set(['constructor', 'prototype', '__proto__']);

/** The longest name of a holder kept beside what came through it. */
const LABEL_MAX = 120;

/** What the publisher's node answers for a credential that is revoked, or narrowed where that is off. */
export const REVOKED = refuse(403, 'CREDENTIAL_REVOKED', 'The credential, or one it was narrowed from, was revoked.');
export const NARROWING_IS_OFF = refuse(403, 'NARROWING_OFF', 'This publication does not let its credentials be passed on. Ask the publisher for one of your own.');

/** Light shape check of a parsed credential, so the rest can read its fields. */
export function shapeProblem(d: UseRight): string | null {
  if (typeof d.serial !== 'string' || !d.serial || typeof d.publisher !== 'string' || typeof d.owner !== 'string') return 'The credential has no serial or publisher.';
  if (!SERIAL.test(d.serial) || INHERITED.has(d.serial)) return 'The credential\'s serial is 1 to 64 letters, digits and . _ : -.';
  if (!Array.isArray(d.publications) || !d.publications.every(p => typeof p === 'string')) return 'The credential names no publications.';
  if (!d.holder || typeof d.holder.key !== 'string' || !d.holder.key) return 'The credential names no holder key.';
  if (!Array.isArray(d.may_send) || typeof d.may_narrow !== 'boolean') return 'The credential does not say what its holder may do.';
  if (typeof d.expires_at !== 'string' || !Number.isFinite(Date.parse(d.expires_at))) return 'The credential has no end.';
  return tagsProblem(d.tags ?? {});
}

/**
 * Verify a presented chain, publisher's link first. `keys` are this node's own keys: only this
 * node's credentials are read here. Nothing is written.
 */
export async function verifyChain(
  chain: unknown,
  ctx: { publisher: string; keys: HubKeys; revoked: ReadonlySet<string>; narrowing: boolean; now?: number },
): Promise<ChainCheck | Refusal> {
  if (!Array.isArray(chain) || chain.length === 0 || chain.length > MAX_CHAIN) {
    return refuse(400, 'VALIDATION_ERROR', `credential is the chain of signed use-right documents, the publisher's first, at most ${MAX_CHAIN}.`);
  }
  const now = ctx.now ?? Date.now();
  const links: UseRight[] = [];
  let keys = ctx.keys;
  for (const [i, signed] of (chain as SignedDocument[]).entries()) {
    const read = await readSignedDocument<UseRight>(signed, USE_RIGHT_KIND, keys);
    if (!read.ok) {
      return read.code === 'INVALID_SIGNATURE'
        ? refuse(401, 'INVALID_CREDENTIAL', i === 0 ? 'The credential is not signed by this publisher.' : 'A narrowed credential is not signed by the holder of the one above it.')
        : read;
    }
    const d = read.document;
    const problem = shapeProblem(d);
    if (problem) return refuse(400, 'INVALID_CREDENTIAL', problem);
    if (i === 0) {
      if (d.publisher !== ctx.publisher || d.parent) return refuse(401, 'INVALID_CREDENTIAL', 'The credential is not one this publisher gave.');
    } else {
      if (!ctx.narrowing) return NARROWING_IS_OFF;
      const why = narrowingProblem(links[i - 1], d);
      if (why) return refuse(403, 'NARROWING_WIDER', why);
    }
    if (ctx.revoked.has(d.serial)) return REVOKED;
    if (Date.parse(d.expires_at) <= now) return refuse(403, 'CREDENTIAL_EXPIRED', 'The credential has ended. Ask the one who gave it for a new one.');
    links.push(d);
    keys = { publicKey: d.holder.key, pqPublicKey: d.holder.pq_key ?? null };
  }
  const leaf = links[links.length - 1];
  return {
    ok: true, leaf, serials: links.map(l => l.serial), holder: holderIdOf(leaf.holder, links.length > 1), rootIssuedAt: links[0].issued_at,
    rootExpiresAt: links[0].expires_at,
    via: links.slice(0, -1).map((l, i) => String(l.holder.label ?? holderIdOf(l.holder, i > 0)).slice(0, LABEL_MAX)),
  };
}
