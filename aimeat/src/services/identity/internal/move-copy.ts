/**
 * @file src/services/identity/internal/move-copy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The copy of a home move, on the NEW home (move-new.ts): the person's memory records and
 *   files, and their agents', taken from the old home a page at a time, and the word to the old home
 *   when all of it arrived.
 *
 *   ONE COPY AT A TIME, AND IT GOES ON AFTER A RESTART. The person's move record holds when the copy last
 *   said that it runs (`copy_at`). A second confirmed message, the round here (resumeCopies) and the
 *   round of the old home start a copy only when the one before stopped with an error or said nothing
 *   for COPY_STALE_MS. Until 2026-12-24 only an error started it again, so a restart of the node in the
 *   middle left the move unfinished for good. What arrived is noted before the old home is told
 *   (`copied`), so a lost answer repeats the word and not the pages.
 *
 *   A record passes the rules of a write by hand (moved-record.ts), and a workflow or a data product is
 *   saved through its own service, last (moved-made.ts). What this node does not take is
 *   named to the old home, which keeps it, and to the person (`not_moved`).
 * @structure agentsMovedHere(log, ghii) · startCopy(deps, move, pairs) · resumeCopies(deps)
 * @usage void startCopy(deps, move, agentsMovedHere(log, move.ghii));
 * @version-history
 *   2026-12-28 — The bound on the pages counts from the account's own memory quota when the operator gave
 *     it a larger one (security review portion 87).
 *   2026-12-26 — The room of a moved record is asked with its key (services/quota/room.ts).
 *   2026-12-25 — A file held here already is named as such, and the record says what the old home keeps
 *     (security review, decisions of portions 53 and 54).
 *   2026-12-25 — The person's membership map is merged by node: a node that sent its list during the copy
 *     kept the whole map of the old home out.
 *   2026-12-25 — The copy stops when the account here was erased, and takes back what it wrote after that
 *     (security review portion 53, change-prover).
 *   v1.0.0 — 2026-12-24 — Moved out of move-new.ts; one copy at a time, resumed after a restart, with an end
 *     to its pages and the write rules on every record (security review portion 53).
 */
