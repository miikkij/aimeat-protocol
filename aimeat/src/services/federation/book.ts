/**
 * @file src/services/federation/book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "federation directory" — a phone-book of the federation: per node, its operator
 *   GHIIs, the resources it offers (counts + a few highlights), its AIMEAT version, and curated
 *   behaviour settings. The PRIMARY (genesis/anchor — a node with no genesisUrl) assembles the book
 *   from its peers' node-cards + its own, signs it, and serves it; leaf nodes pull + verify + cache
 *   + serve it, so EVERY node shows the full federation (not just its direct peers).
 *
 *   Reuses the signed-doc pattern from network-policy.ts: read straight from storage (no module
 *   cache → safe for multiple node instances in one test process); sign/verify with the node key.
 * @structure
 *   - NODE_CARD_MAX_BYTES · BOOK_MAX_BYTES — the read ceilings for a peer's card and a primary's book
 *   - NodeCard / FederationBook types
 *   - buildNodeCard(config, storage) — this node's card (or { listed:false } when opted out)
 *   - bookSignString() · legacyBookSignString() · verifyBookSignature() · getActiveBook() · storeActiveBook()
 *   - assembleBook(config, storage, peers) — primary: fetch peer cards + own → sign → store
 *   - readPeerOperators(peer, timeoutMs) — the operator GHIIs a peer's own node card names
 * @usage import { buildNodeCard, assembleBook, getActiveBook } from './book.js';
 * @version-history
 *   2026-12-16 — assembleBook skips a peer's card that names another node id than the peer, as
 *     readPeerOperators already did: a peer address that came to serve a rebuilt node had put that
 *     node, never linked, into the signed book.
 *   v1.0.0 — 2026-06-19 — Initial federation book (node-card + primary assembly + signed doc).
 *   v1.0.1 — 2026-10-05 — The operator accounts are found with isOperatorAccount (secaudit 2026-10, C2).
 *   v1.1.0 — 2026-10-16 — The book is signed over canonical JSON (sorted keys). It was signed over
 *     JSON.stringify of the stored object, whose key order a PostgreSQL jsonb column does not keep,
 *     so a book served from a PostgreSQL node failed verification on every leaf (401
 *     INVALID_SIGNATURE). Verification takes the canonical form first and then the legacy string,
 *     so a book from a peer on an earlier version still verifies (QA audit P1-02, found when
 *     e2e-federation-book first ran on PostgreSQL).
 *   v1.1.0 — 2026-10-16 — getActiveBook and storeActiveBook let a failed read propagate instead of
 *     answering "no book": pullBook no longer replaces a newer stored book and assembleBook no longer
 *     restarts book_version at 1 after a failed read (QA audit F2-06).
 *   v1.1.1 — 2026-11-01 — assembleBook reads each peer's node card under NODE_CARD_MAX_BYTES and
 *     skips a card over it with a warning; pullBook reads the book under BOOK_MAX_BYTES and answers
 *     FETCH_FAILED over it. Both used resp.json() with no ceiling (secaudit2026oct31w2 round 11).
 *   v1.2.0 — 2026-11-15 — readPeerOperators(): the operator GHIIs a peer's node card names, read
 *     from the peer record's url under NODE_CARD_MAX_BYTES, for POST /v1/federation/broadcast, which
 *     auto-accepts a new contact only for a sender the peer names as its operator (E2E audit M181).
 *   v1.2.1 — 2026-11-16 — pullBook trims the source URL's trailing slashes with stripTrailingSlashes,
 *     a linear loop, in place of /\/+$/, which CodeQL reads as polynomial on a remote-supplied URL.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { buildNodeDescriptor } from '../../utils/node-descriptor.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { computeServiceSummary } from '../../utils/service-summary.js';
import { validateOutboundUrl, safeFetch, stripTrailingSlashes } from '../../utils/url-validator.js';
import { readJson, ResponseTooLargeError } from '../../utils/read-capped.js';
import { sign, verify } from '../../auth/keypair.js';
import { peerKeyCache } from './helpers.js';
import { logger } from '../../utils/logger.js';
import { canonicalJson } from '../../utils/memory-content.js';

export const FEDERATION_BOOK_GAII = '__federation_book__';
export const FEDERATION_BOOK_KEY = 'federation-book.active';

/**
 * The most this node reads of one peer's node card and of a primary's book. A card is a few
 * kilobytes (operators, counts, five highlights, the curated settings), so 256 KB is far above any
 * real card; 4 MB holds a book of several hundred such cards. The network policy pull beside these
 * reads under 1 MB (routes/federation-peer/policy-book.ts).
 */
