/**
 * @file src/services/genesis/memory-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Both halves of a cross-genesis memory read: what this node answers a genesis peer
 *   (GET /v1/federation/genesis-memory-read) and how it reads a peer's answer for one of its own people
 *   (POST, routes/federation-genesis.ts).
 *
 *   A NODE ANSWERS FOR ITS OWN PEOPLE. The records are public, their owner is an identity of this node,
 *   and one of the owner's federation consents covers the key now and names the asking node. A copy this
 *   node holds of another node's record is never answered, whichever way it is asked for.
 *
 *   A NODE BELIEVES A PEER ONLY ABOUT THE PEER'S PEOPLE. The asking half keeps a result when its owner
 *   is an identity of the peer that answered and it is what was asked for. So a peer cannot put a record
 *   under somebody else's name into an answer, or into the cache other people here read from.
 *
 *   IN PAGES. An answer holds at most PAGE_RECORDS records and PAGE_BYTES of them. When there are more it
 *   says so with `truncated` and `next_offset`, and the asking half asks again until it has TOTAL_RECORDS.
 *   The offset is outside the signed fields, so a peer of an older version is asked and answered as it
 *   was: as the asking side it gets the first page, as the answering side it sends everything at once.
 * @structure genesisMemoryReadFields · answerGenesisRead · askGenesisPeer
 * @version-history
 *   v1.2.0 — 2026-12-30 — A record's value is answered as every other read shows it (shownMemoryValue): a
 *     workspace share without the hash of its password.
 *   v1.1.0 — 2026-12-27 — A closed account's record and one a moderator decided against are not answered
 *     (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-23 — Moved out of the two routes, with the home rule on both sides, the consent's
 *     recipient and expiry, and the pages (security review portion 48).
 */
import type { AimeatConfig } from '../../config.js';
import type { GenesisPeerRecord, MemoryRecord, Storage } from '../../storage/interface.js';
import { parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';
import { federationConsentCovers, keptFromPeers } from '../memory/replication.js';
import { shownMemoryValue } from '../secret/records.js';
import { signNodeRequest } from '../signed-node-request.js';
import { GENESIS_CACHE_OWNER, type GenesisResult } from './memory-cache.js';

/** One answer: this many records, and under the 4 MB a peer reads of an answer (utils/peer-fetch.ts). */
const PAGE_RECORDS = 500;
const PAGE_BYTES = 3 * 1024 * 1024;
/** The most records one question reads from one peer. */
const TOTAL_RECORDS = 5000;

export interface GenesisReadQuery { gaii?: string; key?: string; prefix?: string }

/** What a genesis memory read signs: its purpose and the three query values, each empty when absent. */
export function genesisMemoryReadFields(q: { gaii?: unknown; key?: unknown; prefix?: unknown }): Record<string, string> {
  const value = (v: unknown): string => (v ? String(v) : '');
  return { purpose: 'genesis-memory-read', gaii: value(q.gaii), key: value(q.key), prefix: value(q.prefix) };
}

/** A copy this node keeps of another node's record: a replica, a genesis row, or a replica in its grace. */
const isCopy = (key: string): boolean => key.startsWith('replica:') || key.startsWith('genesis:') || key.startsWith('expiring:');

export interface GenesisReadPage {
  results: Array<{ key: string; gaii: string; value: unknown; visibility: string; version: number; source_node: string; updated_at: string }>;
  /** Where the next page starts; absent when this one is the last. */
  nextOffset?: number;
}

/** What this node answers `askerNodeId`, from record `offset` on. */
export async function answerGenesisRead(
  deps: { config: AimeatConfig; storage: Storage }, askerNodeId: string, query: GenesisReadQuery, offset: number,
): Promise<GenesisReadPage> {
  const { config, storage } = deps;
  const page: GenesisReadPage = { results: [] };
  let seen = 0;
  let bytes = 0;

  /** Add what may go of one identity's records. False when the page is full. */
  const add = async (gaii: string, read: () => Promise<MemoryRecord[]>): Promise<boolean> => {
    if (gaii === GENESIS_CACHE_OWNER || parseGaiiLoose(gaii).node !== config.nodeId) return true;
    const consents = (await storage.listConsents(gaii)).filter(c => c.scope === 'federation' && c.status === 'active');
    if (consents.length === 0) return true;
    for (const memory of await read()) {
      if (memory.visibility !== 'public' || isCopy(memory.key) || keptFromPeers(memory.ownerGaii, memory.key)) continue;
      if (!federationConsentCovers(consents, memory.key, askerNodeId)) continue;
      if (seen++ < offset) continue;
      // As every other read shows it: no password hash of a share, no value of a credential record.
      const value = shownMemoryValue(memory.key, memory.value);
      const size = Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8') + memory.key.length + 400;
      if (page.results.length > 0 && (page.results.length >= PAGE_RECORDS || bytes + size > PAGE_BYTES)) {
        page.nextOffset = offset + page.results.length;
        return false;
      }
      bytes += size;
      page.results.push({
        key: memory.key, gaii: memory.ownerGaii, value, visibility: memory.visibility,
        version: memory.version, source_node: config.nodeId, updated_at: memory.updatedAt,
      });
    }
    return true;
  };

  const { gaii, key, prefix } = query;
  if (gaii && key) {
    await add(gaii, async () => { const one = await storage.getMemory(gaii, key); return one ? [one] : []; });
  } else if (gaii && prefix) {
    await add(gaii, () => storage.listMemory(gaii, { prefix, visibility: 'public' }));
  } else if (prefix) {
    for (const agent of await storage.listAgents()) {
      try {
        if (!await add(agent.gaii, () => storage.listMemory(agent.gaii, { prefix, visibility: 'public' }))) break;
      } catch (err) {
        logger.warn('GET /v1/federation/genesis-memory-read: skip agent', { error: String(err) });
      }
    }
  }
  return page;
}

/** Whether `peerNodeId` may answer this record to this question: its own person's, and what was asked. */
function isAnswerTo(peerNodeId: string, query: GenesisReadQuery, raw: unknown): raw is GenesisResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as GenesisResult;
  if (typeof r.key !== 'string' || typeof r.gaii !== 'string' || parseGaiiLoose(r.gaii).node !== peerNodeId) return false;
  if (query.gaii && r.gaii !== query.gaii) return false;
  if (query.key) return r.key === query.key;
  return !query.prefix || r.key.startsWith(query.prefix);
}

