/**
 * @file src/services/ai-standing/settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's "Allow always" setting: the permissions every one of their AIs holds
 *   without the owner answering each time, who set each and when, and the step that puts those words
 *   on the agents' own permission lists and takes them off again.
 *
 *   IN THE AGENT'S OWN LIST, NOT AT THE DOOR. A token is the ceiling of what its holder may do and the
 *   agent record narrows it (auth/effective-scopes.ts): a door never widens a permission. So a word
 *   given here is written into each agent's `defaultScopes`, as the store place's default is
 *   (services/agent/place-agent-scopes.ts), and the agent's live connector is told to fetch a fresh token.
 *   Every door then sees an ordinary held word, and nothing else in the node changes.
 *
 *   GIVEN ONCE, TAKEN BACK BY THE SETTING. `given` remembers, per agent, the words this setting put on
 *   its list, and `had` the setting's words the agent already held when the setting reached it. A word
 *   the owner takes off one agent's page afterwards stays off, and one they add there stays on: such a
 *   change goes through changeAgentScopesByHand, which moves the word to `had`, and the sync passes over
 *   an agent the setting has reached with it. A word the owner takes out of the setting is taken off
 *   every agent in whose `given` it is, and only those: an agent that held the word before keeps it.
 *
 *   A CLASS THE OPERATOR SWITCHES OFF leaves the agents too (node-switch.ts), and stays in the owner's
 *   setting: `paused` remembers which agent gets the word back when the node lets it stand again.
 *
 *   WHERE. One record per account in the account's service namespace (services/service-records.ts),
 *   `ai-standing.settings`, where no memory route writes: no agent can give itself a word by writing
 *   the record. Only the account holder in person changes it (routes/agents/ai-standing.ts); an AI
 *   reads it.
 * @structure STANDING_PREFIX · STANDING_KEY · StandingRecord · emptyStanding · parseStanding ·
 *   readStanding(storage, ownerGhii) · changeAgentScopesByHand(storage, gaii, listed, change) · noteChangedByHand(storage, gaii, before, after) ·
 *   standingWordsFor(config, rec) · setStandingWords(deps, ownerGhii, wanted, by) ·
 *   forgetStandingAgent(storage, ownerGhii, gaii) · syncStandingAgents(deps, ownerGhii, after) · withStandingWords(storage, config, gaii, held, within?)
 * @usage
 *   const r = await setStandingWords({ storage, config }, 'alice@node', ['publish:public'], 'alice@node');
 *   const scopes = await withStandingWords(storage, config, gaii, held);   // at a door that approves an agent
 * @version-history
 *   2026-12-29 — The holder of a computer's connection gets no "Allow always" permission, and one it got is taken off.
 *   2026-12-23 — withStandingWords() passes over a word that has reached the agent before: a re-approval gave
 *     back one the owner took off, and kept one from coming back with its class (portion 38, round 2).
 *   2026-12-23 — changeAgentScopesByHand(): a word taken off an agent's own page did not stay off when the
 *     node switched its class on, and one added there went off with the class (portion 38, round 1).
 *   2026-12-23 — The sync reads the setting again until nothing is left to do, names the agents it could
 *     not write, and takes a word the node switched off, with `paused` to give it back; an approval gives
 *     only what the setting names in the same write (security review portion 38, F-d6e7f90c41, F-0af5f535dd).
 *   v1.2.0 — 2026-12-22 — forgetStandingAgent(): a removed agent leaves `given`, `had` and `noted`
 *     (security review portion 31).
 *   v1.1.0 — 2026-11-26 — The sync passes over an agent an operator service made: no word given, none
 *     taken (operator services review, S7; the approval adds none either, device-auth-approve.ts).
 *   v1.0.0 — 2026-11-20 — Initial (wish-ai-toimii-itsen-isesti-omistajan-asetuksella-salli-aina-ja-k).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentRecord } from '../../storage/interface.js';
import { serviceNamespaceOf, serviceRecords } from '../service-records.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { changeScopeList } from '../scope/list-swap.js';
import { emitToolListChanged } from '../resource-events.js';
import { nodeContext } from '../node/context.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { mayStand, standingRefusal } from './words.js';
import { isOperatorServiceAgent } from '../operator-services-record/agent-check.js';
import { isAnchor } from '../agent-record/anchor.js';

export const STANDING_PREFIX = 'ai-standing.';
export const STANDING_KEY = `${STANDING_PREFIX}settings`;

export interface StandingWord { at: string; by: string }

export interface StandingRecord {
  /** The owner's "Allow always" words: who set each, and when. */
  words: Record<string, StandingWord>;
  /** Per agent GAII, the words this setting put on that agent's list. */
  given: Record<string, string[]>;
  /** Per agent GAII, the setting's words the agent already held when the setting reached it: never taken off by the setting. */
  had: Record<string, string[]>;
  /** Per agent GAII, the setting's words the node does not let stand now: taken off that agent, or not
   *  given at its approval. The agent gets them when the node lets them stand again. */
  paused: Record<string, string[]>;
  /** `<agent GAII>|<word>` → the day (YYYY-MM-DD) an act on that word was last written to the feed (./use.ts). */
  noted: Record<string, string>;
}

