/**
 * @file src/services/settlement/ceiling.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many morsels a federation peer's signed settlements may credit on this node in one
 *   UTC day (the developer's ruling 3 of 2026-10-31, secaudit2026oct31w2 round 10, W2-4).
 *
 *   WHAT IT BOUNDS. POST /v1/federation/settle credits morsels that no balance on this node paid: they
 *   are added from nothing, like an operator's mint or a sold pacing pack (services/morsel/mint-ceiling.ts).
 *   Those two share the node's daily ceiling, AIMEAT_MAX_OPERATOR_MINT_PER_DAY; a peer's settlement had
 *   no bound at all. Now:
 *     - a peer on the node's setting (the default): its settlement fits in what is left today of the
 *       node's daily ceiling, counting mints, pack sales and every peer's settlements together. The
 *       operator's mint and a pack sale do not count settlements, so a peer never takes their room.
 *     - a peer the operator gave its own ceiling: its own settlements today, at most that many.
 *     - a peer the operator gave no limit ('none'): as before this change.
 *   The setting is a record in the system namespace `federation-settlement` (`ceiling.<nodeId>`), set
 *   through the peer policy: PUT /v1/federation/peers/:nodeId (settlement_ceiling), PUT
 *   /v1/federation/peers/:nodeId/settlement-ceiling, aimeat_admin_federation_settlement_ceiling_set and
 *   its CLI twin, and the Federation page.
 *
 *   NOTHING LOST SILENTLY. A settlement the ceiling refuses is answered 429 QUOTA_EXCEEDED with the
 *   reason, so the sending operator reads it, and recorded here: one record per peer and day
 *   (`refused.<nodeId>.<day>`, the last 50 refused settlements and the day's totals), one Security
 *   page incident per peer and day that carries the totals, and one notice to every operator on the
 *   first refusal of the day. Nothing is credited, and the tracking code stays unused, so the sending
 *   node may send it again once the operator raised the ceiling.
 * @structure NS_SETTLEMENT · SettlementCeilingSetting · parseSettlementCeiling · peerSettlementCeiling ·
 *   setPeerSettlementCeiling · withSettlementRoom · keepRoom · sentNow · settlementRoom · recordRefusedSettlement · forgetPeerSettlementCeiling
 * @usage const room = await settlementRoom(config, storage, from_node, amount);
 *        if (!room.ok) { await recordRefusedSettlement(config, storage, {...}); refuse(429); }
 * @version-history
 *   2027-01-02 — The one-at-a-time section and the deliveries on their way hold for the whole node, not for one process
 *     (Core 2027-01 FED-52): a lock in the shared table, and a record for each delivery.
 *   2026-12-23 — keepRoom and sentNow: a delivery keeps its room while the requester's server is asked, outside the
 *     one-at-a-time section, so one slow server does not hold the others' (security review portion 47).
 *   2026-12-23 — What a peer wrote in a refused settlement is cut to a fixed length and quoted as that node's text
 *     (security review portion 43, F-707d1268a3).
 *   2026-12-16 — The room also counts the morsels this server lent today to another server's people for forwarded
 *     calls (federation-record/use-counter.ts, federation phase A.2).
 *   2026-12-15 — withSettlementRoom also holds a request's daily-limit read and escrow hold (change-prover run of phase 5.4).
 *   2026-12-15 — withSettlementRoom: one section, in this process, for every reader of the room and writer of
 *     what another server adds, the settlement route and the delivery of work alike (change-prover, phase 5.3).
 *   2026-12-15 — The ceiling counts federation_work_earned beside federation_settlement (PEER_ADDED_TYPES): the toll
 *     a provider here is credited for work another server asked for (federation phase 5.3).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.0 — 2026-10-31 — Initial (secaudit2026oct31w2 round 10, W2-4,
 *     federation-settlements.ts:settle:peer-credit-not-bound-to-obligation).
 */
