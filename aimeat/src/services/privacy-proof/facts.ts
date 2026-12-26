/**
 * @file src/services/privacy-proof/facts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The facts of the privacy proof (NextGen 2026-12 feature 2): where one account's data
 *   is kept, and which AI model services processed it in a period, as totals. One read, three
 *   readers: the Data wallet section "Where your data is", the preview before a proof is made, and
 *   the proof's signed payload (./proof.ts), which is these facts with a name and a time.
 *
 *   TOTALS ONLY. The facts hold places, services, regions and counts. No content, no key of a
 *   record or a file, no name of a bucket, a container or a storage account, no model id (the part
 *   of the id before the slash, the model's maker, is kept), no identity of the account.
 *
 *   WHAT A REGION IS. The node records it when it makes the call (services/ai/internal/call-plan.ts
 *   callRegionOf): the region of an OpenRouter address ('eu', 'us', 'any'), 'local' for a provider on
 *   this machine, and '' for every other provider, whose address names no region, and for every call
 *   made before 2026-12-05. `eu` is OpenRouter's own EU address, which processes in the EU or the
 *   EEA, the United Kingdom or Switzerland (ai/openrouter-region.ts): the words that read these
 *   facts say that, never "inside the EU".
 *
 *   WHAT CONFIDENTIAL COUNTS. A call whose usage event carries a classification rank at or above the
 *   node policy's label `luottamuksellinen` (rank 20 when the policy has no such label), and whose
 *   region is not 'local'. The rank is of STORED content the node gave to the model
 *   (classification/ai-use-rank.ts); text typed into a call has no label and is not counted, which
 *   the words say too.
 *
 *   THE CALLS ARE THE ONES STILL KEPT. Usage events older than usage.hot_days (90) move to the
 *   archive, which is storage and never a data source. `recording.covers_from` names the first day
 *   the figures cover when the period begins before that.
 *
 *   THE WHOLE NODE (nodeFacts), for the operator's Compliance page: the hosting the operator states,
 *   the node's file stores, and the share of regions over every owner's calls. No owner is named and
 *   no service row is given; the confidential count is one number for the whole node.
 * @structure PrivacyFacts · NodePrivacyFacts · periodOf · ownerFacts · nodeFacts
 * @usage const facts = await ownerFacts({ storage, config }, ownerGhii, { from: '2026-11-01', to: '2026-11-30' });
 * @version-history
 *   v1.2.0 — 2026-12-26 — `classification_since`: since when the classification of the account's content
 *     has been on without a break, because the confidential count covers no day before it (security
 *     review portion 72, F-03084b4f5b).
 *   v1.1.0 — 2026-12-06 — The hosting and the node's file stores are read from the processor list's
 *     source (compliance/derived.ts nodeHosting, nodeStorePlaces, storePlaceWords), not a copy here.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, UsageRegionRow } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { readNodePolicy } from '../classification/policy.js';
import { activePolicies } from '../classification/reader.js';
import { labelById } from '../classification/defaults.js';
import { providersForOwner } from '../ai/provider-store.js';
import { vendorNameOf } from '../ai/providers.js';
import { ownerFileStoreView, ownerIdentities } from '../file-store/owner-file-store-actions.js';
import { readNodeStores } from '../file-store/node-file-stores.js';
import { readOwnerStores } from '../file-store/owner-file-store.js';
import { envStoreTarget, nodeHosting, nodeStorePlaces, storePlaceWords } from '../compliance/derived.js';
import { classificationSince } from './internal/classification-since.js';

export const PRIVACY_PROOF_SPEC = 'aimeat.privacy-proof/v1';
/** The label whose rank is the threshold of "confidential", and the rank used when the policy has no such label. */
const CONFIDENTIAL_LABEL_ID = 'luottamuksellinen';
const CONFIDENTIAL_RANK_DEFAULT = 20;
/** The longest period one read covers. */
export const MAX_PERIOD_DAYS = 366;
/** The node-wide figures need this many people behind them, as the value report does (VALUE_NODE_MIN_OWNERS). */
export const NODE_MIN_OWNERS = 5;
const DAY_MS = 86_400_000;

export type CallRegion = 'eu' | 'us' | 'any' | 'local' | 'none';