import { isDeepStrictEqual } from 'node:util';
import type { MemoryRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { UNCHANGED } from '../../record-cas.js';
import { memoryCeilings } from '../../memory/ceilings.js';
import { memoryRoom, writeInRoom } from '../../quota/room.js';
import { contentRiskAfterWrite } from '../../content/risk-intake.js';
import { ONBOARDING_KEYS } from '../../onboarding/markers.js';
import { mergeMovedMemberships } from '../../federation/member-act/memberships.js';
import { MEMBERSHIPS_KEY } from '../../member-account/memberships.js';
import type { PersonLog, PersonLogEntry } from '../../identity-record/person-log.js';
import { storedHomeLog } from '../../identity-record/person-store.js';
import { COPY_STALE_MS, KEPT_BACK_MAX, NOT_MOVED_SHOWN, MoveStoppedError, assertMoving, getMoveIn, listMoveIns, putMoveIn, type KeptBack, type MoveDeps, type MoveIn, type NotMoved, type PeerTold } from '../../identity-record/move-store.js';
import { sendMove } from '../../identity-record/move-wire.js';
import { pageBudget, pullFiles, quotaForMove, staysOf } from './move-files.js';
import { movedRecordFields, movedRecordRefusal } from './moved-record.js';
import { isMadeByPerson, takeMade, type MadeThing } from './moved-made.js';
import { leftFrom } from '../../identity-record/move-left.js';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A node's marks of how an account began. Both accounts have them, so the one held here is no news to the person. */
const ONBOARDING_MARKERS: readonly string[] = Object.values(ONBOARDING_KEYS);

/** An agent's identifier at the old home and here. */
export interface AgentMove { from: string; to: string }

/**
 * The agents the last entry of a verified log moves to `ghii`, the person's address here. The log is what
 * the person's home signed, so an agent the message names and the entry does not is no agent of the
 * move; and an entry's agent that is not of this person here names nobody of theirs.
 */
export function agentsMovedHere(log: PersonLog, ghii: string): AgentMove[] {
  const entry = JSON.parse(log.entries[log.entries.length - 1]!.text) as PersonLogEntry & { agents?: AgentMove[] };
  return (Array.isArray(entry.agents) ? entry.agents : []).filter(a => a && typeof a.from === 'string' && typeof a.to === 'string'
    && a.to.indexOf('#') > 0 && a.to.slice(a.to.indexOf('#') + 1) === ghii);
}

/** Take the copy for this process: nobody runs it, or the one that did stopped. Null when it runs. */
async function claimCopy(deps: MoveDeps, move: MoveIn): Promise<MoveIn | null> {
  const got: { mine: MoveIn | null } = { mine: null };
  await putMoveIn(deps.storage, move.person_id, cur => {
    got.mine = null;
    if (!cur || cur.request_id !== move.request_id || cur.state !== 'moving') return UNCHANGED;
    if (cur.copy_at && !cur.error && Date.now() - Date.parse(cur.copy_at) < COPY_STALE_MS) return UNCHANGED;
    const next: MoveIn = { ...cur, copy_at: new Date().toISOString() };
    delete next.error;
    got.mine = next;
    return next;
  });
  return got.mine;
}

/** A copy that stopped: said on the person's record, so the next round starts it again. */
async function copyFailed(deps: MoveDeps, move: MoveIn, err: unknown): Promise<void> {
  logger.warn('Taking the moved records failed', { person: move.ghii, error: (err as Error).message });
  try {
    await putMoveIn(deps.storage, move.person_id, cur => (cur && cur.request_id === move.request_id && cur.state === 'moving' ? { ...cur, error: (err as Error).message } : UNCHANGED));
  } catch (e) {
    logger.warn('The stopped copy could not be noted', { person: move.ghii, error: (e as Error).message });
  }
}

/** Run the copy unless one runs already, to its end: every page, then the word to the old home. Never throws. */
export async function startCopy(deps: MoveDeps, move: MoveIn, pairs: AgentMove[]): Promise<void> {
  try {
    const mine = await claimCopy(deps, move);
    if (!mine) return;
    await tellArrived(deps, mine.copied ? mine : await pullAll(deps, mine, pairs));
  } catch (err) {
    // Nobody's move any more: there is no record to note it on, and the log does not name the person.
    if (err instanceof MoveStoppedError) logger.info('The copy of a home move stopped', { why: err.message });
    else await copyFailed(deps, move, err);
  }
}

/** The round: a copy that stopped, with an error or with its process, goes on. */
export async function resumeCopies(deps: MoveDeps): Promise<void> {
  for (const m of await listMoveIns(deps.storage)) {
    if (m.state !== 'moving' || m.by_key) continue;
    const log = await storedHomeLog(deps.storage, m.ghii);
    if (log?.id === m.person_id) await startCopy(deps, m, agentsMovedHere(log, m.ghii));
  }
}

const peerOf = (deps: MoveDeps, move: MoveIn): PeerInfo => {
  const peer = deps.peers.get(move.from.node_id);
  if (!peer) throw new Error(`${move.from.node_id} is no peer of this node`);
  return peer;
};

/** Every page of records and files, then what arrived on the person's record. */
async function pullAll(deps: MoveDeps, move: MoveIn, pairs: AgentMove[]): Promise<MoveIn> {
  const peer = peerOf(deps, move);
  const ownerOf = new Map<string, string>([[move.from.ghii, move.ghii], ...pairs.map(a => [a.from, a.to] as [string, string])]);
  let said = Date.now();
  // Said on the record every half minute, so another process sees that this copy runs.
  const running = async (): Promise<void> => {
    if (Date.now() - said < 30_000) return;
    said = Date.now();
    await putMoveIn(deps.storage, move.person_id, cur => (cur && cur.request_id === move.request_id ? { ...cur, copy_at: new Date().toISOString() } : UNCHANGED));
  };
  const budget = pageBudget(ownerOf.size, await quotaForMove(deps, move, 'memoryQuotaMb'));
  const notMoved: NotMoved[] = [];
  const stays: NotMoved[] = [];
  const made: MadeThing[] = [];
  let records = 0;
  let cursor: { source: number; after: string | null } | null = { source: 0, after: null };
  while (cursor) {
    budget.ask(cursor);
    await running();
    const page = await sendMove(deps, peer, 'move-records', { request_id: move.request_id, person_id: move.person_id, source: cursor.source, after: cursor.after });
    if (!page.ok) throw new Error(`${page.code}: ${page.message}`);
    // The account can be erased while a page is on its way.
    await assertMoving(deps.storage, move);
    budget.took(page.data);
    stays.push(...staysOf(page.data));
    for (const r of (Array.isArray(page.data.records) ? page.data.records : []) as Array<Record<string, unknown>>) {
      const from = str(r.owner);
      const key = str(r.key);
      if (!key) continue;
      if (from === move.from.ghii && isMadeByPerson(key)) { made.push({ owner: from, key, value: r.value ?? null }); continue; }
      const why = ownerOf.has(from) ? await takeRecord(deps, move, ownerOf.get(from)!, { ...r, key, value: r.value ?? null }) : 'refused';
      if (why) notMoved.push({ owner: from, key, kind: 'record', why });
      else records++;
    }
    cursor = (page.data.next as { source: number; after: string | null } | null) ?? null;
  }
  const files = await pullFiles(deps, peer, move, ownerOf, running);
  notMoved.push(...files.keptBack);
  // After the records and the files, which a definition names.
  await assertMoving(deps.storage, move);
  const defs = await takeMade(deps, move.ghii, made, takeBack => assertMoving(deps.storage, move, takeBack));
  notMoved.push(...defs.notMoved);
  records += defs.taken;
  const agents = (await Promise.all(pairs.map(a => deps.storage.getAgent(a.to)))).filter(Boolean).length;
  const counts = {
    records, files: files.files, agents, morsels: (await deps.storage.getGHII(move.ghii))?.morselBalance ?? 0,
    refused: notMoved.filter(n => n.why === 'refused').length,
  };
  const kept: KeptBack[] = notMoved.slice(0, KEPT_BACK_MAX).map(({ owner, key, kind }) => ({ owner, key, kind }));
  await assertMoving(deps.storage, move);
  const after = await putMoveIn(deps.storage, move.person_id, cur => (cur && cur.request_id === move.request_id && cur.state === 'moving'
    ? { ...cur, counts, copied: true, kept_back: kept, not_moved: [...notMoved.filter(n => !(n.why === 'held' && ONBOARDING_MARKERS.includes(n.key))), ...stays, ...files.stays].slice(0, NOT_MOVED_SHOWN),
      ...(defs.waiting.length ? { workflows_waiting: defs.waiting.slice(0, NOT_MOVED_SHOWN) } : {}), copy_at: new Date().toISOString() }
    : UNCHANGED));
  return after;
}

/** One record of the person's or an agent's, under `owner` here. Null when it is here now, else why not. */
async function takeRecord(deps: MoveDeps, move: MoveIn, owner: string, r: Record<string, unknown> & { key: string; value: unknown }): Promise<NotMoved['why'] | null> {
  const { storage, config } = deps;
  const refused = await movedRecordRefusal(deps, owner, r);
  if (refused) {
    logger.warn('A moved record was not taken here', { person: move.ghii, key: r.key, why: refused });
    return 'refused';
  }
  // The person's membership map is written by other nodes too, also while this copy runs, so it is merged.
  if (owner === move.ghii && r.key === MEMBERSHIPS_KEY) {
    const room = await memoryCeilings({ storage, config }, owner, [{ key: r.key, value: r.value }]);
    if (!room.ok) return 'refused';
    await mergeMovedMemberships(storage, owner, r.value, config.nodeId);
    await assertMoving(storage, move, () => storage.bulkDeleteMemory([{ ownerGaii: owner, key: r.key }]));
    return null;
  }
  // A record of that key here already: the one here stays, and the one at the old home stays there,
  // unless both say the same, as after a copy that stopped and started again.
  const here = await storage.getMemory(owner, r.key);
  if (here) return isDeepStrictEqual(here.value, r.value) ? null : 'held';
  // This node's own limits hold for a moved record as for any write: the value size, the keys
  // per principal and the owner's byte budget (services/memory/ceilings.ts).
  const fits = await memoryCeilings({ storage, config }, owner, [{ key: r.key, value: r.value }]);
  if (!fits.ok) return 'refused';
  const record: MemoryRecord = { ownerGaii: owner, key: r.key, value: r.value, ...movedRecordFields(config, r), version: 1, updatedAt: new Date().toISOString() };
  // No writer is named: the copy runs by itself, and a record that does not fit is kept back and
  // reported rather than given the room of what the person deleted here.
  const stored = await writeInRoom(deps, memoryRoom(deps, owner, fits.measured.addedBytes, null, undefined, [r.key]), () => storage.createMemoryIfAbsent(record));
  if (!stored.ok) return 'refused';
  if (!stored.value) return 'held';
  await assertMoving(storage, move, () => storage.bulkDeleteMemory([{ ownerGaii: owner, key: r.key }]));
  contentRiskAfterWrite({ storage, config }, { kind: 'memory', owner, key: r.key }, { point: 'intake' });
  return null;
}

/** Tell the old home what arrived and what it keeps; its answer ends the move here. */
async function tellArrived(deps: MoveDeps, move: MoveIn): Promise<void> {
  const done = await sendMove(deps, peerOf(deps, move), 'move-done', { request_id: move.request_id, person_id: move.person_id, counts: move.counts ?? null, kept_back: move.kept_back ?? [] });
  if (!done.ok) throw new Error(done.message);
  const left = leftFrom(done.data.left, move.from.node_id);
  await putMoveIn(deps.storage, move.person_id, cur => {
    if (!cur || cur.request_id !== move.request_id) return UNCHANGED;
    const next: MoveIn = { ...cur, state: 'done', done_at: new Date().toISOString(), ...(Array.isArray(done.data.peers) ? { peers: done.data.peers as PeerTold[] } : {}), ...(left ? { left } : {}) };
    for (const k of ['error', 'copy_at', 'copied', 'kept_back'] as const) delete next[k];
    return next;
  });
  emitChange('identity');
  logger.info('A person moved their home here', { person: move.ghii, from: move.from.node_id, ...((await getMoveIn(deps.storage, move.person_id))?.counts ?? {}) });
}