import { randomInt } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { takeLock } from '../ephemeral-claims.js';
import { DAILY_ADDED_TYPES } from '../morsel/mint-ceiling.js';
import { useInToday } from '../federation-record/use-counter.js';
import { peerText } from '../federation-record/settle-code.js';
import { recordSecurityIncident, findSecurityIncident, saveSecurityIncident, type SecurityIncidentValue } from '../security-incident.js';
import { notify } from '../notify.js';
import { listOperatorGhiis } from '../operators.js';
import { logger } from '../../utils/logger.js';

/**
 * What another server adds to balances here from nothing: its settlements, and the toll this server credits
 * a provider for work that server asked for, until the two settle (federation phase 5.3).
 */
export const PEER_ADDED_TYPES = ['federation_settlement', 'federation_work_earned'] as const;

/** The section's lock between the node's processes: how long it stands when its process stopped, and how long the next one waits. */
const SECTION = { standMs: 15_000, waitMs: 20_000, renew: true };

// process-local: nothing breaks: the queue keeps this process's callers in order, and the lock each one takes in its turn holds the section between the processes.
let ceilingQueue: Promise<unknown> = Promise.resolve();
/**
 * Run `fn`, which reads the ceiling's room and writes what another server adds, one at a time on the
 * node, whichever process runs it: a settlement (routes/federation-settlements.ts), a delivery of work
 * another server asked for (services/work/lifecycle.ts), a request for work from another server, which
 * reads the person's daily limit and writes the hold (federation/work/requester.ts), and the hold of a
 * forwarded call at home and where it runs (federation/member-act/pacing.ts) wait for each other, so two
 * that arrive together cannot both take the last of the room. Call it outside a storage transaction: the
 * next one reads what this one committed. Throws, with nothing run, when the section stayed taken;
 * `must` runs `fn` then too, for a write whose room is kept already (keepRoom) and which has to be made.
 */
export function withSettlementRoom<T>(fn: () => Promise<T>, how?: 'must'): Promise<T> {
  const section = async (): Promise<T> => {
    const lock = await takeLock('federation-settlement-room', 'node', SECTION);
    if (!lock && how !== 'must') throw new Error('Other morsels move between this server and others right now, so these did not. Try again in a moment.');
    try {
      return await fn();
    } finally {
      // What `fn` did stands. A lock that could not be released ends by itself (SECTION.standMs).
      if (lock) await lock.release().catch((err: unknown) => logger.warn('settlement ceiling: the section was not released and ends by itself', { error: String(err) }));
    }
  };
  const run = ceilingQueue.then(section, section);
  // The caller gets the error from `run`; the queue only has to go on to the next one.
  ceilingQueue = run.then(() => undefined, (err: unknown) => {
    logger.warn('settlement ceiling: a call failed inside the one-at-a-time section; the next one goes on', { error: String(err) });
  });
  return run;
}

/** The system namespace of the per-peer ceilings, the refused-settlement records and the deliveries on their way. */
export const NS_SETTLEMENT = 'federation-settlement';

/** A delivery on its way: one record per work item, `sending.<tracking code>`, deleted when it ends. */
interface Sending { nodeId: string; amount: number; at: string }
const SENDING = 'sending.';
/**
 * How long a delivery on its way counts. Its server answers in far less (federation/work/wire.ts), so an
 * older record is one of a process that stopped, and the next delivery of the same work replaces it.
 */
const SENDING_MS = 5 * 60_000;
const onItsWay = (s: Sending | undefined): s is Sending => !!s && Date.now() - Date.parse(s.at) < SENDING_MS;

/**
 * Keep `amount` of the room for work `trackingCode` while its requester's server is asked: every reader
 * of the room counts it (settlementRoom, sentNow), in every process, so the section need not be held while
 * a network answer is awaited, and a server that is slow holds back its own deliveries only (security
 * review portion 47). Call inside withSettlementRoom, after the room was read. Null when the same work is
 * being sent already; otherwise the function that gives the room back, called in the section that writes
 * the credit, or when none is written.
 */
