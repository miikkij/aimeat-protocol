/**
 * @file src/services/portfolio/config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an owner's welcome page (the portfolio) and its switch live, and the writes of
 *   the switch. Moved out of routes/portfolio.ts by pure extraction, so a service (the publish
 *   request applier, services/publish-requests/apply-portfolio.ts) switches the page on through the
 *   same function PUT /v1/portfolio/config uses, without importing a route. routes/portfolio.ts
 *   re-exports every name for its importers.
 *
 *   ONE ANSWER ABOUT THE SETTINGS. The record can exist under several identities of one owner: under
 *   the account from before the first agent, and under an agent after it. portfolioConfigInForce is
 *   what they say together, and everything that shows, serves, lists or gates the page reads it. When
 *   the settings page read the first record and the page origin the first ENABLED one, a page its
 *   owner had switched off or limited stayed open to everyone (security review U9, F-b7f4a7f168).
 *
 *   A COPY IS NO NEW CHOICE. A settings write stores every setting in force under one identity, so the
 *   record keeps beside each field when it was chosen (CHOSEN_KEY). A field counts from that time, not
 *   from the time of the record: a title saved today does not renew a switch set last week.
 * @structure PORTFOLIO_HTML_KEY · PORTFOLIO_CONFIG_KEY · portfolioWriteGaii · portfolioReadGaiis ·
 *   PortfolioConfigRow · choicesInForce · recordWith · configInForce · portfolioConfigInForce · mergePortfolioConfig ·
 *   portfolioSwitchState · switchPortfolioOnUnlessTurnedOff
 * @usage await mergePortfolioConfig(storage, await portfolioWriteGaii(storage, owner, nodeId), { enabled: true });
 * @version-history
 *   v1.4.0 — 2026-12-26 — savePortfolioConfig: a settings write changes the record the page is served
 *     from, and a switch-off every record that is on; the reads answer from the same record
 *     (heldPortfolioConfig). A page made before the first agent stayed public after its owner switched
 *     it off (security review portion 64, F-0b03867589). A switch-off keeps who may open the page also
 *     when two records were on.
 *   v1.5.0 — 2026-12-26 — Each field keeps the time of its choice, so a copied switch never counts as newer
 *     than the owner's own, and a record written after the settings write stays as it is.
 *   v1.4.0 — 2026-12-26 — portfolioConfigInForce: one answer from all the owner's settings records, used
 *     by every reader. A write starts from it, and brings the owner's other records to the same settings
 *     (security review U9).
 *   v1.3.0 — 2026-11-09 — portfolioReadGaiis reads the agents through the request's read scope
 *     (loadOwnerAgents), so the home state reads the list once.
 *   v1.2.0 — 2026-10-18 — mergePortfolioConfig and switchPortfolioOnUnlessTurnedOff write the config
 *     on its version (record-cas.ts updateRecord); the switch decides again on the stored record, so
 *     an owner's switch-off at the same moment stays off (atomic-write round).
 *   v1.1.0 — 2026-10-18 — portfolioSwitchState also answers `access`, who may open the page (plan
 *     doc-mvcn6c7e4e5q, V3.10; services/page-access.ts).
 *   v1.0.0 — 2026-10-18 — Extracted from routes/portfolio.ts (the keys, portfolioWriteGaii,
 *     portfolioReadGaiis, switchPortfolioOnUnlessTurnedOff, and the PUT /v1/portfolio/config write as
 *     mergePortfolioConfig); portfolioSwitchState added for the publish gate (plan doc-mvcn6c7e4e5q, V4).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, casPause, CAS_ATTEMPTS, UNCHANGED } from '../record-cas.js';
import { loadOwnerAgents } from '../db/owner-identity.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { stableStringify } from '../../utils/stable-json.js';
import { createHash } from 'node:crypto';

/** Where this owner's portfolio file and config live. */
export const PORTFOLIO_HTML_KEY = 'portfolio/index.html';
export const PORTFOLIO_CONFIG_KEY = 'portfolio.config';