/**
 * Ask one genesis peer and read its pages. `queried` is false when no answer came from it at all; a
 * peer that fails is skipped and logged, because the others still answer.
 */
export async function askGenesisPeer(
  deps: { config: AimeatConfig; storage: Storage }, peer: GenesisPeerRecord, query: GenesisReadQuery,
): Promise<{ queried: boolean; results: GenesisResult[] }> {
  const { config, storage } = deps;
  const out = { queried: false, results: [] as GenesisResult[] };
  let offset = 0;
  let dropped = 0;
  try {
    if (!(await validateOutboundUrl(peer.genesisUrl)).valid) return out;
    for (;;) {
      const params = new URLSearchParams();
      if (query.gaii) params.set('gaii', query.gaii);
      if (query.key) params.set('key', query.key);
      if (query.prefix) params.set('prefix', query.prefix);
      if (offset > 0) params.set('offset', String(offset));

      // Signed for this peer, which answers only an approved genesis peer (feature-list audit 166).
      const signed = await signNodeRequest(storage, config, peer.genesisNodeId, genesisMemoryReadFields(query));
      const resp = await peerFetch(`${peer.genesisUrl}/v1/federation/genesis-memory-read?${params}`,
        { method: 'GET', headers: { Accept: 'application/json', ...signed } }, { timeoutMs: config.federationTimeoutMs });
      // Unreachable, a redirect, a timeout or an answer over the ceiling: skipped, as a failed fetch was.
      if (!resp.ok) throw new Error(resp.message);
      out.queried = true;
      if (resp.status < 200 || resp.status >= 300) break;

      const data = (resp.json as { data?: { results?: unknown; next_offset?: unknown } } | undefined)?.data;
      const rows = Array.isArray(data?.results) ? data.results : [];
      for (const row of rows) {
        if (out.results.length >= TOTAL_RECORDS) break;
        if (!isAnswerTo(peer.genesisNodeId, query, row)) { dropped++; continue; }
        out.results.push({ ...row, source_node: peer.genesisNodeId, source_genesis: peer.genesisNodeId });
      }
      const next = data?.next_offset;
      if (typeof next !== 'number' || !Number.isInteger(next) || next <= offset || out.results.length >= TOTAL_RECORDS || next > TOTAL_RECORDS) break;
      offset = next;
    }
  } catch (err) {
    logger.warn('POST /v1/federation/genesis-memory-read: continuing after a suppressed failure', { peer: peer.genesisNodeId, error: String(err) });
  }
  if (dropped > 0) {
    logger.warn('genesis memory read: records a peer may not answer for were left out', { peer: peer.genesisNodeId, dropped });
  }
  return out;
}