export async function keepRoom(storage: Storage, trackingCode: string, nodeId: string, amount: number): Promise<(() => Promise<void>) | null> {
  const key = `${SENDING}${trackingCode}`;
  const at = new Date(Date.now()).toISOString();
  const before = await storage.getMemory(NS_SETTLEMENT, key);
  if (onItsWay(before?.value as Sending | undefined)) return null;
  // A start of its own, so that giving an earlier room back does not match this record (record-cas.ts firstVersion).
  const version = before ? before.version + 1 : randomInt(1, 1_000_000_000);
  const record = {
    key, ownerGaii: NS_SETTLEMENT, value: { nodeId, amount, at } satisfies Sending, visibility: 'private' as const,
    tags: ['federation-sending'], ttlHours: 1, version, createdAt: at, updatedAt: at,
  };
  const kept = before ? await storage.setMemoryIfVersion(record, before.version) : await storage.createMemoryIfAbsent(record);
  if (!kept) return null;
  let given = false;
  return async () => {
    if (given) return;
    given = true;
    try {
      await storage.deleteMemoryIfVersion(NS_SETTLEMENT, key, version);
    } catch (err) {
      // The delivery is over either way; the record stops counting after SENDING_MS.
      logger.warn('settlement ceiling: the room a delivery kept could not be given back yet', { tracking_code: trackingCode, error: String(err) });
    }
  };
}
/** Morsels of deliveries on their way now, for `nodeId`, or for every other server. */
export async function sentNow(storage: Storage, nodeId?: string): Promise<number> {
  let sum = 0;
  for (const rec of await storage.listMemory(NS_SETTLEMENT, { prefix: SENDING })) {
    const s = rec.value as Sending | undefined;
    if (onItsWay(s) && (!nodeId || s.nodeId === nodeId)) sum += s.amount;
  }
  return sum;
}

/** A peer's own setting: a whole number of morsels a day, 'none' for no limit, or null for the node's. */
export type SettlementCeilingSetting = number | 'none' | null;

const ceilingKey = (nodeId: string): string => `ceiling.${nodeId}`;
const refusedKey = (nodeId: string, day: string): string => `refused.${nodeId}.${day}`;
const FEDERATION_PAGE = '/v1/admin?tab=federation';
/** Refused settlements kept by value in one peer's record for one day; the totals count them all. */
const KEEP_ITEMS = 50;
/** Peers a day that get a Security page incident and a notice; beyond it the refusal is recorded and logged. */
const INCIDENT_PEERS_PER_DAY = 50;
/** The largest ceiling the setting takes: a number no ledger reaches, below what a JS number keeps exact. */
const MAX_CEILING = 1_000_000_000_000;

export const SETTLEMENT_REFUSED_TYPE = 'federation_settlement_refused';

/** The UTC day of a moment, as YYYY-MM-DD, and the moment it began. */
function utcDay(now: Date = new Date()): { day: string; since: string } {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  return { day: start.toISOString().slice(0, 10), since: start.toISOString() };
}

/** Read the words a caller sends: a positive whole number (or its digits), 'none', or 'node' / null. */
export function parseSettlementCeiling(raw: unknown):
  | { ok: true; value: SettlementCeilingSetting }
  | { ok: false; message: string } {
  if (raw === null || raw === 'node') return { ok: true, value: null };
  if (raw === 'none') return { ok: true, value: 'none' };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (Number.isInteger(n) && n >= 1 && n <= MAX_CEILING) return { ok: true, value: n };
  return {
    ok: false,
    message: 'settlement_ceiling is a whole number of morsels a day (at least 1), "none" for no limit, or "node" to follow this node\'s daily ceiling. To stop a peer settling at all, turn allow_settlement off.',
  };
}

/** The peer's own setting, or null when it follows the node. */
export async function peerSettlementCeiling(storage: Storage, nodeId: string): Promise<SettlementCeilingSetting> {
  const rec = await storage.getMemory(NS_SETTLEMENT, ceilingKey(nodeId));
  const v = (rec?.value as { ceiling?: unknown } | undefined)?.ceiling;
  if (v === 'none') return 'none';
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null;
}