/**
 * Which identity a NEW portfolio write is stored under: the page file, and the settings of a page that has
 * none yet (savePortfolioConfig).
 *
 * Historically this was always the owner's first agent, which was safe while a portfolio could
 * only ever be built by someone who already had one. The remake reverses that order: the welcome
 * mat IS the portfolio and it is made BEFORE any agent exists (03-welcome-mat.md), so an
 * agent-keyed write has no key to use.
 *
 * An owner with an agent keeps writing exactly where they always did — the old path is unchanged
 * byte for byte. An owner with none writes under their own GHII, which is an identity they have
 * from the moment the account exists.
 */
export async function portfolioWriteGaii(
  storage: Storage, ownerName: string, nodeId: string,
): Promise<string> {
  const agents = await storage.getAgentsByOwner(ownerName);
  return agents.length ? agents[0].gaii : `${ownerName}@${nodeId}`;
}

/**
 * Every identity a portfolio might be stored under, newest convention first. Reads try each in
 * turn: an account that made its mat before connecting an agent has it under the GHII, and must
 * keep seeing it after the agent arrives.
 */
export async function portfolioReadGaiis(
  storage: Storage, ownerName: string, nodeId: string,
): Promise<string[]> {
  // Through the request's read scope: the home state reads the same list for its own use.
  const agents = await loadOwnerAgents(storage, ownerName);
  return [...agents.map(a => a.gaii), `${ownerName}@${nodeId}`];
}

type PortfolioConfig = Record<string, unknown>;

/** One stored settings record, as much of it as the decision needs. */
export interface PortfolioConfigRow { value: unknown; updatedAt: string }

const configOrNull = (v: unknown): PortfolioConfig | null =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v as PortfolioConfig : null);

/**
 * Where a settings record keeps when each of its fields was chosen: `{ enabled: [time, mark of the value] }`.
 * The mark ties the time to one value: a field that is changed in the record itself, by a memory write that
 * knows nothing of this, counts from the time of the record, as does every field of a record without the key.
 */
const CHOSEN_KEY = 'chosen_at';

/** One field's value and when it was chosen. */
interface Choice { value: unknown; at: number }
type Choices = Map<string, Choice>;

const markOf = (value: unknown): string => createHash('sha256').update(stableStringify(value ?? null)).digest('hex').slice(0, 16);

/** The fields of one record, or null when it holds no settings. A time later than the record is the record's own. */
function choicesOf(row: PortfolioConfigRow | null | undefined): Array<[string, Choice]> | null {
  const value = configOrNull(row?.value);
  if (!value) return null;
  const written = Date.parse(row!.updatedAt) || 0;
  const kept = new Map(Object.entries(configOrNull(value[CHOSEN_KEY]) ?? {}));
  return Object.entries(value).filter(([field]) => field !== CHOSEN_KEY).map(([field, v]) => {
    const k = kept.get(field);
    const at = Array.isArray(k) && k[1] === markOf(v) ? Date.parse(String(k[0])) : NaN;
    return [field, { value: v, at: Number.isNaN(at) ? written : Math.min(at, written) }];
  });
}

/** Each field as the newest choice has it. Two choices of one moment: the earlier of `rows`. */
function choicesInForce(rows: ReadonlyArray<PortfolioConfigRow | null | undefined>): Choices | null {
  const stored = rows.map(choicesOf).filter((r) => r !== null);
  if (stored.length === 0) return null;
  const all: Choices = new Map();
  for (const [field, choice] of stored.flat()) if (choice.at > (all.get(field)?.at ?? -Infinity)) all.set(field, choice);
  return all;
}

const valuesOf = (all: Choices): PortfolioConfig => Object.fromEntries([...all].map(([field, c]) => [field, c.value]));

/** The record that holds every setting in force with `patch` chosen at the time `at`. */
function recordWith(inForce: Choices | null, patch: PortfolioConfig, at: number): PortfolioConfig {
  const all: Choices = new Map(inForce ?? []);
  for (const [field, value] of Object.entries(patch)) {
    // Never older than the choice it replaces, which this writer has seen.
    if (field !== CHOSEN_KEY && value !== undefined) all.set(field, { value, at: Math.max(at, all.get(field)?.at ?? 0) });
  }
  return { ...valuesOf(all), [CHOSEN_KEY]: Object.fromEntries([...all].map(([field, c]) => [field, [new Date(c.at).toISOString(), markOf(c.value)]])) };
}