export interface FilePlace {
  /** Whose store: the node's database, a file store of the node, or the account holder's own. */
  place: 'database' | 'node-store' | 'own-store';
  kind: 'database' | 's3' | 'azure';
  /** S3 only: the service host, or null for Amazon S3 itself. */
  host: string | null;
  /** S3 only: the region the store was given. */
  region: string | null;
  files: number;
}

export interface ServiceRow {
  /** The provider's title as the account names it ("OpenRouter"), or its id when the provider is gone. */
  service: string;
  /** The maker of the models called, the part of the model id before the slash; null when the id has none. */
  model_maker: string | null;
  region: CallRegion;
  calls: number;
}

export interface PrivacyFacts {
  spec: typeof PRIVACY_PROOF_SPEC;
  /** The server's public address. */
  server: string;
  /** Whole UTC days, both included. */
  period: { from: string; to: string };
  /** When the facts were read. */
  as_of: string;
  storage: {
    hosting_name: string | null;
    hosting_location: string | null;
    /** Records and files the account holds at `as_of` (not a figure of the period). */
    records: number;
    files: number;
  };
  files: FilePlace[];
  calls: {
    /** Calls the node made for the account in the period. */
    total: number;
    by_region: Record<CallRegion, number>;
    by_service: ServiceRow[];
    /** Calls that carried stored content classified at or above `confidential_label` to a model that is not local. */
    confidential_outside: number;
    confidential_label: { en: string; fi: string; es: string };
    /**
     * Whether the node classified the account's own content at `as_of` (classification/reader.ts
     * activePolicies). While it is off no call gets a rank, so the count above has nothing to count.
     */
    classification_on: boolean;
    /**
     * Since when it has been on without a break, as far as the node's records show
     * (internal/classification-since.ts); null when it is off, or when no record says it was ever off. A
     * call before that time has no rank, so the count says nothing about it. Absent from a proof signed
     * before 2026-12-26.
     */
    classification_since?: string | null;
    /** Calls the account's agents reported about their own model: the node did not make them. */
    reported_by_agents: number;
  };
  recording: {
    /** The day of the account's first call that has a region recorded, or null when none has. */
    region_since: string | null;
    /** How many days the node keeps call records as a data source. */
    kept_days: number;
    /** The first day the figures cover: the period's first day, or a later one when older calls are no longer kept. */
    covers_from: string;
  };
}

export interface NodePrivacyFacts {
  server: string;
  period: { from: string; to: string };
  as_of: string;
  hosting_name: string | null;
  hosting_location: string | null;
  /** The node's own file stores. */
  file_stores: Array<Omit<FilePlace, 'files' | 'place'>>;
  files_in_database: boolean;
  /** The calls of every owner, left out (`shown: false`) when fewer than `min_owners` people made any. */
  calls:
    | { shown: true; owners: number; min_owners: number; total: number; by_region: Record<CallRegion, number>; confidential_outside: number }
    | { shown: false; owners: number; min_owners: number };
  recording: { region_since: string | null; kept_days: number };
}