/** Morsels the peer's settlements credited since the start of the UTC day. */
async function creditedTodayBy(storage: Storage, nodeId: string): Promise<number> {
  return await storage.sumTransactionsSince(PEER_ADDED_TYPES, utcDay().since, nodeId) + await useInToday(storage, nodeId);
}

/** One peer's ceiling as the peer list, the route and the tool show it. */
export interface PeerSettlementCeilingView {
  /** The operator's setting for this peer: a number, 'none', or null for the node's. */
  setting: SettlementCeilingSetting;
  /** The ceiling that applies, in morsels a day; null when there is no limit. */
  daily_limit: number | null;
  /** 'peer' when the peer has its own number, 'node' when it shares the node's, 'none' for no limit. */
  counts_against: 'peer' | 'node' | 'none';
  /** What this peer's settlements credited since the start of the UTC day. */
  credited_today: number;
}

export async function peerSettlementCeilingView(config: Pick<AimeatConfig, 'maxOperatorMintPerDay'>, storage: Storage, nodeId: string): Promise<PeerSettlementCeilingView> {
  const setting = await peerSettlementCeiling(storage, nodeId);
  return {
    setting,
    daily_limit: setting === 'none' ? null : typeof setting === 'number' ? setting : config.maxOperatorMintPerDay,
    counts_against: setting === 'none' ? 'none' : typeof setting === 'number' ? 'peer' : 'node',
    credited_today: await creditedTodayBy(storage, nodeId),
  };
}

/** What this module needs of a peer: its node id. Not services/federation.ts PeerInfo, which would
 *  close an import cycle through peer-origin.ts. */
interface PeerRef { nodeId: string }

export type SetPeerSettlementCeilingResult =
  | { ok: true; peer: PeerRef; view: PeerSettlementCeilingView }
  | { ok: false; status: number; code: 'INVALID_INPUT' | 'NOT_FOUND'; message: string };

/**
 * The one implementation behind PUT /v1/federation/peers/:nodeId/settlement-ceiling,
 * settlement_ceiling on PUT /v1/federation/peers/:nodeId and
 * aimeat_admin_federation_settlement_ceiling_set. Refuses before it writes.
 */
