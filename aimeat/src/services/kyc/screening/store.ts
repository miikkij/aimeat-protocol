/**
 * @file src/services/kyc/screening/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sanctions lists this node screens against: fetched from the official sources, kept
 *   as records of `system@<node>`, and read back for a screening.
 *
 *   SOURCES. The EU's consolidated list of persons, groups and entities subject to financial sanctions
 *   (Financial Sanctions Files) and the UN Security Council consolidated list, both free and official.
 *   The operator may point them elsewhere, or turn them off, with AIMEAT_KYC_SANCTIONS_SOURCES
 *   (`eu-fsf=<url>,un=<url>`, or `none`); a source the operator names may be a private address, which
 *   is how a test serves its own list. PEP data is not here: it is commercial, and comes later.
 *
 *   STORAGE. A parsed list is larger than one record may hold (1024 kB), so it is kept in parts:
 *   `kyc.lists.<source>.part.<i>` holding entries, then `kyc.lists.<source>.meta` naming the version
 *   and the number of parts. The meta is written last; parts past the new count are removed after. A
 *   list whose parts do not hold the number of entries the meta names is not read (a save that stopped
 *   half way): the next fetch stores it again.
 *
 *   A LIST THAT CANNOT BE TRUSTED IS SAID TO BE MISSING. currentLists() answers the lists of the sources
 *   the operator configured, and a gap for each one that is absent, not whole, or last fetched more than
 *   compliance.kyc_list_max_age_days ago. The default is 3 days: both sources are fetched every day, and
 *   a listing binds from the day it is published, so three nights without an answer is a fault to repair
 *   and no longer a passing one. An old list is still screened with, because a hit in it is a hit.
 *
 *   A DOWNLOAD THAT IS EMPTY, OR MUCH SHORTER THAN THE STORED LIST, IS REFUSED and the stored list stays
 *   (F-7528f56390). A source that did remove a fifth of its names is accepted by the operator, once, with
 *   `acceptShorter` (POST /v1/admin/kyc/lists/refresh { accept_shorter: true }).
 * @structure SOURCE_URLS · DEFAULT_MAX_AGE_DAYS · MIN_KEPT_SHARE · sanctionsSources() · fetchList() · saveList() ·
 *   listMetas() · CurrentLists · currentLists() · refreshLists()
 * @version-history
 *   v1.1.0 — 2026-12-23 — currentLists in place of loadLists: missing, not whole and old lists are said;
 *     an empty or much shorter download is refused; a list read by an older parser is stored again
 *     (security review portion 44: F-1b8b02d8e2, F-1737fe346c, F-7528f56390).
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
import type { AimeatConfig } from '../../../config.js';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { systemGhiiFor } from '../../compliance-record/register.js';
import type { ScreeningGap } from '../contract.js';
import { listOf, type SanctionsEntry, type SanctionsList, type SanctionsSource } from './internal/lists.js';

/** The official addresses (checked 2026-11-19). */
export const SOURCE_URLS: Readonly<Record<SanctionsSource, string>> = Object.freeze({
  'eu-fsf': 'https://webgate.ec.europa.eu/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw',
  un: 'https://scsanctions.un.org/resources/xml/en/consolidated.xml',
});

const MAX_BYTES = 150 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
/** Bytes of JSON per part, under the 1024 kB a record may hold. */
const PART_BYTES = 800 * 1024;
const TAGS = ['kyc', 'kyc-lists'];

/** Days after the last good fetch when a list counts as too old (compliance.kyc_list_max_age_days). */
export const DEFAULT_MAX_AGE_DAYS = 3;
/** A download with fewer entries than this share of the stored list is refused. */
export const MIN_KEPT_SHARE = 0.8;
/** Goes up when lists.ts reads more from the same bytes, so that a stored list is parsed again. 2: original-script names, year ranges. */
const PARSER = 2;

export interface ListMeta { source: SanctionsSource; version: string; fetchedAt: string; url: string; entries: number; parts: number; parser?: number }

const metaKey = (s: SanctionsSource) => `kyc.lists.${s}.meta`;
const partKey = (s: SanctionsSource, i: number) => `kyc.lists.${s}.part.${String(i).padStart(4, '0')}`;

/** The sources this node fetches, and whether the operator named them (then a private address is allowed). */
export function sanctionsSources(config: Pick<AimeatConfig, 'kycSanctionsSources'>): { urls: Partial<Record<SanctionsSource, string>>; operatorNamed: boolean } {
  const raw = (config.kycSanctionsSources ?? '').trim();
  if (!raw) return { urls: { ...SOURCE_URLS }, operatorNamed: false };
  if (raw === 'none') return { urls: {}, operatorNamed: true };
  const urls: Partial<Record<SanctionsSource, string>> = {};
  for (const part of raw.split(',')) {
    const [name, ...rest] = part.split('=');
    const url = rest.join('=').trim();
    if ((name.trim() === 'eu-fsf' || name.trim() === 'un') && URL.canParse(url)) urls[name.trim() as SanctionsSource] = url;
  }
  return { urls, operatorNamed: true };
}