export const emptyStanding = (): StandingRecord => ({ words: {}, given: {}, had: {}, paused: {}, noted: {} });

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseStanding(v: unknown): StandingRecord {
  if (!isObj(v)) return emptyStanding();
  const words: Record<string, StandingWord> = {};
  if (isObj(v.words)) {
    for (const [w, s] of Object.entries(v.words)) {
      if (isObj(s) && typeof s.at === 'string' && typeof s.by === 'string') words[w] = { at: s.at, by: s.by };
    }
  }
  const lists = (raw: unknown): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    if (isObj(raw)) {
      for (const [g, list] of Object.entries(raw)) {
        if (Array.isArray(list)) out[g] = list.filter((x): x is string => typeof x === 'string');
      }
    }
    return out;
  };
  const noted: Record<string, string> = {};
  if (isObj(v.noted)) for (const [k, d] of Object.entries(v.noted)) if (typeof d === 'string') noted[k] = d;
  return { words, given: lists(v.given), had: lists(v.had), paused: lists(v.paused), noted };
}

/** The owner's setting as stored; empty when there is none. Read through the service records' one code path. */
export async function readStanding(storage: Storage, ownerGhii: string): Promise<StandingRecord> {
  return (await serviceRecords<StandingRecord>(storage, STANDING_PREFIX, { parse: parseStanding }).get(ownerGhii, 'settings')) ?? emptyStanding();
}

/** Write the record on the version read (record-cas.ts). */
async function updateStanding(
  storage: Storage, ownerGhii: string, mutate: (cur: StandingRecord) => StandingRecord | typeof UNCHANGED,
): Promise<StandingRecord> {
  return updateRecord(storage, serviceNamespaceOf(ownerGhii), STANDING_KEY, parseStanding, mutate, { tag: STANDING_KEY });
}

/**
 * Take a removed agent out of the setting's own lists (services/agent/internal/forget-agent-grants.ts). A new
 * agent of the same name is given the words at its own approval; with the old entry left, a word the
 * owner gave the new agent itself counted as given by the setting and went off it with the setting.
 */
export async function forgetStandingAgent(storage: Storage, ownerGhii: string, gaii: string): Promise<void> {
  const days = `${gaii}|`;
  await updateStanding(storage, ownerGhii, (cur) => {
    if (![cur.given, cur.had, cur.paused].some(m => Object.hasOwn(m, gaii)) && !Object.keys(cur.noted).some(k => k.startsWith(days))) return UNCHANGED;
    const without = <T>(map: Record<string, T>, gone: (key: string) => boolean): Record<string, T> =>
      Object.fromEntries(Object.entries(map).filter(([key]) => !gone(key)));
    return {
      ...cur,
      given: without(cur.given, k => k === gaii),
      had: without(cur.had, k => k === gaii),
      paused: without(cur.paused, k => k === gaii),
      noted: without(cur.noted, k => k.startsWith(days)),
    };
  });
}

/**
 * An agent's list was changed on its own page: the words that were added or taken off are the owner's
 * answer for this agent from here on. Each one the setting names, gave or paused is kept as `had`, so
 * neither the setting nor the operator's switch puts it back or takes it off. The change itself is
 * already stored: a record that cannot be written is logged and does not refuse it.
 */