export async function setPeerSettlementCeiling(
  config: Pick<AimeatConfig, 'maxOperatorMintPerDay'>,
  storage: Storage,
  peers: ReadonlyMap<string, PeerRef>,
  nodeId: string,
  raw: unknown,
  by: string,
): Promise<SetPeerSettlementCeilingResult> {
  const parsed = parseSettlementCeiling(raw);
  if (!parsed.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: parsed.message };
  const peer = peers.get(nodeId) ?? [...peers.values()].find(p => p.nodeId === nodeId);
  if (!peer) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Peer not found: ${nodeId}` };
  await writePeerSettlementCeiling(storage, peer.nodeId, parsed.value, by);
  return { ok: true, peer, view: await peerSettlementCeilingView(config, storage, peer.nodeId) };
}

/** Store a parsed setting: null removes the peer's own record, so it follows the node again. */
export async function writePeerSettlementCeiling(storage: Storage, nodeId: string, value: SettlementCeilingSetting, by: string): Promise<void> {
  if (value === null) { await storage.deleteMemory(NS_SETTLEMENT, ceilingKey(nodeId)); return; }
  const now = new Date().toISOString();
  const existing = await storage.getMemory(NS_SETTLEMENT, ceilingKey(nodeId));
  await storage.setMemory({
    key: ceilingKey(nodeId), ownerGaii: NS_SETTLEMENT,
    value: { nodeId, ceiling: value, set_by: by, set_at: now },
    visibility: 'private', tags: ['federation-settlement-ceiling'], ttlHours: null,
    version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
  });
}

/** A removed peer's ceiling goes with it, so a node that peers again under the id starts on the node's. */
export async function forgetPeerSettlementCeiling(storage: Storage, nodeId: string): Promise<void> {
  await storage.deleteMemory(NS_SETTLEMENT, ceilingKey(nodeId));
}

export type SettlementRoom =
  | { ok: true }
  | { ok: false; limit: number; used: number; countsAgainst: 'peer' | 'node' };

/**
 * Whether a settlement of `amount` from `nodeId` fits today. Asked after the signature, the timestamp
 * and the replay checks and before the credit, inside the route's one-at-a-time section.
 */
export async function settlementRoom(
  config: Pick<AimeatConfig, 'maxOperatorMintPerDay'>,
  storage: Storage,
  nodeId: string,
  amount: number,
): Promise<SettlementRoom> {
  const setting = await peerSettlementCeiling(storage, nodeId);
  if (setting === 'none') return { ok: true };
  const { since } = utcDay();
  if (typeof setting === 'number') {
    // What forwarded calls of that server's people used here today counts too (phase A.2).
    const used = await sentNow(storage, nodeId) + await storage.sumTransactionsSince(PEER_ADDED_TYPES, since, nodeId) + await useInToday(storage, nodeId);
    return used + amount > setting ? { ok: false, limit: setting, used, countsAgainst: 'peer' } : { ok: true };
  }
  const used = await sentNow(storage) + await storage.sumTransactionsSince([...DAILY_ADDED_TYPES, ...PEER_ADDED_TYPES], since) + await useInToday(storage);
  const limit = config.maxOperatorMintPerDay;
  return used + amount > limit ? { ok: false, limit, used, countsAgainst: 'node' } : { ok: true };
}

/** The words of a 429 for the sending node. */
export function settlementRefusalMessage(room: Extract<SettlementRoom, { ok: false }>, amount: number): string {
  const whose = room.countsAgainst === 'peer' ? 'the daily ceiling this node set for your node' : 'this node\'s daily ceiling on morsels added from nothing';
  return `This settlement of ${amount} morsels would pass ${whose} (${room.limit} morsels; ${room.used} already added today). Nothing was credited and the tracking code is still unused. This node's operator was told and can raise the ceiling for your node; send it again after that, or after midnight UTC.`;
}

export interface RefusedSettlement {
  fromNode: string;
  gaii: string;
  amount: number;
  trackingCode: string;
  reason?: string;
  room: Extract<SettlementRoom, { ok: false }>;
}

interface SettlementRefusals {
  nodeId: string;
  day: string;
  refusedSettlements: number;
  refusedMorsels: number;
  incident: string | null;
  items: Array<{ gaii: string; amount: number; tracking_code: string; reason: string | null; at: string }>;
}

/**
 * Record a refused settlement: the peer's record for the day, the Security page incident (one per peer
 * and day, its totals brought up to date), and on the day's first refusal a notice to every operator.
 * Never throws: the refusal has been decided, and recording it must not turn it into a 500.
 */