export const NODE_CARD_MAX_BYTES = 256 * 1024;
export const BOOK_MAX_BYTES = 4 * 1024 * 1024;

export interface NodeCardOperator { ghii: string; display_name: string; avatar: string | null }
export interface NodeCardResources { actions: number; agents: number; boards: number; csms: number; highlights: string[] }

export interface NodeCard {
  node_id: string;
  url: string;
  listed: boolean;
  software_version?: string;
  node_type?: string;
  capabilities?: string[];
  settings?: Record<string, unknown>;
  operators?: NodeCardOperator[];
  resources?: NodeCardResources;
  node_card_hash?: string;
  computed_at?: string;
}

export interface FederationBook {
  book_version: number;
  issued_by: string;
  issued_at: string;
  signature?: string;
  nodes: NodeCard[];
}

/** The book without its signature: what is signed. */
function unsigned(book: FederationBook): Record<string, unknown> {
  return Object.fromEntries(Object.entries(book).filter(([k]) => k !== 'signature'));
}

/**
 * The string the primary signs and a leaf verifies — canonical JSON (sorted keys) of the book
 * without `signature`. Canonical because the book is stored as a memory value, and a PostgreSQL
 * jsonb column gives the keys back in its own order: a signature over JSON.stringify of the stored
 * object failed verification on every leaf of a PostgreSQL primary.
 */
export function bookSignString(book: FederationBook): string {
  return canonicalJson(unsigned(book));
}

/** The string a node before v1.1.0 of this file signed: JSON.stringify in the order the book arrived. */
export function legacyBookSignString(book: FederationBook): string {
  return JSON.stringify(unsigned(book));
}

/**
 * Does `signature` verify the book with `publicKey`? The canonical form first, then the legacy
 * string, so a primary on an earlier version (which signs the legacy way) still reaches its leaves.
 */