/** Fetch and parse one source. Throws with the reason. */
export async function fetchList(source: SanctionsSource, url: string, operatorNamed: boolean): Promise<SanctionsList> {
  const allowOrigins = operatorNamed ? [new URL(url).origin] : undefined;
  const resp = await safeFetch(url, { headers: { Accept: 'application/xml, text/xml' }, signal: AbortSignal.timeout(TIMEOUT_MS), allowOrigins });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const length = Number(resp.headers.get('content-length') ?? '0');
  if (length > MAX_BYTES) throw new Error(`larger than ${MAX_BYTES} bytes`);
  const body = await readBodyCapped(resp, MAX_BYTES);
  if (body === null) throw new Error(`larger than ${MAX_BYTES} bytes`);
  return listOf(source, new Uint8Array(body), new Date().toISOString());
}

function rec(nodeId: string, key: string, value: unknown, now: string): MemoryRecord {
  return { key, ownerGaii: systemGhiiFor(nodeId), value, visibility: 'private', tags: TAGS, ttlHours: null, version: 1, createdAt: now, updatedAt: now };
}

/** Split entries into parts of at most PART_BYTES of JSON each. */
function partsOf(entries: SanctionsEntry[]): SanctionsEntry[][] {
  const out: SanctionsEntry[][] = [];
  let cur: SanctionsEntry[] = [];
  let size = 2;
  for (const e of entries) {
    const n = JSON.stringify(e).length + 1;
    if (cur.length && size + n > PART_BYTES) { out.push(cur); cur = []; size = 2; }
    cur.push(e); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Store a list: the parts, then the meta, then drop parts past the new count. */
export async function saveList(storage: Storage, nodeId: string, list: SanctionsList, url: string): Promise<ListMeta> {
  const owner = systemGhiiFor(nodeId);
  const now = new Date().toISOString();
  const parts = partsOf(list.entries);
  for (let i = 0; i < parts.length; i++) await storage.setMemory(rec(nodeId, partKey(list.source, i), parts[i], now));
  const meta: ListMeta = { source: list.source, version: list.version, fetchedAt: list.fetchedAt ?? now, url, entries: list.entries.length, parts: parts.length, parser: PARSER };
  await storage.setMemory(rec(nodeId, metaKey(list.source), meta, now));
  const all = await storage.listMemory(owner, { prefix: `kyc.lists.${list.source}.part.` });
  const stale = all.filter(r => Number(r.key.split('.').pop()) >= parts.length).map(r => ({ ownerGaii: owner, key: r.key }));
  if (stale.length) await storage.bulkDeleteMemory(stale);
  cache.delete(list.source);
  return meta;
}

export async function listMetas(storage: Storage, nodeId: string): Promise<ListMeta[]> {
  const out: ListMeta[] = [];
  for (const s of ['eu-fsf', 'un'] as SanctionsSource[]) {
    const r = await storage.getMemory(systemGhiiFor(nodeId), metaKey(s));
    if (r?.value && typeof r.value === 'object') out.push(r.value as ListMeta);
  }
  return out;
}

// process-local: each process reads a list version from storage once; a second process reads its own copy, keyed by the same version.
const cache = new Map<SanctionsSource, SanctionsList>();

/** One stored list, read once per version and kept in this process; null when its parts do not hold what its meta names. */
async function readList(storage: Storage, nodeId: string, meta: ListMeta): Promise<SanctionsList | null> {
  const hit = cache.get(meta.source);
  if (hit && hit.version === meta.version && hit.entries.length === meta.entries) return { ...hit, fetchedAt: meta.fetchedAt };
  const entries: SanctionsEntry[] = [];
  for (let i = 0; i < meta.parts; i++) {
    const r = await storage.getMemory(systemGhiiFor(nodeId), partKey(meta.source, i));
    if (Array.isArray(r?.value)) entries.push(...(r.value as SanctionsEntry[]));
  }
  if (entries.length === 0 || entries.length !== meta.entries) {
    logger.error('[kyc] a stored sanctions list is not whole and is not screened with', { source: meta.source, version: meta.version, entries: entries.length, expected: meta.entries });
    return null;
  }
  const list: SanctionsList = { source: meta.source, version: meta.version, fetchedAt: meta.fetchedAt, entries };
  cache.set(meta.source, list);
  return list;
}

/** What a card is screened with now: the usable lists, and what is missing from them. */
export interface CurrentLists { lists: SanctionsList[]; gaps: ScreeningGap[] }

export const SOURCE_NAMES: Readonly<Record<SanctionsSource, string>> = Object.freeze({
  'eu-fsf': 'EU consolidated financial sanctions list', un: 'UN Security Council consolidated list',
});

type ListsConfig = Pick<AimeatConfig, 'nodeId' | 'kycSanctionsSources' | 'kycListMaxAgeDays'>;
const DAY_MS = 86_400_000;
const FETCH_AGAIN = 'The operator fetches the lists on the admin page Customer due diligence (POST /v1/admin/kyc/lists/refresh); then screen the card again.';

/** Whole days since a list was last fetched. */
export function listAgeDays(fetchedAt: string, nowMs = Date.now()): number {
  const t = Date.parse(fetchedAt);
  return Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / DAY_MS)) : Number.MAX_SAFE_INTEGER;
}