/**
 * What an owner's settings records say together, or null when there is none. Each field comes from the
 * record that has the newest choice of it, so a switch-off or a limited access chosen later wins over an
 * older choice, and a newer record that does not name a field hides nothing. A field stored as null
 * is a field that its owner cleared, and it counts. `rows` in the order of portfolioReadGaiis, which
 * decides between two records of the same moment.
 */
export function configInForce(rows: ReadonlyArray<PortfolioConfigRow | null | undefined>): PortfolioConfig | null {
  const all = choicesInForce(rows);
  return all && valuesOf(all);
}

/** Each field's newest choice for this owner, from storage. */
async function storedChoices(storage: Storage, gaiis: readonly string[]): Promise<Choices | null> {
  const rows = new Map((await storage.getMemoryForOwners([...gaiis], PORTFOLIO_CONFIG_KEY)).map(r => [r.ownerGaii, r]));
  return choicesInForce(gaiis.map(g => rows.get(g)));
}

/** The settings of this owner's page as they are in force now (configInForce), from storage. */
export async function portfolioConfigInForce(storage: Storage, gaiis: readonly string[]): Promise<PortfolioConfig | null> {
  const all = await storedChoices(storage, gaiis);
  return all && valuesOf(all);
}

/** Every identity of the owner whose settings `target` holds, `target` among them. */
async function identitiesOf(storage: Storage, target: string): Promise<string[]> {
  const ghii = ownerGhiiOf(target);
  return [...new Set([...(await loadOwnerAgents(storage, localAccountName(ghii))).map(a => a.gaii), ghii, target])];
}

/**
 * After a write to `target`, which then holds all the settings: the owner's other settings records say
 * the same, with the same time. Without this an older record, for example a page that is on, came back
 * in force when the agent whose record was newer was removed. A record written after the target's holds a
 * choice made since, and stays as it is.
 */
async function alignOtherConfigs(storage: Storage, target: string, gaiis: readonly string[]): Promise<void> {
  for (const gaii of gaiis) {
    if (gaii === target) continue;
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const rec = await storage.getMemory(gaii, PORTFOLIO_CONFIG_KEY);
      const now = rec && await storage.getMemory(target, PORTFOLIO_CONFIG_KEY);
      if (!rec || !now || JSON.stringify(rec.value) === JSON.stringify(now.value)) break;
      if (Date.parse(rec.updatedAt) > Date.parse(now.updatedAt)) break;
      if (await storage.setMemoryIfVersion({ ...rec, value: now.value, updatedAt: now.updatedAt, version: rec.version + 1 }, rec.version)) break;
      await casPause(attempt);
    }
  }
}

/**
 * The PUT /v1/portfolio/config write: MERGES `patch` onto the settings in force and stores the result
 * under `target`. A caller that wants a field gone sends it as null rather than omitting it.
 */
export async function mergePortfolioConfig(
  storage: Storage, target: string, patch: Record<string, unknown>,
): Promise<void> {
  const gaiis = await identitiesOf(storage, target);
  // On the record's version: two saves at the same moment each merge onto what the other wrote. The
  // settings are read again inside each try, so the version that is checked covers what was merged.
  await updateRecord<PortfolioConfig>(storage, target, PORTFOLIO_CONFIG_KEY, (v) => configOrNull(v) ?? {},
    async () => {
      const at = Date.now();
      return recordWith(await storedChoices(storage, gaiis), patch, at);
    },
    { tag: 'portfolio', tags: (patch.tags as string[] | undefined) || ['portfolio'], visibility: 'owner' });
  await alignOtherConfigs(storage, target, gaiis);
}

/** One stored settings record of an owner's page. */
export interface HeldPortfolioConfig { gaii: string; value: Record<string, unknown>; updatedAt: string }

