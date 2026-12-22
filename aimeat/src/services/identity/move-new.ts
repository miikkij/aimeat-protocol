/**
 * @file src/services/identity/move-new.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The NEW home's side of a home move (federation phase 4, 4.2, plan doc-mxmp8be9l8tj,
 *   decisions W4 to W8).
 *
 *   The person has a member account here, made when they signed in through their old home. They ask
 *   here to move (startMoveIn): this node asks the old home, signed. When the person confirms there,
 *   the old home sends the move (receiveMoveConfirmed): this node checks that the person's log now
 *   names this node, with its own key, as their home and their member account here as their address,
 *   and then
 *     - the member account becomes the person's home account in the same row (W4): it is no longer
 *       managed by the old home, keeps its name (W5), its teams and its data, and keeps the log;
 *     - their agents are made here with the keys they already hold, so each agent signs in here as
 *       itself under its new identifier (W6);
 *     - their morsels are added here (W7), and their leave for other servers is carried here, with a
 *       leave for the old home, where their teams stay theirs;
 *     - their memory records, and their agents' memory, are taken from the old home a page at a time
 *       (a key already here keeps what is here), and the old home is told when all arrived.
 *   When the person confirms here that everything arrived (confirmArrived), the old home removes its
 *   copies (W8).
 * @structure startMoveIn() · receiveMoveConfirmed() · confirmArrived() · moveStatus()
 * @usage const out = await startMoveIn(deps, caller.ownerGhii);
 * @version-history
 *   2026-12-22 — A move waits, 503 RETRY and nothing written, while a removed agent of a moved agent's
 *     name is not all cleared here (movedNamesHeld; security review portion 31, round 11).
 *   2026-12-22 — A moved record asks for its room as it is written (services/quota/room.ts).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { ConsentRecord, MemoryRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { agentListingTags } from '../content-defaults.js';
import { newAgentClearance } from '../agent/clearance.js';
import { FEDERATION_PROVIDER, FEDERATION_SINCE_KEY, PERSON_PROVIDER } from '../federation/member-account/lookup.js';
import { verifyPersonLog, type PersonLog } from './person-log.js';
import { adoptHomeLog } from './person-store.js';
import { getMoveIn, putMoveIn, getMoveOut, KEPT_BACK_MAX, type KeptBack, type MoveIn, type PeerTold } from './move-store.js';
import { sendMove, type MoveMessage } from './move-wire.js';
import type { MoveDeps } from './move-home.js';
import { pullFiles } from './move-files.js';
import { loadOwnerAgents } from '../db/owner-identity.js';
import { memoryCeilings } from '../memory/ceilings.js';
import { memoryRoom, writeInRoom } from '../quota/room.js';
import { removedNameRefusal } from '../agents/free-name.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The person, on their member account here, asks to move their home here. */
export async function startMoveIn(deps: MoveDeps, ghii: string): Promise<{ ok: true; move: MoveIn; confirm_at: string } | Refusal> {
  const owner = await deps.storage.getOwner(localAccountName(ghii));
  const record = await deps.storage.getGHII(ghii);
  const home = owner?.managedBy?.startsWith('federation:') ? owner.managedBy.slice('federation:'.length) : '';
  if (!owner || !record || !home) return refuse(409, 'ALREADY_HOME', 'Your home is this node already.');
  const ids = record.externalIdentities ?? {};
  const personId = ids[PERSON_PROVIDER];
  const address = ids[FEDERATION_PROVIDER];
  if (!personId || !address) return refuse(409, 'NO_IDENTIFIER', 'Sign in here once more through your home: this node does not know your identifier yet.');
  const peer = deps.peers.get(home);
  if (!peer || peer.status !== 'active') return refuse(409, 'HOME_UNREACHABLE', `${home} is not an active peer of this node, so it cannot be asked.`);
  const nodeKey = await deps.storage.getNodeKey();
  if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const requestId = `mv-${randomBytes(12).toString('base64url')}`;
  const sent = await sendMove(deps, peer, 'move-request', {
    request_id: requestId, person_id: personId, ghii: address,
    to: { node_id: deps.config.nodeId, url: deps.config.baseUrl, key: nodeKey.publicKey, ghii },
  });
  if (!sent.ok) return sent;
  // The old home answers the request it holds: ours, or one asked a moment before that it kept.
  const held = typeof sent.data.request_id === 'string' && /^mv-[A-Za-z0-9_-]{8,64}$/.test(sent.data.request_id) ? sent.data.request_id : requestId;
  const move = await putMoveIn(deps.storage, personId, () => ({
    request_id: held, person_id: personId, ghii, from: { node_id: home, url: peer.url, ghii: address }, state: 'asked', asked_at: new Date().toISOString(),
  }));
  emitChange('identity');
  return { ok: true, move, confirm_at: `${peer.url.replace(/\/+$/, '')}/v1/profile?tab=access#ac-signin` };
}