export async function noteChangedByHand(storage: Storage, gaii: string, before: readonly string[], after: readonly string[]): Promise<void> {
  const moved = [...before.filter(w => !after.includes(w)), ...after.filter(w => !before.includes(w))];
  if (moved.length === 0) return;
  const ownerGhii = ownerGhiiOf(gaii);
  const settled = (cur: StandingRecord): string[] =>
    moved.filter(w => Object.hasOwn(cur.words, w) || (cur.given[gaii] ?? []).includes(w) || (cur.paused[gaii] ?? []).includes(w));
  try {
    if (settled(await readStanding(storage, ownerGhii)).length === 0) return;
    await updateStanding(storage, ownerGhii, (cur) => {
      const words = settled(cur);
      if (words.length === 0) return UNCHANGED;
      return withDone(cur, { [gaii]: { add: [], drop: words, pause: [], forget: [], added: [], alreadyHeld: words } });
    });
  } catch (err) {
    logger.warn(`[ai-standing] ${gaii}: a change on the agent's own page was not noted in the Allow always record: ${(err as Error).message}`);
  }
}

/** changeScopeList for the agent's own page and its siblings (a person's or their agent's change of ONE agent), noted as above. */
export async function changeAgentScopesByHand(
  storage: Storage, gaii: string, listed: readonly string[] | null | undefined, change: (held: readonly string[]) => string[] | null,
): ReturnType<typeof changeScopeList> {
  const written = await changeScopeList(storage, { kind: 'agent', id: gaii }, listed, change);
  if (written) await noteChangedByHand(storage, gaii, written.before, written.after);
  return written;
}

/** The words of the setting that the node lets stand now: a node that turned a class off stops giving it. */
export function standingWordsFor(config: AimeatConfig, rec: StandingRecord): string[] {
  return Object.keys(rec.words).filter(w => mayStand(config, w)).sort();
}

export interface Deps { storage: Storage; config: AimeatConfig }

export class StandingRefused extends Error {
  constructor(public readonly code: string, message: string, public readonly word: string) { super(message); }
}

/** What a sync did: the agents whose list changed, and the ones whose list could not be written. */
export interface SyncResult { changed: string[]; failed: string[] }

export interface SetStandingResult { record: StandingRecord; added: string[]; removed: string[]; agents: string[]; failed: string[] }

/**
 * Replace the owner's "Allow always" words with `wanted`, then bring every agent of the owner in line.
 * A word the node does not let stand is refused before anything is written (StandingRefused); taking a
 * word out is always allowed. `by` is the principal that set it: the account holder in person.
 */
export async function setStandingWords(deps: Deps, ownerGhii: string, wanted: readonly string[], by: string): Promise<SetStandingResult> {
  const want = [...new Set(wanted.map(w => String(w).trim()).filter(Boolean))];
  const cur = await readStanding(deps.storage, ownerGhii);
  for (const w of want) {
    if (cur.words[w]) continue; // kept as it is, even when the node has since turned its class off
    const refusal = standingRefusal(deps.config, w);
    if (refusal) throw new StandingRefused(refusal.code, refusal.message, w);
  }
  const at = new Date().toISOString();
  let added: string[] = [];
  let removed: string[] = [];
  const record = await updateStanding(deps.storage, ownerGhii, (rec) => {
    added = want.filter(w => !rec.words[w]);
    removed = Object.keys(rec.words).filter(w => !want.includes(w));
    if (added.length === 0 && removed.length === 0) return UNCHANGED;
    const words: Record<string, StandingWord> = {};
    for (const w of want) words[w] = rec.words[w] ?? { at, by };
    return { ...rec, words };
  });
  const { changed, failed } = await syncStandingAgents(deps, ownerGhii, 'setting');
  return { record, added, removed, agents: changed, failed };
}

/** What one agent's list and its entries in the record still need. */
interface AgentPlan { add: string[]; drop: string[]; pause: string[]; forget: string[] }