/** The gaps in the lists, from their metas alone (the operator's view and the compliance report read no entries). */
export function listGaps(metas: ListMeta[], config: ListsConfig, nowMs = Date.now()): ScreeningGap[] {
  const { urls } = sanctionsSources(config);
  const sources = Object.keys(urls) as SanctionsSource[];
  if (sources.length === 0) {
    return [{ kind: 'list-missing', text: 'This server screens against no sanctions list: its operator has turned the sources off (compliance.kyc_sanctions_sources).' }];
  }
  const max = config.kycListMaxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  const out: ScreeningGap[] = [];
  for (const source of sources) {
    const meta = metas.find(m => m.source === source);
    if (!meta) { out.push({ kind: 'list-missing', source, text: `The ${SOURCE_NAMES[source]} is not on this server. ${FETCH_AGAIN}` }); continue; }
    const days = listAgeDays(meta.fetchedAt, nowMs);
    if (days >= max) {
      out.push({ kind: 'list-old', source, fetchedAt: meta.fetchedAt,
        text: `The ${SOURCE_NAMES[source]} was last fetched on ${meta.fetchedAt.slice(0, 10)}, ${days} days ago, so a later listing is not in it. ${FETCH_AGAIN}` });
    }
  }
  return out;
}

/** The lists of the configured sources, and a gap for each one that is missing, not whole or too old. */
export async function currentLists(storage: Storage, config: ListsConfig, nowMs = Date.now()): Promise<CurrentLists> {
  const metas = await listMetas(storage, config.nodeId);
  const gaps = listGaps(metas, config, nowMs);
  const lists: SanctionsList[] = [];
  for (const source of Object.keys(sanctionsSources(config).urls) as SanctionsSource[]) {
    const meta = metas.find(m => m.source === source);
    if (!meta) continue;
    const list = await readList(storage, config.nodeId, meta);
    if (list) { lists.push(list); continue; }
    const gap: ScreeningGap = { kind: 'list-missing', source, fetchedAt: meta.fetchedAt, text: `The ${SOURCE_NAMES[source]} on this server is not whole and cannot be used. ${FETCH_AGAIN}` };
    const at = gaps.findIndex(g => g.source === source);
    if (at >= 0) gaps[at] = gap; else gaps.push(gap);
  }
  return { lists, gaps };
}

export interface RefreshOutcome { source: SanctionsSource; changed: boolean; version?: string; entries?: number; error?: string; code?: 'failed' | 'empty' | 'shorter'; previousEntries?: number }

/**
 * Fetch every configured source and store the ones whose bytes changed. A source that fails, answers an
 * empty list or a much shorter one leaves the stored list as it is, and its outcome says why.
 */
export async function refreshLists(storage: Storage, config: AimeatConfig, opts: { acceptShorter?: boolean } = {}): Promise<RefreshOutcome[]> {
  const { urls, operatorNamed } = sanctionsSources(config);
  const metas = await listMetas(storage, config.nodeId);
  const out: RefreshOutcome[] = [];
  for (const [source, url] of Object.entries(urls) as Array<[SanctionsSource, string]>) {
    try {
      const list = await fetchList(source, url, operatorNamed);
      const was = metas.find(m => m.source === source);
      const n = list.entries.length;
      if (n === 0) {
        out.push({ source, changed: false, code: 'empty', entries: 0, previousEntries: was?.entries, error: `The download holds no entry.${was ? ' The stored list stays.' : ''}` });
        continue;
      }
      if (was && n < was.entries * MIN_KEPT_SHARE && !opts.acceptShorter) {
        out.push({ source, changed: false, code: 'shorter', entries: n, previousEntries: was.entries,
          error: `The download holds ${n} entries and the stored list ${was.entries}. The stored list stays. Compare with the source; when the shorter list is right, fetch again and accept it (accept_shorter).` });
        continue;
      }
      // The same bytes, read by this parser and stored whole: only the time of the check changes.
      if (was && was.version === list.version && was.parser === PARSER && await readList(storage, config.nodeId, was)) {
        // The same bytes: the parts stay, and the meta says when the list was last checked.
        await storage.setMemory(rec(config.nodeId, metaKey(source), { ...was, fetchedAt: list.fetchedAt ?? new Date().toISOString() }, new Date().toISOString()));
        out.push({ source, changed: false, version: list.version, entries: list.entries.length });
        continue;
      }
      await saveList(storage, config.nodeId, list, url);
      out.push({ source, changed: true, version: list.version, entries: list.entries.length });
    } catch (err) {
      out.push({ source, changed: false, code: 'failed', error: (err as Error).message.slice(0, 300) });
    }
  }
  return out;
}