export class PrivacyProofError extends Error {
  constructor(public code: string, public status: number, message: string) { super(message); this.name = 'PrivacyProofError'; }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (iso: string): string => iso.slice(0, 10);

/**
 * The period a caller asked for, checked: two whole UTC days, the first not after the last, the last
 * not after today, at most MAX_PERIOD_DAYS long. With neither, the 30 days that end today.
 */
export function periodOf(input: { from?: unknown; to?: unknown }, now = new Date()): { from: string; to: string; fromTs: string; toTs: string } {
  const today = dayOf(now.toISOString());
  const to = typeof input.to === 'string' && input.to ? input.to : today;
  const from = typeof input.from === 'string' && input.from ? input.from : dayOf(new Date(Date.parse(`${to}T00:00:00.000Z`) - 29 * DAY_MS).toISOString());
  for (const [name, v] of [['from', from], ['to', to]] as const) {
    if (!DAY.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00.000Z`))) {
      throw new PrivacyProofError('INVALID_INPUT', 400, `${name} is a day as YYYY-MM-DD, for example 2026-11-01.`);
    }
  }
  if (from > to) throw new PrivacyProofError('INVALID_INPUT', 400, 'from is after to: the period begins on from and ends on to.');
  if (to > today) throw new PrivacyProofError('INVALID_INPUT', 400, `to is after today (${today}): the facts are of a past period, so the last day is today at the latest.`);
  const days = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS + 1;
  if (days > MAX_PERIOD_DAYS) throw new PrivacyProofError('INVALID_INPUT', 400, `The period is ${days} days; one read covers at most ${MAX_PERIOD_DAYS}.`);
  return { from, to, fromTs: `${from}T00:00:00.000Z`, toTs: new Date(Date.parse(`${to}T00:00:00.000Z`) + DAY_MS).toISOString() };
}

const regionOf = (r: string): CallRegion => (r === 'eu' || r === 'us' || r === 'any' || r === 'local' ? r : 'none');
const noRegions = (): Record<CallRegion, number> => ({ eu: 0, us: 0, any: 0, local: 0, none: 0 });

async function confidentialThreshold(storage: Storage, config: AimeatConfig): Promise<{ rank: number; label: { en: string; fi: string; es: string } }> {
  const policy = await readNodePolicy(storage, config.nodeId);
  const label = labelById(policy, CONFIDENTIAL_LABEL_ID);
  return {
    rank: label?.rank ?? CONFIDENTIAL_RANK_DEFAULT,
    label: { en: label?.name.en ?? 'Confidential', fi: label?.name.fi ?? 'Luottamuksellinen', es: label?.name.es ?? 'Confidencial' },
  };
}

/** The day call records are kept from, and the first day a period's figures cover. */
function keptFrom(config: AimeatConfig, now: Date): string {
  return dayOf(new Date(now.getTime() - config.usageHotDays * DAY_MS).toISOString());
}

function sumRegions(rows: UsageRegionRow[]): { total: number; by_region: Record<CallRegion, number>; confidential: number } {
  const by_region = noRegions();
  let total = 0;
  let confidential = 0;
  for (const r of rows) {
    if (r.reported) continue;
    const region = regionOf(r.region);
    by_region[region] += r.calls;
    total += r.calls;
    if (region !== 'local') confidential += r.confidentialCalls;
  }
  return { total, by_region, confidential };
}

/** The first day any of these rows has a region recorded. */
function firstRegionDay(rows: UsageRegionRow[]): string | null {
  const first = rows.filter(r => !r.reported && r.region).map(r => r.firstTs).sort()[0];
  return first ? dayOf(first) : null;
}

/** One account's facts for a period. */
export async function ownerFacts(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, input: { from?: unknown; to?: unknown },
): Promise<PrivacyFacts> {
  const { storage, config } = deps;
  const now = new Date();
  const period = periodOf(input, now);
  const account = localAccountName(ownerGhii);
  const threshold = await confidentialThreshold(storage, config);
  const ctx = { storage, config };
  const [rows, everRows, providers, view, nodeStores, ownStores, identities, hosting] = await Promise.all([
    storage.summarizeUsageRegions({ ownerGhii, from: period.fromTs, to: period.toTs, confidentialRank: threshold.rank }),
    storage.summarizeUsageRegions({ ownerGhii, from: '', to: now.toISOString(), confidentialRank: threshold.rank }),
    providersForOwner(storage, config, ownerGhii),
    ownerFileStoreView(ctx, account),
    readNodeStores(ctx),
    readOwnerStores(ctx, account),
    ownerIdentities(ctx, account),
    nodeHosting(ctx),
  ]);
  const kept = keptFrom(config, now);
  const coversFrom = period.from < kept ? kept : period.from;
  const [records, fileTotals, policies, classifiedSince] = await Promise.all([
    storage.countMemory(identities, { excludeExpired: true }),
    storage.sumStorageBytesForOwners(identities),
    activePolicies({ storage, config }, [ownerGhii]),
    classificationSince({ storage, config }, ownerGhii, coversFrom, now),
  ]);

  // The files, by where they are kept.
  const files: FilePlace[] = [];
  for (const s of view.files.by_store) {
    if (s.store === 'database') { files.push({ place: 'database', kind: 'database', host: null, region: null, files: s.count }); continue; }
    const own = s.store.startsWith('own:');
    const name = s.store.slice(s.store.indexOf(':') + 1);
    const target = own
      ? ownStores?.stores.find(e => e.name === name)?.target ?? null
      : nodeStores.stores.find(e => e.name === name)?.target ?? envStoreTarget(config, name);
    const words = target ? storePlaceWords(target) : { kind: (name === 'azure' ? 'azure' : 's3') as 's3' | 'azure', host: null, region: null };
    files.push({ place: own ? 'own-store' : 'node-store', ...words, files: s.count });
  }

  // The services: the provider's title, the maker of the models, the region.
  const titles = new Map<string, string>();
  // A provider of a fixed type is named by the company that runs it; any other by the title the account gave it.
  for (const p of [...providers.node, ...providers.owner]) titles.set(p.id, vendorNameOf(p.type) ?? p.title);
  const services = new Map<string, ServiceRow>();
  for (const r of rows) {
    if (r.reported) continue;
    const maker = r.model.includes('/') ? r.model.slice(0, r.model.indexOf('/')) : null;
    const region = regionOf(r.region);
    const service = titles.get(r.provider) ?? r.provider;
    const key = `${service}\u0000${maker ?? ''}\u0000${region}`;
    const cur = services.get(key) ?? { service, model_maker: maker, region, calls: 0 };
    cur.calls += r.calls;
    services.set(key, cur);
  }
  const sums = sumRegions(rows);

  return {
    spec: PRIVACY_PROOF_SPEC,
    server: config.baseUrl.replace(/\/+$/, ''),
    period: { from: period.from, to: period.to },
    as_of: now.toISOString(),
    storage: {
      hosting_name: hosting.name,
      hosting_location: hosting.location,
      records, files: fileTotals.count,
    },
    files,
    calls: {
      total: sums.total,
      by_region: sums.by_region,
      by_service: [...services.values()].sort((a, b) => b.calls - a.calls),
      confidential_outside: sums.confidential,
      confidential_label: threshold.label,
      classification_on: policies.has(ownerGhii),
      classification_since: classifiedSince,
      reported_by_agents: rows.filter(r => r.reported).reduce((n, r) => n + r.calls, 0),
    },
    recording: {
      region_since: firstRegionDay(everRows),
      kept_days: config.usageHotDays,
      covers_from: coversFrom,
    },
  };
}

/** The whole node's facts for a period: OPERATOR-ONLY, the calling route enforces the role. */
export async function nodeFacts(
  deps: { storage: Storage; config: AimeatConfig }, input: { from?: unknown; to?: unknown },
): Promise<NodePrivacyFacts> {
  const { storage, config } = deps;
  const now = new Date();
  const period = periodOf(input, now);
  const threshold = await confidentialThreshold(storage, config);
  // The hosting and the file stores are the processor list's own reading (compliance/derived.ts), so
  // this proof and the records of processing name the same places.
  const [rows, everRows, places, hosting, daily] = await Promise.all([
    storage.summarizeUsageRegions({ from: period.fromTs, to: period.toTs, confidentialRank: threshold.rank }),
    storage.summarizeUsageRegions({ from: '', to: now.toISOString(), confidentialRank: threshold.rank }),
    nodeStorePlaces({ storage, config }),
    nodeHosting({ storage, config }),
    storage.queryUsageDailyAllOwners({ from: period.from, to: period.to }),
  ]);
  const sums = sumRegions(rows);
  // The people behind the figures. Fewer than NODE_MIN_OWNERS, and the figures of the calls are left
  // out: a share of regions over two people's calls is those two people's use.
  const owners = new Set(daily.map(d => d.ownerGhii)).size;
  const shown = owners >= NODE_MIN_OWNERS;
  return {
    server: config.baseUrl.replace(/\/+$/, ''),
    period: { from: period.from, to: period.to },
    as_of: now.toISOString(),
    hosting_name: hosting.name,
    hosting_location: hosting.location,
    file_stores: places.stores,
    files_in_database: places.filesInDatabase,
    calls: shown
      ? { shown: true, owners, min_owners: NODE_MIN_OWNERS, total: sums.total, by_region: sums.by_region, confidential_outside: sums.confidential }
      : { shown: false, owners, min_owners: NODE_MIN_OWNERS },
    recording: { region_since: firstRegionDay(everRows), kept_days: config.usageHotDays },
  };
}
