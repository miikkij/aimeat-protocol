/**
 * @file src/services/quota-record/own-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The limits the operator gave ONE account, in place of the node's own: a larger or a smaller
 *   quota, more agents, an AI amount per month. A node that sells accounts gives each what it bought.
 *
 *   ONE READER. `limitsFor` answers the node's configuration with this account's numbers in it, so a
 *   check that reads `config.memoryQuotaMb` needs no second rule: it asks for the configuration of the
 *   account first. A check that compares with the whole node (how many extensions the node holds) keeps
 *   the node's configuration.
 *
 *   WITHOUT A RECORD the node's configuration itself is answered, the same object.
 *
 *   WHO WRITES. The operator alone (services/operator/account-limits.ts). The record is in the account's
 *   service namespace, where no memory route writes; it goes with the account's erasure, and the
 *   account's data export carries it.
 *
 *   WHOSE. An agent's and an app's limits are its person's. An extension, an app's own space, a party of
 *   a contract and an identity of another node have none.
 * @structure OWN_LIMITS · OwnLimits · OwnLimitName · ownLimitTakes · ownLimitRecords · ownLimitsOf ·
 *   everyOwnLimit · forgetOwnLimits · ownLimit · limitsFor
 * @usage
 *   const limits = await limitsFor({ storage, config }, gaii);
 *   if (bytes > limits.memoryQuotaMb * MB) …
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isServiceNamespace, SERVICE_NAMESPACE_PREFIX, serviceRecords, type ServiceRecords } from '../service-records.js';
import { accountOf } from './account-scope.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One limit an account can have of its own: the setting it stands in for, and the values it takes. */
interface OwnLimitField {
  /** The configuration key whose number it replaces. */
  key: 'memoryQuotaMb' | 'memoryMaxKeysPerAgent' | 'storageQuotaMb' | 'appSpaceOwnerQuotaMb' | 'agentsMaxPerAccount'
    | 'scheduleMaxPerOwner' | 'maxExtensionsPerOwner' | 'maxCortexPerOwner' | 'maxAppsPerAgent'
    | 'messagesNewPeoplePerDay' | 'aiNodeKeyAccountMonthlyUsd';
  /** The node's setting, as the Config page names it. */
  setting: string;
  min: number;
  max: number;
  /** An amount of money, which may have decimals. Every other limit is a whole number. */
  money?: true;
}

/** Every limit an account can have of its own, under the name the operator uses. */
export const OWN_LIMITS = {
  memory_mb: { key: 'memoryQuotaMb', setting: 'quota.memory_mb', min: 1, max: 1_000_000 },
  memory_keys: { key: 'memoryMaxKeysPerAgent', setting: 'quota.memory_max_keys_per_agent', min: 1, max: 10_000_000 },
  files_mb: { key: 'storageQuotaMb', setting: 'quota.storage_mb', min: 1, max: 10_000_000 },
  app_space_mb: { key: 'appSpaceOwnerQuotaMb', setting: 'quota.app_space_owner_mb', min: 1, max: 10_000_000 },
  agents: { key: 'agentsMaxPerAccount', setting: 'agents.max_per_account', min: 0, max: 100_000 },
  schedules: { key: 'scheduleMaxPerOwner', setting: 'schedules.max_per_owner', min: 0, max: 1_000_000 },
  extensions: { key: 'maxExtensionsPerOwner', setting: 'extensions.max_per_owner', min: 1, max: 1000 },
  cortexes: { key: 'maxCortexPerOwner', setting: 'cortex.max_per_owner', min: 0, max: 1000 },
  apps: { key: 'maxAppsPerAgent', setting: 'quota.max_apps_per_agent', min: 0, max: 100_000 },
  new_people_per_day: { key: 'messagesNewPeoplePerDay', setting: 'messages.new_people_per_day', min: 0, max: 10_000 },
  ai_monthly_usd: { key: 'aiNodeKeyAccountMonthlyUsd', setting: 'ai.node_key_account_monthly_usd', min: 0, max: 100_000, money: true },
} as const satisfies Record<string, OwnLimitField>;

export type OwnLimitName = keyof typeof OWN_LIMITS;

/** The limits one account has of its own. A name that is absent has the node's number. */
export type OwnLimits = Partial<Record<OwnLimitName, number>>;

/** What is stored: the limits, and who set them last and when. */
export interface OwnLimitsRecord {
  limits: OwnLimits;
  set_by: string;
  set_at: string;
}