export async function recordRefusedSettlement(config: AimeatConfig, storage: Storage, r: RefusedSettlement): Promise<void> {
  try {
    const { day } = utcDay();
    const key = refusedKey(r.fromNode, day);
    const now = new Date().toISOString();
    // What the peer wrote, cut to a fixed length: it is read on the Security page and kept 90 days.
    const item = { gaii: peerText(r.gaii), amount: r.amount, tracking_code: peerText(r.trackingCode), reason: r.reason === undefined ? null : peerText(r.reason, 500), at: now };
    const fresh: SettlementRefusals = { nodeId: r.fromNode, day, refusedSettlements: 1, refusedMorsels: r.amount, incident: null, items: [item] };
    const base = {
      key, ownerGaii: NS_SETTLEMENT, visibility: 'private' as const, tags: ['federation-settlement-refused'],
      ttlHours: 24 * 90, createdAt: now, updatedAt: now,
    };
    // The day's first refusal claims the record; a later one updates it on its version.
    let value: SettlementRefusals;
    let first = false;
    const claimed = await storage.createMemoryIfAbsent({ ...base, value: fresh, version: 1 });
    if (claimed) {
      value = fresh; first = true;
    } else {
      const existing = await storage.getMemory(NS_SETTLEMENT, key);
      const prev = existing?.value as SettlementRefusals | undefined;
      if (!existing || !prev) {
        value = fresh; first = true;
        await storage.setMemory({ ...base, value, version: 1 });
      } else {
        value = {
          ...prev, refusedSettlements: prev.refusedSettlements + 1, refusedMorsels: prev.refusedMorsels + r.amount,
          items: [...prev.items, item].slice(-KEEP_ITEMS),
        };
        const next = { ...base, createdAt: existing.createdAt, value, version: existing.version + 1 };
        const wrote = await storage.setMemoryIfVersion(next, existing.version);
        // Two refusals at the same moment: the one that lost is still in the log line below.
        if (!wrote) logger.warn('A refused settlement was counted by a concurrent write first', { ...item, from: r.fromNode });
      }
    }
    logger.warn('Federation settlement refused by the daily ceiling', { from: r.fromNode, ...item, limit: r.room.limit, used: r.room.used, counts_against: r.room.countsAgainst });

    const params = {
      node: r.fromNode, day, count: String(value.refusedSettlements), morsels: String(value.refusedMorsels),
      limit: String(r.room.limit), used: String(r.room.used),
    };
    const detail = `Node ${r.fromNode} sent ${value.refusedSettlements} settlement(s) on ${day} (${value.refusedMorsels} morsels in all) that this node refused: `
      + `each would have passed ${r.room.countsAgainst === 'peer' ? 'the ceiling set for that node' : 'the node\'s daily ceiling on morsels added from nothing'} `
      + `(${r.room.limit} morsels a day). Nothing was credited; the latest was ${r.amount} morsels. ${r.fromNode} wrote: for "${item.gaii}", tracking code "${item.tracking_code}". `
      + `If you trust that node, raise its ceiling (PUT /v1/federation/peers/${r.fromNode}/settlement-ceiling, aimeat_admin_federation_settlement_ceiling_set); its operator can then send the settlements again.`;

    if (value.incident) {
      const rec = await findSecurityIncident(storage, config, value.incident);
      if (rec) await saveSecurityIncident(storage, rec, { ...(rec.value as SecurityIncidentValue), detail, params });
      return;
    }
    if (!first) return;
    const today = await storage.listMemory(NS_SETTLEMENT, { prefix: 'refused.' });
    if (today.filter(x => (x.value as SettlementRefusals | undefined)?.day === day).length > INCIDENT_PEERS_PER_DAY) return;
    const out = await recordSecurityIncident(storage, config, {
      type: 'federation_settlement', code: 'SETTLEMENT_CEILING', actorGhii: r.fromNode, actorName: r.fromNode,
      detail, source: 'federation-settle', params,
    });
    if (out.recorded) {
      const latest = await storage.getMemory(NS_SETTLEMENT, key);
      const v = latest?.value as SettlementRefusals | undefined;
      if (latest && v) {
        const next = { ...base, createdAt: latest.createdAt, value: { ...v, incident: out.id }, version: latest.version + 1 };
        await storage.setMemoryIfVersion(next, latest.version);
      }
    }
    const vars = { node: r.fromNode, amount: r.amount, limit: r.room.limit };
    const title = `A settlement from ${r.fromNode} was refused`;
    const body = `It would have added ${r.amount} morsels, past the daily ceiling of ${r.room.limit}. Nothing was credited. If you trust this node, raise its ceiling on the Federation page; its operator can then send it again.`;
    for (const ghii of await listOperatorGhiis(storage, config)) {
      await notify(storage, ghii, {
        type: SETTLEMENT_REFUSED_TYPE, title, body, link: FEDERATION_PAGE,
        actions: [{ id: 'open', label: 'Open the Federation page', kind: 'navigate', link: FEDERATION_PAGE, i18n: { key: `${SETTLEMENT_REFUSED_TYPE}.open` } }],
        i18n: { key: SETTLEMENT_REFUSED_TYPE, vars },
      });
    }
  } catch (err) {
    logger.warn('recordRefusedSettlement: the record and the notice are best-effort; the refusal stands', { error: String(err), from: r.fromNode });
  }
}