/**
 * `drop`: the words the setting put on the agent and no longer names. `pause`: the ones it still names
 * and the node does not let stand now. A word the owner took off the agent's own page is in `given` and
 * not on the list: it stays in `given`, so nothing puts it back. `add`: after a change of the setting,
 * every word that has not reached the agent; after a change of the node, only the ones that were paused
 * on it, so the operator's switch gives no agent a word it did not have.
 */
function planFor(config: AimeatConfig, rec: StandingRecord, agent: AgentRecord, after: 'setting' | 'node'): AgentPlan {
  // An anchor holds exactly its two words (agent-record/anchor.ts), so to it the setting names none.
  const anchor = isAnchor(agent);
  const stand = anchor ? [] : standingWordsFor(config, rec);
  const [given, had, paused] = [rec.given, rec.had, rec.paused].map(m => m[agent.gaii] ?? []);
  const named = (w: string): boolean => !anchor && !!rec.words[w];
  const held = agent.defaultScopes ?? [];
  return {
    add: (after === 'setting' ? stand : stand.filter(w => paused.includes(w))).filter(w => !given.includes(w) && !had.includes(w)),
    drop: given.filter(w => !named(w)),
    pause: given.filter(w => named(w) && !stand.includes(w) && held.includes(w)),
    // A word that leaves the setting is forgotten as "had", so naming it again reaches the agent again.
    forget: [...had, ...paused].filter(w => !named(w)),
  };
}

/** The record's three lists after one round of plans, as a change on what the record says now. */
function withDone(cur: StandingRecord, done: Record<string, AgentPlan & { added: string[]; alreadyHeld: string[] }>): StandingRecord {
  const next = { ...cur, given: { ...cur.given }, had: { ...cur.had }, paused: { ...cur.paused } };
  const change = (map: Record<string, string[]>, gaii: string, out: string[], into: string[]): void => {
    const list = [...new Set([...(map[gaii] ?? []).filter(w => !out.includes(w)), ...into])];
    if (list.length) map[gaii] = list; else delete map[gaii];
  };
  for (const [gaii, p] of Object.entries(done)) {
    change(next.given, gaii, [...p.drop, ...p.pause], p.added);
    change(next.had, gaii, p.forget, p.alreadyHeld);
    change(next.paused, gaii, [...p.forget, ...p.added, ...p.alreadyHeld], p.pause);
  }
  return next;
}

/** Rounds of one sync: the first does the work, a later one only what another save changed meanwhile. */
const SYNC_ROUNDS = 5;

/**
 * Bring every agent of the owner in line with the setting (planFor). The setting is read again after
 * each round, until nothing is left to do: a save that ran at the same time may have taken out a word
 * this one was just putting on the agents, and that save had found nothing to take. Never throws for
 * one agent: an agent whose list could not be written is logged and named in `failed`, keeps its list,
 * and is tried again at the next change and at the next start (node-switch.ts).
 */
export async function syncStandingAgents(deps: Deps, ownerGhii: string, after: 'setting' | 'node'): Promise<SyncResult> {
  const changed = new Set<string>();
  const failed = new Set<string>();
  for (let round = 0; round < SYNC_ROUNDS; round++) {
    if (!await syncRound(deps, ownerGhii, after, changed, failed)) return { changed: [...changed], failed: [...failed] };
  }
  logger.warn(`[ai-standing] ${ownerGhii}: the setting kept changing while the agents were brought in line; the next change or start goes on`);
  return { changed: [...changed], failed: [...failed] };
}

