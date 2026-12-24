/**
 * @file src/services/federation/primary-doc.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two rules for a signed document this node takes from its primary, the node book
 *   (federation/book.ts) and the network policy (routes/federation-peer/policy-book.ts): who may have
 *   signed it, and which version replaces the one held here.
 *
 *   WHO. A peer this node holds now, in a status its operator did not park (LIVENESS_RECOVERABLE: a
 *   primary that is only down keeps its word). The key comes from the peer row alone. It also came
 *   from the key cache, which has no end time check, so a primary the operator removed or parked kept
 *   writing this node's directory (security review portion 46, F-5e601c1af5). When the address that was
 *   read belongs to a peer, the document is that peer's own, or it is the primary's document that the
 *   peer mirrors.
 *
 *   WHICH VERSION. Versions are compared within one issuer: a new primary starts its own count. A
 *   version that jumps past MAX_STEP, plus one a minute for the time between the two documents, is
 *   refused, because every later document would look older than it and none could replace it
 *   (F-1b589842f7). The operator's own pull with `replace: true` takes the document of a right issuer
 *   whatever its version, which is the way back after a wrong one, and the way to accept a jump that
 *   was meant.
 * @structure DocHead · primaryIssuer() · versionGate() · nextVersion() · saneFirstVersion()
 * @usage const who = primaryIssuer(config, peers, doc.issued_by, source); if (!who.ok) return refuse(who);
 *   const gate = versionGate(held, doc, { replace }); // 'take' | 'not_newer' | 'jump' | 'invalid'
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */
import type { PeerInfo } from '../federation.js';
import { LIVENESS_RECOVERABLE } from '../peer/registry.js';

/** What the rules read of a book or a policy. */
export interface DocHead { issued_by: string; issued_at: string; version: number }

/** How far a version may go at once. The book adds one per changed round, an operator's policy one per save. */
const MAX_STEP = 1000;
const MINUTE = 60_000;
/** A document may be dated this far ahead of this node's clock. */
const CLOCK_SLACK = 10 * MINUTE;
/** The first node books were made on this day, so no honest count of rounds is above one a minute since. */
const BOOKS_SINCE = Date.UTC(2026, 5, 1);

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null);

export type IssuerAnswer = { ok: true; peer: PeerInfo } | { ok: false; status: 403; code: 'UNKNOWN_ISSUER'; message: string };

/** The peer whose key the document is verified with, or why this node takes no document from the issuer. */
export function primaryIssuer(config: { genesisUrl?: string | null }, peers: ReadonlyMap<string, PeerInfo>, issuedBy: unknown, source: string): IssuerAnswer {
  const no = (message: string): IssuerAnswer => ({ ok: false, status: 403, code: 'UNKNOWN_ISSUER', message });
  const issuer = typeof issuedBy === 'string' ? peers.get(issuedBy) : undefined;
  if (!issuer?.publicKey) return no('The node that signed this document is not a known peer of this node.');
  if (!LIVENESS_RECOVERABLE.has(issuer.status)) return no(`The peering with ${issuer.nodeId}, which signed this document, is stopped or not yet accepted here.`);
  const from = originOf(source);
  const at = from && originOf(issuer.url) !== from ? [...peers.values()].find(p => originOf(p.url) === from) : undefined;
  if (at && at.nodeId !== issuer.nodeId && (!config.genesisUrl || originOf(config.genesisUrl) !== originOf(issuer.url))) {
    return no(`The address belongs to ${at.nodeId}, and the document there is signed by ${issuer.nodeId}, which is not this node's primary.`);
  }
  return { ok: true, peer: issuer };
}

/** Could a primary's own count of book rounds have reached `version` by now? */
export function saneFirstVersion(version: number, now = Date.now()): boolean {
  return Number.isSafeInteger(version) && version >= 0 && version <= MAX_STEP + (now - BOOKS_SINCE) / MINUTE;
}

/**
 * What to do with a document of a right issuer: take it, leave the held one (`not_newer`), or refuse
 * it (`jump`: the version goes too far at once; `invalid`: it is no version at all).
 */
export function versionGate(held: DocHead | null, next: DocHead, opts: { replace?: boolean; now?: number } = {}): 'take' | 'not_newer' | 'jump' | 'invalid' {
  if (!Number.isSafeInteger(next.version) || next.version < 0) return 'invalid';
  if (opts.replace || !held || held.issued_by !== next.issued_by) return 'take';
  if (next.version <= held.version) return 'not_newer';
  const now = opts.now ?? Date.now();
  // Both dates are the issuer's own words, so neither may stretch the time: no later than now, no
  // earlier than the first book.
  const between = Math.min(Date.parse(next.issued_at) || 0, now + CLOCK_SLACK) - Math.max(Date.parse(held.issued_at) || 0, BOOKS_SINCE);
  return next.version - held.version <= MAX_STEP + Math.max(0, between) / MINUTE ? 'take' : 'jump';
}

/**
 * The version after the held one, for the node that signs. A node that becomes the primary goes on
 * from the count it mirrored, because a node with an older version compares the numbers alone. A
 * count that was driven too high starts again.
 */
export function nextVersion(held: number | undefined, sane: (v: number) => boolean = v => v < 1e12): number {
  return typeof held === 'number' && Number.isSafeInteger(held) && held >= 0 && sane(held) ? held + 1 : 1;
}