/** Every settings record of this owner's page, in the order a reader tries them. */
async function portfolioConfigs(storage: Storage, ownerName: string, nodeId: string): Promise<HeldPortfolioConfig[]> {
  const held: HeldPortfolioConfig[] = [];
  for (const gaii of await portfolioReadGaiis(storage, ownerName, nodeId)) {
    const rec = await storage.getMemory(gaii, PORTFOLIO_CONFIG_KEY);
    if (rec?.value && typeof rec.value === 'object') held.push({ gaii, value: rec.value as Record<string, unknown>, updatedAt: rec.updatedAt });
  }
  return held;
}

/** The record that counts: the first one that is switched on (published.ts serves from it), else the one written last. */
const countingConfig = (held: readonly HeldPortfolioConfig[]): HeldPortfolioConfig | null =>
  held.find(c => c.value.enabled)
    ?? held.reduce<HeldPortfolioConfig | null>((last, c) => (!last || c.updatedAt > last.updatedAt ? c : last), null);

/** The settings of this owner's page and the identity they are stored under, or null when there are none. */
export async function heldPortfolioConfig(storage: Storage, ownerName: string, nodeId: string): Promise<HeldPortfolioConfig | null> {
  return countingConfig(await portfolioConfigs(storage, ownerName, nodeId));
}

/**
 * The switch as the page is served (the settings in force), and when the stored page was written:
 * `enabled` true (served), false (the owner switched it off) or null (never set).
 * `access` is who may open the page as stored (null for anyone; services/page/access.ts).
 */
export async function portfolioSwitchState(
  storage: Storage, ownerName: string, nodeId: string,
): Promise<{ enabled: boolean | null; pageAt: string | null; access: string | null }> {
  const gaiis = await portfolioReadGaiis(storage, ownerName, nodeId);
  const config = await portfolioConfigInForce(storage, gaiis);
  // Any truthy switch is on: that is how the page is served (resolvePublishedPortfolio).
  const enabled = config?.enabled ? true : config?.enabled === false ? false : null;
  const access = typeof config?.access === 'string' ? config.access : null;
  let pageAt: string | null = null;
  for (const gaii of gaiis) {
    const meta = await storage.getStorageFileMeta(gaii, PORTFOLIO_HTML_KEY);
    if (meta) { pageAt = meta.createdAt; break; }
  }
  return { enabled, pageAt, access };
}

/**
 * Whether the owner's page is served after a publish, switching it on when the caller asks to.
 *
 * The page is served only when `portfolio.config` says `enabled`, and storing a page does not set
 * that: the file and the switch are two acts (e2e-remake-home holds it). Only the welcome-mat paste
 * set the switch, so a card an AI published for a person who never pasted a mat answered 404 at the
 * address the tool handed back (measured 2026-10-03, e2e-home-journey test 5). With `enable`, which
 * the AI sends when the person approved the page and wants it public, the switch is set the way the
 * paste sets it, merged onto what is stored. An owner who switched their page OFF keeps it off: that
 * is their decision, and the caller says so instead of handing out a dark address. `target` is where the
 * switch is stored when the page has no settings yet.
 */
export async function switchPortfolioOnUnlessTurnedOff(
  storage: Storage, nodeId: string, ownerName: string, target: string, enable: boolean,
): Promise<boolean> {
  const gaiis = await portfolioReadGaiis(storage, ownerName, nodeId);
  const current = await portfolioConfigInForce(storage, gaiis);
  if (current?.enabled === false) return false;
  if (current?.enabled) return true;
  if (!enable) return false;
  // Decided again on the settings as they are stored, and written on the target's version: an owner who
  // switches the page off at the same moment keeps it off, and this caller is told so.
  let on = true;
  await updateRecord<PortfolioConfig | null>(storage, target, PORTFOLIO_CONFIG_KEY, configOrNull,
    async () => {
      const at = Date.now();
      const all = await storedChoices(storage, gaiis);
      const now = all && valuesOf(all);
      on = now?.enabled !== false;
      if (now?.enabled === false || now?.enabled) return UNCHANGED;
      return recordWith(all, { enabled: true, ...(now?.source == null ? { source: 'ai' } : {}) }, at);
    }, { tag: 'portfolio', visibility: 'owner' });
  if (on) await alignOtherConfigs(storage, target, gaiis);
  return on;
}