/** Whether `value` is one the limit takes. */
export function ownLimitTakes(name: OwnLimitName, value: unknown): value is number {
  const field: OwnLimitField = OWN_LIMITS[name];
  return typeof value === 'number' && Number.isFinite(value) && value >= field.min && value <= field.max
    && (field.money === true || Number.isInteger(value));
}

/** A stored record, with a value the limit does not take left out: that one is then the node's. */
function parse(v: unknown): OwnLimitsRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Partial<OwnLimitsRecord>;
  const stored = (o.limits && typeof o.limits === 'object' ? o.limits : {}) as Record<string, unknown>;
  const limits: OwnLimits = {};
  for (const name of Object.keys(OWN_LIMITS) as OwnLimitName[]) {
    const value = stored[name];
    if (ownLimitTakes(name, value)) limits[name] = value;
  }
  return { limits, set_by: String(o.set_by ?? ''), set_at: String(o.set_at ?? '') };
}

/** The key of the one record an account has. */
export const OWN_LIMITS_KEY = 'limits';

const PREFIX = 'account-limits.';

export const ownLimitRecords = (storage: Storage): ServiceRecords<OwnLimitsRecord> =>
  serviceRecords<OwnLimitsRecord>(storage, PREFIX, { parse, ownNamespaceWithoutServiceOne: null });

/** The account's own record, read from the store, or null when the operator gave it none. */
export async function ownLimitsOf({ storage, config }: Deps, account: string): Promise<OwnLimitsRecord | null> {
  return ownLimitRecords(storage).get(`${account}@${config.nodeId}`, OWN_LIMITS_KEY);
}

/** Every account that has limits of its own, by name. For a question about the whole node. */
export async function everyOwnLimit({ storage, config }: Deps): Promise<Map<string, OwnLimits>> {
  const out = new Map<string, OwnLimits>();
  for (const row of (await storage.listAllMemory({ prefix: `${PREFIX}${OWN_LIMITS_KEY}`, archived: 'include' })).items) {
    const account = isServiceNamespace(row.ownerGaii) ? accountOf(row.ownerGaii.slice(SERVICE_NAMESPACE_PREFIX.length), config.nodeId) : null;
    const limits = parse(row.value)?.limits;
    if (account && limits) out.set(account, limits);
  }
  return out;
}

/** How long an answer is used before the record is read again. */
const KEEP_MS = 5000;
/** The most accounts remembered at once. */
const KEEP_MOST = 10_000;

// process-local: a copy of what storage answers, for KEEP_MS. The process that changes a record forgets its
// copy at once (forgetOwnLimits); another process has the new numbers KEEP_MS later.
const kept = new WeakMap<Storage, Map<string, { at: number; limits: OwnLimits | null }>>();

/** Forget the copy of one account's limits: they were just written. */
export function forgetOwnLimits(storage: Storage, account: string): void {
  kept.get(storage)?.delete(account);
}

async function rememberedLimits(deps: Deps, account: string): Promise<OwnLimits | null> {
  let known = kept.get(deps.storage);
  if (!known) kept.set(deps.storage, known = new Map());
  const now = performance.now();
  const have = known.get(account);
  if (have && now - have.at < KEEP_MS) return have.limits;
  const limits = (await ownLimitsOf(deps, account))?.limits ?? null;
  if (known.size >= KEEP_MOST) known.clear();
  known.set(account, { at: now, limits });
  return limits;
}

/** One limit the operator gave this account, or undefined when it has the node's. */
export async function ownLimit(deps: Deps, principal: string, name: OwnLimitName): Promise<number | undefined> {
  const account = accountOf(principal, deps.config.nodeId);
  return account === null ? undefined : (await rememberedLimits(deps, account))?.[name];
}

/** The configuration with these limits in it. */
export function withOwnLimits(config: AimeatConfig, limits: OwnLimits | null | undefined): AimeatConfig {
  if (!limits || Object.keys(limits).length === 0) return config;
  const own: Partial<Record<OwnLimitField['key'], number>> = {};
  for (const [name, value] of Object.entries(limits)) own[OWN_LIMITS[name as OwnLimitName].key] = value;
  return { ...config, ...own };
}

/** The configuration with the limits of the account behind `principal` in it. */
export async function limitsFor(deps: Deps, principal: string): Promise<AimeatConfig> {
  const account = accountOf(principal, deps.config.nodeId);
  return account === null ? deps.config : withOwnLimits(deps.config, await rememberedLimits(deps, account));
}