/** The old home sends the confirmed move: the log, the agents and the morsels. */
export async function receiveMoveConfirmed(deps: MoveDeps, msg: MoveMessage): Promise<{ ok: true; accepted: true } | Refusal> {
  const personId = str(msg.body.person_id);
  const move = await getMoveIn(deps.storage, personId);
  if (!move || move.request_id !== str(msg.body.request_id) || move.from.node_id !== msg.node) return refuse(404, 'NO_MOVE', 'This node asked for no such move.');
  if (move.state === 'done') return { ok: true, accepted: true };
  const log = msg.body.log as PersonLog;
  const read = await verifyPersonLog(log);
  const nodeKey = await deps.storage.getNodeKey();
  if (!read.ok) return read;
  const s = read.state;
  if (s.id !== personId || s.home.node_id !== deps.config.nodeId || s.home.key !== nodeKey?.publicKey || s.ghii !== move.ghii || !s.addresses.includes(move.from.ghii)) {
    return refuse(409, 'LOG_MISMATCH', 'The log does not move this person here, to their account here.');
  }
  if (move.state === 'moving') {
    // The old home sent the confirmed move again (its round, while this node had not said done):
    // the account, morsels, agents and consents were taken the first time. Only a copy that
    // stopped starts again.
    if (move.error) {
      await putMoveIn(deps.storage, personId, cur => ({ ...(cur ?? move), error: undefined }));
      void pullRecords(deps, move, s.agentMoves, s.agentMoves.length).catch(err => copyFailed(deps, move, err));
    }
    return { ok: true, accepted: true };
  }
  const held = await movedNamesHeld(deps, localAccountName(move.ghii), msg.body.agents);
  if (held) return held;
  await adoptHomeLog(deps.storage, move.ghii, log);
  // The member account becomes the person's home account, in the same row (W4).
  const record = await deps.storage.getGHII(move.ghii);
  const ids = { ...(record?.externalIdentities ?? {}) };
  delete ids[FEDERATION_PROVIDER];
  delete ids[FEDERATION_SINCE_KEY];
  await deps.storage.updateGHII(move.ghii, { externalIdentities: ids, morselBalance: (record?.morselBalance ?? 0) + Math.max(0, Math.floor(Number(msg.body.morsels) || 0)) });
  const ownerName = localAccountName(move.ghii);
  await deps.storage.updateOwner(ownerName, { managedBy: null });
  const agents = await makeAgents(deps, ownerName, msg.body.agents);
  await carryConsents(deps, move, msg.body.consents);
  await putMoveIn(deps.storage, personId, cur => ({ ...(cur ?? move), state: 'moving', confirmed_at: new Date().toISOString() }));
  emitChange('identity');
  void pullRecords(deps, { ...move, state: 'moving' }, s.agentMoves, agents).catch(err => copyFailed(deps, move, err));
  return { ok: true, accepted: true };
}

/** The agents of a move this node can make, with their identifiers here. */
function movedAgents(deps: MoveDeps, ownerName: string, list: unknown): Array<{ a: Record<string, unknown>; name: string; publicKey: string; gaii: string }> {
  return (Array.isArray(list) ? list as Array<Record<string, unknown>> : []).flatMap(a => {
    const name = str(a.name);
    const publicKey = str(a.public_key);
    if (!/^[a-z0-9][a-z0-9._-]{0,62}$/i.test(name) || !publicKey) return [];
    return [{ a, name, publicKey, gaii: `${name}#${ownerName}@${deps.config.nodeId}` }];
  });
}

/**
 * Why the move cannot be taken yet: this node still clears a removed agent of one of the names
 * (services/agents/free-name.ts). Asked before anything of the move is written, so the next try starts
 * from the beginning. Null when every agent of the move can be made.
 */
export async function movedNamesHeld(deps: MoveDeps, ownerName: string, list: unknown): Promise<Refusal | null> {
  for (const { gaii } of movedAgents(deps, ownerName, list)) {
    const held = await deps.storage.getAgent(gaii) ? null : await removedNameRefusal(deps, gaii);
    if (held) return held;
  }
  return null;
}