/** One round over the owner's agents; false when no agent needed anything. */
async function syncRound(deps: Deps, ownerGhii: string, after: 'setting' | 'node', changed: Set<string>, failed: Set<string>): Promise<boolean> {
  const { storage, config } = deps;
  const rec = await readStanding(storage, ownerGhii);
  // Not loadOwnerAgents: it answers one list per request, and a later round needs the lists as they are.
  const agents = await storage.getAgentsByOwner(localAccountName(ownerGhii));
  const done: Parameters<typeof withDone>[1] = {};
  for (const agent of agents) {
    const plan = planFor(config, rec, agent, after);
    const { add } = plan;
    const take = [...plan.drop, ...plan.pause];
    if (failed.has(agent.gaii) || (add.length === 0 && take.length === 0 && plan.forget.length === 0)) continue;
    // An agent an operator service made: the setting never gives it a word and never takes one; its
    // entry is the only source of the entry's words (services/operator-services, S7).
    if (await isOperatorServiceAgent(storage, config, agent.gaii)) continue;
    try {
      // Read from the list the write is made on: a word the agent holds already is "had", not given.
      let added: string[] = [];
      let alreadyHeld: string[] = [];
      const written = await changeScopeList(storage, { kind: 'agent', id: agent.gaii }, agent.defaultScopes ?? [], (held) => {
        const next = held.filter(w => !take.includes(w));
        added = add.filter(w => !scopeIsCovered(held, w));
        alreadyHeld = add.filter(w => scopeIsCovered(held, w));
        for (const w of added) if (!scopeIsCovered(next, w)) next.push(w);
        return next.length === held.length && next.every((w, i) => w === held[i]) ? null : next;
      });
      done[agent.gaii] = { ...plan, added, alreadyHeld };
      if (written) {
        changed.add(agent.gaii);
        emitToolListChanged(agent.gaii);
        nodeContext().tunnel?.notifyScopesChanged(agent.gaii);
      }
    } catch (err) {
      failed.add(agent.gaii);
      logger.warn(`[ai-standing] ${agent.gaii}: the Allow always scopes could not be written; the next change and the next start try again: ${(err as Error).message}`);
    }
  }
  if (Object.keys(done).length === 0) return false;
  await updateStanding(storage, ownerGhii, cur => withDone(cur, done));
  return true;
}

/**
 * `held` with the owner's "Allow always" words added, for a door that approves a new agent
 * (place-agent-scopes.ts applyPlaceDefault calls it for every such door). `within`: the scopes of the
 * agent that approves this one; only the words that list covers are added, as for the store place's
 * default. The words added are remembered as given, so taking them out of the setting takes them off,
 * and are the ones the setting names in that same write: one the owner takes out meanwhile is not
 * given. A word the node does not let stand now is remembered as paused. A record that cannot be read
 * or written leaves `held` as it is.
 *
 * An agent that is approved AGAIN keeps what it had: a word that reached it before stays when the agent
 * held it until now, also when the new request left it out, and stays off when it was off. One that was
 * off and is in the approved list is the owner's own answer for this agent (`had`).
 */
export async function withStandingWords(
  storage: Storage, config: AimeatConfig, gaii: string, held: readonly string[], within?: readonly string[],
): Promise<string[]> {
  const ownerGhii = ownerGhiiOf(gaii);
  try {
    if (Object.keys((await readStanding(storage, ownerGhii)).words).length === 0) return [...held];
    const before = (await storage.getAgent(gaii))?.defaultScopes ?? null; // null: a new agent
    let added: string[] = [];
    let kept: string[] = [];
    await updateStanding(storage, ownerGhii, (cur) => {
      const [given, had] = [cur.given, cur.had].map(m => (before && m[gaii]) || []);
      const reached = (w: string): boolean => given.includes(w) || had.includes(w);
      const heldBefore = (w: string): boolean => !!before && scopeIsCovered(before, w);
      const approved = (w: string): boolean => scopeIsCovered(held, w);
      const named = Object.keys(cur.words).sort().filter(w => !within || scopeIsCovered(within, w));
      const stand = named.filter(w => mayStand(config, w));
      added = stand.filter(w => !reached(w) && !approved(w));
      kept = stand.filter(w => reached(w) && !approved(w) && heldBefore(w));
      const drop = stand.filter(w => given.includes(w) && approved(w) && !heldBefore(w));
      const alreadyHeld = [...stand.filter(w => !reached(w) && approved(w)), ...drop];
      const pause = named.filter(w => !stand.includes(w) && !reached(w) && !approved(w));
      if (added.length + alreadyHeld.length + pause.length === 0) return UNCHANGED;
      return withDone(cur, { [gaii]: { add: [], drop, forget: [], pause, added, alreadyHeld } });
    });
    return [...held, ...added, ...kept];
  } catch (err) {
    logger.warn(`[ai-standing] ${gaii}: the Allow always scopes were not given at approval: ${(err as Error).message}`);
    return [...held];
  }
}