export async function verifyBookSignature(publicKey: string, book: FederationBook): Promise<boolean> {
  if (!book.signature) return false;
  const attempt = (msg: string) => verify(publicKey, msg, book.signature!).catch(err => {
    logger.warn('verifyBookSignature: a malformed key or signature counts as a failed check', { error: String(err) });
    return false;
  });
  if (await attempt(bookSignString(book))) return true;
  return attempt(legacyBookSignString(book));
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/**
 * Build THIS node's card. When the node opts out of listing (config.federationBookListed=false)
 * the card carries only `{ node_id, url, listed:false }` — no operator identities.
 */
export async function buildNodeCard(config: AimeatConfig, storage: Storage): Promise<NodeCard> {
  if (!config.federationBookListed) {
    return { node_id: config.nodeId, url: config.baseUrl, listed: false };
  }
  const desc = buildNodeDescriptor(config);

  const operators: NodeCardOperator[] = [];
  try {
    for (const o of await storage.listOwners()) {
      if (o.name === 'anonymous' || !isOperatorAccount(o)) continue;
      const ghii = await storage.getGHIIByOwner(o.name).catch(err => { logger.warn('buildNodeCard: continuing after a suppressed failure', { error: String(err) }); return null; });
      operators.push({
        ghii: ghii?.ghii ?? `${o.name}@${config.nodeId}`,
        display_name: ghii?.displayName ?? o.displayName ?? o.name,
        avatar: ghii?.avatar ?? null,
      });
    }
  } catch (err) { logger.warn('buildNodeCard: operators best-effort', { error: String(err) }); }

  let resources: NodeCardResources = { actions: 0, agents: 0, boards: 0, csms: 0, highlights: [] };
  try {
    const s = await computeServiceSummary(config, storage);
    const highlights = [
      ...(s.actions ?? []).slice(0, 3).map(a => a.displayName),
      ...(s.csms ?? []).slice(0, 2).map(c => c.name),
    ].filter(Boolean).slice(0, 5);
    resources = { actions: s.actions?.length ?? 0, agents: s.agents?.length ?? 0, boards: s.boards?.length ?? 0, csms: s.csms?.length ?? 0, highlights };
  } catch (err) { logger.warn('buildNodeCard: resources best-effort', { error: String(err) }); }

  const card: NodeCard = {
    node_id: config.nodeId,
    url: config.baseUrl,
    listed: true,
    software_version: desc.software_version,
    node_type: desc.node_type,
    capabilities: desc.capabilities,
    settings: desc.settings,
    operators,
    resources,
    computed_at: new Date().toISOString(),
  };
  const stable = Object.fromEntries(Object.entries(card).filter(([k]) => k !== 'node_card_hash' && k !== 'computed_at'));
  card.node_card_hash = sha256(JSON.stringify(stable));
  return card;
}

/**
 * The operator GHIIs a peer publishes on its node card (GET /v1/federation/node-card), read from the
 * url in this node's peer record. A card for another node id, an unlisted card (the node opted out of
 * the book), an unreachable peer or a card over NODE_CARD_MAX_BYTES answers ok:false. Never throws.
 *
 * What it proves: the peer at the address this node pinned names these people as its operators,
 * publicly, now. It is the peer's own word, the same peer that signs its broadcasts, so it binds a
 * broadcast's sender to a public statement rather than to a field of the broadcast itself.
 */
export async function readPeerOperators(
  peer: Pick<PeerInfo, 'nodeId' | 'url'>, timeoutMs: number,
): Promise<{ ok: true; operators: string[] } | { ok: false; detail: string }> {
  try {
    const base = peer.url.replace(/\/+$/, '');
    const check = await validateOutboundUrl(base);
    if (!check.valid) return { ok: false, detail: check.reason ?? 'The peer address is not allowed.' };
    // safeFetch re-validates each redirect hop; the address is remote-supplied (CodeQL request-forgery).
    const resp = await safeFetch(`${base}/v1/federation/node-card`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) {
      // The status is the answer; the body is only released.
      await resp.body?.cancel().catch(err => logger.warn('readPeerOperators: releasing the body failed', { error: String(err) }));
      return { ok: false, detail: `HTTP ${resp.status}` };
    }
    const card = (await readJson(resp, NODE_CARD_MAX_BYTES) as { data?: NodeCard })?.data;
    if (!card || card.node_id !== peer.nodeId) return { ok: false, detail: 'The card names another node.' };
    if (!card.listed || !Array.isArray(card.operators)) return { ok: false, detail: 'The card lists no operators.' };
    return { ok: true, operators: card.operators.map(o => o?.ghii).filter((g): g is string => typeof g === 'string' && !!g) };
  } catch (err) {
    return { ok: false, detail: String(err).slice(0, 200) };
  }
}

/**
 * Read the active book from storage (no module cache — safe across in-process node instances).
 * Answers null only when no book is stored; a failed read throws. The callers that write decide on
 * this answer (a version check, the next book_version), and taking a failed read as "no book" let an
 * older book replace a newer one and restarted the version at 1.
 */
export async function getActiveBook(storage: Storage): Promise<FederationBook | null> {
  const rec = await storage.getMemory(FEDERATION_BOOK_GAII, FEDERATION_BOOK_KEY);
  return rec ? rec.value as unknown as FederationBook : null;
}

export async function storeActiveBook(storage: Storage, book: FederationBook): Promise<void> {
  const now = new Date().toISOString();
  // A failed read stops the write: the memory record's own version would restart at 1 otherwise.
  const existing = await storage.getMemory(FEDERATION_BOOK_GAII, FEDERATION_BOOK_KEY);
  await storage.setMemory({
    key: FEDERATION_BOOK_KEY,
    ownerGaii: FEDERATION_BOOK_GAII,
    value: book as unknown as Record<string, unknown>,
    visibility: 'public',
    tags: ['federation', 'federation-book'],
    ttlHours: null,
    version: (existing?.version ?? 0) + 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

/**
 * PRIMARY: assemble the book from active federation peers' node-cards + this node's own card,
 * sign it, and store it. Bumps book_version only when the node set actually changed (so leaves
 * don't re-pull unchanged books). Returns the stored book (or the unchanged current one).
 */
export async function assembleBook(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Promise<FederationBook> {
  const nodes: NodeCard[] = [];
  const self = await buildNodeCard(config, storage);
  if (self.listed) nodes.push(self);

  const active = [...peers.values()].filter(p => p.status === 'active' && p.peerMode !== 'private');
  for (const peer of active) {
    try {
      const check = await validateOutboundUrl(peer.url);
      if (!check.valid) continue;
      // safeFetch re-validates each redirect hop; peer.url is remote-supplied (CodeQL request-forgery).
      const resp = await safeFetch(`${peer.url}/v1/federation/node-card`, { signal: AbortSignal.timeout(config.federationTimeoutMs ?? 5_000) });
      if (!resp.ok) continue;
      let body: { data?: NodeCard };
      try {
        body = await readJson(resp, NODE_CARD_MAX_BYTES) as { data?: NodeCard };
      } catch (err) {
        if (err instanceof ResponseTooLargeError) {
          logger.warn('assembleBook: skip a node card over the byte ceiling', { peer: peer.nodeId, maxBytes: NODE_CARD_MAX_BYTES });
          continue;
        }
        throw err;
      }
      const card = body?.data;
      // The card must be the peer's own: an address that came to serve another node (one rebuilt
      // under a new id) would otherwise put a node this one never linked to into the signed book.
      if (card && card.node_id !== peer.nodeId) {
        logger.warn('assembleBook: skip a node card that names another node than the peer', { peer: peer.nodeId, card: String(card.node_id) });
        continue;
      }
      if (card && card.listed) {
        nodes.push(card);
        const p = peers.get(peer.nodeId);
        if (p && card.node_card_hash) p.nodeCardHash = card.node_card_hash;
      }
    } catch (err) { logger.warn('assembleBook: skip unreachable peer', { error: String(err) }); }
  }

  nodes.sort((a, b) => a.node_id.localeCompare(b.node_id));
  const current = await getActiveBook(storage);
  const contentChanged = !current || JSON.stringify(current.nodes) !== JSON.stringify(nodes);
  if (!contentChanged) return current!;

  const book: FederationBook = {
    book_version: (current?.book_version ?? 0) + 1,
    issued_by: config.nodeId,
    issued_at: new Date().toISOString(),
    nodes,
  };
  const nodeKey = await storage.getNodeKey();
  if (nodeKey) book.signature = await sign(nodeKey.privateKey, bookSignString(book));
  await storeActiveBook(storage, book);
  logger.info('Federation directory assembled', { nodes: nodes.length, version: book.book_version });
  return book;
}

export interface BookPullResult {
  ok: boolean;
  status: number;
  code?: string;
  message?: string;
  applied?: boolean;
  reason?: string;
  book_version?: number;
  nodes?: number;
}

/**
 * LEAF: fetch the book from a source (genesis), verify its signature against the issuing peer's
 * known key (peer record or key cache), version-gate, and store. Shared by the operator pull
 * endpoint and the leaf auto-sync timer.
 */
export async function pullBook(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>, sourceUrl?: string): Promise<BookPullResult> {
  const source = sourceUrl || config.genesisUrl;
  if (!source) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'No genesis/source URL configured' };
  const urlCheck = await validateOutboundUrl(source);
  if (!urlCheck.valid) return { ok: false, status: 400, code: 'INVALID_URL', message: urlCheck.reason ?? 'source URL failed validation' };

  let book: FederationBook;
  try {
    // safeFetch re-validates each redirect hop; source is remote-supplied (CodeQL request-forgery).
    const resp = await safeFetch(`${stripTrailingSlashes(source)}/v1/federation/book`, { signal: AbortSignal.timeout(config.federationTimeoutMs ?? 5_000) });
    if (!resp.ok) return { ok: false, status: 502, code: 'FETCH_FAILED', message: `Source returned ${resp.status}` };
    // A ResponseTooLargeError lands in the catch below as FETCH_FAILED, with its own message.
    const body = await readJson(resp, BOOK_MAX_BYTES) as { data?: { book?: FederationBook } };
    book = body?.data?.book as FederationBook;
    if (!book || !Array.isArray(book.nodes)) return { ok: false, status: 502, code: 'FETCH_FAILED', message: 'Source returned no book' };
  } catch (e) {
    return { ok: false, status: 502, code: 'FETCH_FAILED', message: e instanceof Error ? e.message : 'fetch failed' };
  }

  const issuer = peers.get(book.issued_by) ?? [...peers.values()].find(p => p.nodeId === book.issued_by);
  const issuerKey = issuer?.publicKey || peerKeyCache.get(book.issued_by)?.publicKey;
  if (!issuerKey) return { ok: false, status: 403, code: 'UNKNOWN_ISSUER', message: `Book issuer ${book.issued_by} is not a known peer` };
  const sigOk = await verifyBookSignature(issuerKey, book);
  if (!sigOk) return { ok: false, status: 401, code: 'INVALID_SIGNATURE', message: 'Book signature verification failed' };

  const current = await getActiveBook(storage);
  if (current && book.book_version <= current.book_version) {
    return { ok: true, status: 200, applied: false, reason: 'not_newer', book_version: current.book_version };
  }
  await storeActiveBook(storage, book);
  return { ok: true, status: 200, applied: true, book_version: book.book_version, nodes: book.nodes.length };
}