/** The person's agents, made here with the keys they hold. An agent of the same name here stays as it is. */
export async function makeAgents(deps: MoveDeps, ownerName: string, list: unknown): Promise<number> {
  let made = 0;
  for (const { a, name, publicKey, gaii } of movedAgents(deps, ownerName, list)) {
    if (await deps.storage.getAgent(gaii)) continue;
    if (await removedNameRefusal(deps, gaii)) {
      // The person removed it here after movedNamesHeld was asked: it is not brought back.
      logger.warn('An agent of a move was not made: the person removed it here in the meantime', { gaii });
      continue;
    }
    const scopes = Array.isArray(a.scopes) ? (a.scopes as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
    const now = new Date().toISOString();
    await deps.storage.createAgent({
      name, owner: ownerName, gaii, publicKey,
      displayName: str(a.display_name) || undefined,
      description: str(a.description) || undefined,
      capabilities: [], trustScore: 50, morselBalance: 0,
      ...agentListingTags(deps.config as AimeatConfig, []),
      ...newAgentClearance(deps.config as AimeatConfig),
      defaultScopes: scopes, createdAt: now, lastSeen: now,
    });
    made++;
  }
  return made;
}

/**
 * The person's leave for other servers, carried from the old home, and a leave for the old home
 * itself: their teams there stay theirs (W4), and they reach them through this home as a member.
 */
async function carryConsents(deps: MoveDeps, move: MoveIn, list: unknown): Promise<void> {
  const held = await deps.storage.listConsents(move.ghii, { status: 'active' });
  const has = (r: string, p: string) => held.some(c => c.recipient === r && c.dataPattern === p);
  const wanted: Array<{ recipient: string; scope: string; data_pattern: string; purpose: string; expires: string | null }> = [];
  for (const c of Array.isArray(list) ? list : []) {
    const r = c as Record<string, unknown>;
    const recipient = str(r.recipient);
    if (!/^node:[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(recipient) || recipient === `node:${deps.config.nodeId}`) continue;
    wanted.push({ recipient, scope: str(r.scope) || 'auth', data_pattern: str(r.data_pattern), purpose: str(r.purpose), expires: str(r.expires) || null });
  }
  for (const pattern of ['_identity', '_act']) {
    wanted.push({ recipient: `node:${move.from.node_id}`, scope: 'auth', data_pattern: pattern, purpose: pattern === '_act' ? 'federation_act' : 'federation_login', expires: null });
  }
  for (const w of wanted) {
    if (!w.data_pattern || has(w.recipient, w.data_pattern)) continue;
    await deps.storage.createConsent({
      id: randomUUID(), ownerGaii: move.ghii, dataPattern: w.data_pattern, recipient: w.recipient, purpose: w.purpose || 'federation',
      scope: w.scope as ConsentRecord['scope'], expires: w.expires, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
      metadata: { moved_from: move.from.node_id },
    });
  }
}

/** A copy that stopped: said on the person's record, so the next confirmed move from the old home starts it again. */
async function copyFailed(deps: MoveDeps, move: MoveIn, err: unknown): Promise<void> {
  logger.warn('Taking the moved records failed', { person: move.ghii, error: (err as Error).message });
  try {
    await putMoveIn(deps.storage, move.person_id, cur => ({ ...(cur ?? move), error: (err as Error).message }));
  } catch (e) {
    logger.warn('The stopped copy could not be noted', { person: move.ghii, error: (e as Error).message });
  }
}

/** Take the person's memory records, and their agents', from the old home; then tell it. */
async function pullRecords(deps: MoveDeps, move: MoveIn, agentMoves: { from: string; to: string }[], agents: number): Promise<void> {
  const peer = deps.peers.get(move.from.node_id);
  if (!peer) throw new Error(`${move.from.node_id} is no peer of this node`);
  const ownerOf = new Map<string, string>([[move.from.ghii, move.ghii], ...agentMoves.map(a => [a.from, a.to] as [string, string])]);
  let cursor: { source: number; after: string | null } | null = { source: 0, after: null };
  let records = 0;
  let refused = 0;
  const keptBack: KeptBack[] = [];
  while (cursor) {
    const page = await sendMove(deps, peer, 'move-records', { request_id: move.request_id, person_id: move.person_id, source: cursor.source, after: cursor.after });
    if (!page.ok) throw new Error(`${page.code}: ${page.message}`);
    for (const r of (Array.isArray(page.data.records) ? page.data.records : []) as Array<Record<string, unknown>>) {
      const owner = ownerOf.get(str(r.owner));
      const key = str(r.key);
      if (!owner || !key) continue;
      // This node's own limits hold for a moved record as for any write: the value size, the keys
      // per principal and the owner's byte budget (services/memory/ceilings.ts).
      const fits = await memoryCeilings({ storage: deps.storage, config: deps.config }, owner, [{ key, value: r.value }]);
      if (!fits.ok) { refused++; keptBack.push({ owner: str(r.owner), key, kind: 'record' }); continue; }
      const now = new Date().toISOString();
      // No writer is named: the copy runs by itself, and a record that does not fit is kept back and
      // reported rather than given the room of what the person deleted here.
      const stored = await writeInRoom(deps, memoryRoom(deps, owner, fits.measured.addedBytes), () => deps.storage.createMemoryIfAbsent({
        ownerGaii: owner, key, value: r.value, visibility: (str(r.visibility) || 'private') as MemoryRecord['visibility'],
        tags: Array.isArray(r.tags) ? r.tags as string[] : [], ttlHours: typeof r.ttl_hours === 'number' ? r.ttl_hours : null,
        version: 1, createdAt: str(r.created_at) || now, updatedAt: now,
      } as MemoryRecord));
      if (!stored.ok) { refused++; keptBack.push({ owner: str(r.owner), key, kind: 'record' }); continue; }
      if (stored.value) records++;
      // A record of that key here already: the one at the old home stays there.
      else keptBack.push({ owner: str(r.owner), key, kind: 'record' });
    }
    cursor = (page.data.next as { source: number; after: string | null } | null) ?? null;
  }
  const moved = await pullFiles(deps, peer, move, ownerOf);
  const morsels = (await deps.storage.getGHII(move.ghii))?.morselBalance ?? 0;
  const counts = { records, files: moved.files, agents, morsels, refused: refused + moved.refused };
  const kept_back = [...keptBack, ...moved.keptBack].slice(0, KEPT_BACK_MAX);
  const done = await sendMove(deps, peer, 'move-done', { request_id: move.request_id, person_id: move.person_id, counts, kept_back });
  await putMoveIn(deps.storage, move.person_id, cur => ({ ...(cur ?? move), state: done.ok ? 'done' : 'moving', counts, ...(done.ok && Array.isArray(done.data.peers) ? { peers: done.data.peers as PeerTold[] } : {}), ...(done.ok ? { done_at: new Date().toISOString() } : { error: done.message }) }));
  emitChange('identity');
  logger.info('A person moved their home here', { person: move.ghii, from: move.from.node_id, records, files: moved.files, agents, refused: counts.refused });
}

/** The person confirms here that everything arrived: the old home removes its copies (W8). */
export async function confirmArrived(deps: MoveDeps, ghii: string): Promise<{ ok: true; purged: boolean } | Refusal> {
  const personId = (await deps.storage.getGHII(ghii))?.externalIdentities?.[PERSON_PROVIDER] ?? '';
  const move = personId ? await getMoveIn(deps.storage, personId) : null;
  if (!move || move.state !== 'done' || move.ghii !== ghii) return refuse(409, 'MOVE_NOT_DONE', 'Your move is not done yet.');
  const peer = deps.peers.get(move.from.node_id);
  if (!peer) return refuse(409, 'HOME_UNREACHABLE', `${move.from.node_id} is no peer of this node.`);
  const out = await sendMove(deps, peer, 'move-done', { request_id: move.request_id, person_id: move.person_id, counts: move.counts ?? null, purge: true });
  if (!out.ok) return out;
  if (Array.isArray(out.data.peers)) await putMoveIn(deps.storage, move.person_id, cur => ({ ...(cur ?? move), peers: out.data.peers as PeerTold[] }));
  return { ok: true, purged: out.data.purged === true };
}

/** What a move would carry from here, for the person to see before they confirm it. */
async function leavingOf(storage: MoveDeps['storage'], ghii: string): Promise<{ records: number; files: number; agents: number; morsels: number }> {
  const agents = await loadOwnerAgents(storage, localAccountName(ghii));
  const owners = [ghii, ...agents.map(a => a.gaii)];
  let records = 0;
  for (const o of owners) records += (await storage.getMemoryTotals(o)).keys;
  const files = (await storage.sumStorageBytesForOwners(owners)).count;
  const morsels = Math.max(0, Math.floor((await storage.getGHII(ghii))?.morselBalance ?? 0));
  return { records, files, agents: agents.length, morsels };
}

/** What the person sees about a move: the one they asked here, and the one that waits for them here. */
export async function moveStatus(deps: Pick<MoveDeps, 'storage'>, ghii: string): Promise<{ move_in: MoveIn | null; move_out: unknown }> {
  const personId = (await deps.storage.getGHII(ghii))?.externalIdentities?.[PERSON_PROVIDER] ?? '';
  const moveIn = personId ? await getMoveIn(deps.storage, personId) : null;
  const out = await getMoveOut(deps.storage, ghii);
  return {
    move_in: moveIn && moveIn.ghii === ghii ? moveIn : null,
    move_out: out ? {
      request_id: out.request_id, state: out.state, to: { node_id: out.to.node_id, url: out.to.url, address: out.to.ghii }, asked_at: out.asked_at, confirmed_at: out.confirmed_at ?? null,
      ...(out.state === 'waiting' ? { leaving: await leavingOf(deps.storage, ghii) } : {}),
    } : null,
  };
}

