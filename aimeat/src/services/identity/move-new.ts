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
 *       (a key already here keeps what is here), and the old home is told when all arrived (move-copy.ts).
 *   The account, the morsels, the agents and the consents are one transaction that takes the person's
 *   record from asked to moving, so two deliveries at once are taken once. The agents are the ones the
 *   last entry of the log names, the consents the two kinds a move carries, the morsels at most what
 *   that node's settlements may add here in a day, and a notice tells the person what came.
 *   When the person confirms here that everything arrived (confirmArrived), the old home removes its
 *   copies (W8).
 * @structure startMoveIn() · receiveMoveConfirmed() · confirmArrived() · moveStatus()
 * @usage const out = await startMoveIn(deps, caller.ownerGhii);
 * @version-history
 *   2027-01-02 — The morsels that come with the person have a line in their ledger (Core 2027-01 PACE-04).
 *   2026-12-27 — makeAgents takes how an agent is stored, for the key move, which meets the agent limit of
 *     the account (agent/agent-limit.ts; consumer accounts phase 6).
 *   2026-12-25 — The status and the arrival name what the old home keeps: connected accounts, scheduled posts and
 *     the home computers that lose their permission there (security review, decisions of portions 53 and 54).
 *   2026-12-24 — A confirmed move is taken once, with the agents the log names, two kinds of consent and capped
 *     morsels, and the person gets a notice of them; the copy moved to move-copy.ts (security review portion 53).
 *   2026-12-22 — A move waits, 503 RETRY and nothing written, while a removed agent of a moved agent's
 *     name is not all cleared here (movedNamesHeld; security review portion 31, round 11).
 *   2026-12-22 — A moved record asks for its room as it is written (services/quota/room.ts).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { ConsentRecord } from '../../storage/interface.js';
import type { AgentRecord } from '../../storage/types/identity.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { agentListingTags } from '../content-defaults.js';
import { AgentLimitError } from '../agent/agent-limit.js';
import { newAgentClearance } from '../agent/clearance.js';
import { FEDERATION_PROVIDER, FEDERATION_SINCE_KEY, PERSON_PROVIDER } from '../member-account/lookup.js';
import { verifyPersonLog, type PersonLog } from '../identity-record/person-log.js';
import { adoptHomeLog } from '../identity-record/person-store.js';
import { dropMoveOut, getMoveIn, putMoveIn, getMoveOut, isServerLeave, NOT_MOVED_SHOWN, SERVER_LEAVES, type MoveDeps, type MoveIn, type PeerTold } from '../identity-record/move-store.js';
import { sendMove, type MoveMessage } from '../identity-record/move-wire.js';
import { agentsMovedHere, startCopy } from './internal/move-copy.js';
import { fileStays, recordStays } from './internal/moved-record.js';
import { leftAtHome, leftFrom } from '../identity-record/move-left.js';
import { type LeftAtHome } from '../identity-record/left-at-home.js';
import { homeComputers, liveAccess } from '../home-link-record/store.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { notify } from '../notify.js';
import { UNCHANGED } from '../record-cas.js';
import { peerSettlementCeilingView } from '../settlement/ceiling.js';
import { removedNameRefusal } from '../agent/free-name.js';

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
  const move = await putMoveIn(deps.storage, personId, cur => (
    // The person confirmed this request before its answer came here: the move is under way, and it is not asked again.
    cur && cur.request_id === held && cur.state !== 'asked'
      ? UNCHANGED
      : { request_id: held, person_id: personId, ghii, from: { node_id: home, url: peer.url, ghii: address }, state: 'asked', asked_at: new Date().toISOString() }));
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
  const pairs = agentsMovedHere(log, move.ghii);
  if (move.state === 'moving') {
    // The old home sent the confirmed move again (its round, while this node had not said done):
    // the account, morsels, agents and consents were taken the first time. Only a copy that
    // stopped starts again.
    void startCopy(deps, move, pairs);
    return { ok: true, accepted: true };
  }
  // Only the agents the log names: the message is the old home's word, the log is what it signed.
  const named = new Set(pairs.map(p => p.to));
  const ownerName = localAccountName(move.ghii);
  const agents = movedAgents(deps, ownerName, msg.body.agents).filter(m => named.has(m.gaii)).map(m => m.a);
  const held = await movedNamesHeld(deps, ownerName, agents);
  if (held) return held;
  const came = await takeConfirmed(deps, move, log, agents, msg.body);
  if (came) {
    emitChange('identity');
    await tellCame(deps, move, came);
  }
  void startCopy(deps, { ...move, state: 'moving' }, pairs);
  return { ok: true, accepted: true };
}

/** What the confirmed move made here, for the person's notice. */
interface Came { agents: string[]; servers: string[]; morsels: number }

/**
 * Take a confirmed move once: the first write in the transaction takes the person's record from asked
 * to moving, and a delivery that finds it taken writes nothing, so two that arrive together add the
 * morsels once. Null for that second one.
 */
async function takeConfirmed(deps: MoveDeps, move: MoveIn, log: PersonLog, agents: Record<string, unknown>[], body: Record<string, unknown>): Promise<Came | null> {
  const { storage } = deps;
  const sent = Math.max(0, Math.floor(Number(body.morsels) || 0));
  // As many morsels as that node's settlements may add here in one day, and never less than the
  // daily allowance fills a balance to. No limit for a node the operator gave none.
  const { daily_limit } = await peerSettlementCeilingView(deps.config, storage, move.from.node_id);
  const cap = daily_limit === null ? null : Math.max(daily_limit, deps.config.dailyAllowanceCap);
  return storage.transaction(async () => {
    let first = false;
    await putMoveIn(storage, move.person_id, cur => {
      first = !!cur && cur.request_id === move.request_id && cur.state === 'asked';
      return first ? { ...cur!, state: 'moving', confirmed_at: new Date().toISOString() } : UNCHANGED;
    });
    if (!first) return null;
    await adoptHomeLog(storage, move.ghii, log);
    // A person who left this node and comes back: the record of the way out ends, or its forwarding,
    // its refusal of their agents and its removal of their records would go on at their home.
    await dropMoveOut(storage, move.ghii);
    // The member account becomes the person's home account, in the same row (W4).
    const ids = { ...((await storage.getGHII(move.ghii))?.externalIdentities ?? {}) };
    delete ids[FEDERATION_PROVIDER];
    delete ids[FEDERATION_SINCE_KEY];
    await storage.updateGHII(move.ghii, { externalIdentities: ids });
    const ownerName = localAccountName(move.ghii);
    await storage.updateOwner(ownerName, { managedBy: null });
    let morsels = 0;
    if (sent > 0 && cap === null) { await storage.creditBalance(move.ghii, sent); morsels = sent; }
    else if (sent > 0) morsels = await storage.creditBalanceCapped(move.ghii, sent, cap!);
    if (morsels > 0) {
      await storage.addTransaction({
        id: `tx-${randomUUID()}`, gaii: move.ghii, type: 'home_move_in', amount: morsels,
        counterpartyGaii: `node:${move.from.node_id}`, trackingCode: `home-move:${move.request_id}`, timestamp: new Date().toISOString(),
      });
    }
    if (morsels < sent) logger.warn('A move brought more morsels than its old home may add here; the balance was filled to the limit', { person: move.ghii, from: move.from.node_id, sent, added: morsels });
    const before = new Set((await loadOwnerAgents(storage, ownerName)).map(a => a.gaii));
    await makeAgents(deps, ownerName, agents);
    const made = (await loadOwnerAgents(storage, ownerName)).filter(a => !before.has(a.gaii)).map(a => a.name);
    const servers = await carryConsents(deps, move, body.consents);
    return { agents: made, servers, morsels };
  });
}

/** The person reads at their new home what came with the move besides their records: the agents, and the servers they allow. */
async function tellCame(deps: MoveDeps, move: MoveIn, came: Came): Promise<void> {
  const list = (names: string[]): string => (names.length ? names.slice(0, 40).join(', ') + (names.length > 40 ? ` (+${names.length - 40})` : '') : '-');
  const vars = { node: move.from.node_id, agents: list(came.agents), servers: list(came.servers), morsels: came.morsels };
  await notify(deps.storage, move.ghii, {
    type: 'home_moved_here',
    title: `Your home moved here from ${vars.node}`,
    body: `With your account came these agents: ${vars.agents}. On these servers this server signs you in and acts for you: ${vars.servers}. Morsels: ${vars.morsels}. `
      + 'If something here is not yours, remove it. Your records and files come next.',
    link: '/v1/profile?tab=access#ac-signin',
    i18n: { key: 'home_moved_here', vars },
  });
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
 * (services/agent/free-name.ts). Asked before anything of the move is written, so the next try starts
 * from the beginning. Null when every agent of the move can be made.
 */
export async function movedNamesHeld(deps: MoveDeps, ownerName: string, list: unknown): Promise<Refusal | null> {
  for (const { gaii } of movedAgents(deps, ownerName, list)) {
    const held = await deps.storage.getAgent(gaii) ? null : await removedNameRefusal(deps, gaii);
    if (held) return held;
  }
  return null;
}

/**
 * The person's agents, made here with the keys they hold. An agent of the same name here stays as it is.
 * `store` writes one agent; the key move gives one that asks the agent limit in the write itself.
 */
export async function makeAgents(
  deps: MoveDeps, ownerName: string, list: unknown,
  store: (agent: AgentRecord) => Promise<unknown> = agent => deps.storage.createAgent(agent),
): Promise<number> {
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
    const agent: AgentRecord = {
      name, owner: ownerName, gaii, publicKey,
      displayName: str(a.display_name) || undefined,
      description: str(a.description) || undefined,
      capabilities: [], trustScore: 50, morselBalance: 0,
      ...agentListingTags(deps.config as AimeatConfig, []),
      ...newAgentClearance(deps.config as AimeatConfig),
      defaultScopes: scopes, createdAt: now, lastSeen: now,
    };
    try {
      await store(agent);
    } catch (err) {
      if (!(err instanceof AgentLimitError)) throw err;
      // The account got another agent after the move asked for room for all of them.
      logger.warn('An agent of a move was not made: the account reached its agent limit in the meantime', { gaii });
      continue;
    }
    made++;
  }
  return made;
}

/**
 * The person's leave for other servers, carried from the old home, and a leave for the old home
 * itself: their teams there stay theirs (W4), and they reach them through this home as a member.
 */
async function carryConsents(deps: MoveDeps, move: MoveIn, list: unknown): Promise<string[]> {
  const held = await deps.storage.listConsents(move.ghii, { status: 'active' });
  const has = (r: string, p: string) => held.some(c => c.recipient === r && c.dataPattern === p);
  const wanted: Array<{ recipient: string; data_pattern: string; expires: string | null }> = [];
  for (const c of Array.isArray(list) ? list : []) {
    const r = c as Record<string, unknown>;
    const recipient = str(r.recipient);
    if (!/^node:[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(recipient) || recipient === `node:${deps.config.nodeId}`) continue;
    // A leave to read data is given here by the person, never carried by a message of another node.
    if (!isServerLeave({ dataPattern: str(r.data_pattern), scope: str(r.scope) })) continue;
    wanted.push({ recipient, data_pattern: str(r.data_pattern), expires: Number.isFinite(Date.parse(str(r.expires))) ? str(r.expires) : null });
  }
  for (const pattern of SERVER_LEAVES) wanted.push({ recipient: `node:${move.from.node_id}`, data_pattern: pattern, expires: null });
  const servers = new Set<string>();
  for (const w of wanted) {
    if (has(w.recipient, w.data_pattern)) continue;
    const made: ConsentRecord = {
      id: randomUUID(), ownerGaii: move.ghii, dataPattern: w.data_pattern, recipient: w.recipient,
      purpose: w.data_pattern === '_act' ? 'federation_act' : 'federation_login',
      scope: 'auth' as ConsentRecord['scope'], expires: w.expires, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
      metadata: { moved_from: move.from.node_id },
    };
    await deps.storage.createConsent(made);
    held.push(made);
    servers.add(w.recipient.slice('node:'.length));
  }
  return [...servers];
}

/** The person confirms here that everything arrived: the old home removes its copies (W8). */
export async function confirmArrived(deps: MoveDeps, ghii: string): Promise<{ ok: true; purged: boolean; left?: LeftAtHome } | Refusal> {
  const personId = (await deps.storage.getGHII(ghii))?.externalIdentities?.[PERSON_PROVIDER] ?? '';
  const move = personId ? await getMoveIn(deps.storage, personId) : null;
  if (!move || move.state !== 'done' || move.ghii !== ghii) return refuse(409, 'MOVE_NOT_DONE', 'Your move is not done yet.');
  const peer = deps.peers.get(move.from.node_id);
  if (!peer) return refuse(409, 'HOME_UNREACHABLE', `${move.from.node_id} is no peer of this node.`);
  const out = await sendMove(deps, peer, 'move-done', { request_id: move.request_id, person_id: move.person_id, counts: move.counts ?? null, purge: true });
  if (!out.ok) return out;
  // Counted again there: the person may have removed some, and an agent's own ended with its copy.
  const left = leftFrom(out.data.left, move.from.node_id);
  if (Array.isArray(out.data.peers) || left) {
    await putMoveIn(deps.storage, move.person_id, cur => ({ ...(cur ?? move), ...(Array.isArray(out.data.peers) ? { peers: out.data.peers as PeerTold[] } : {}), ...(left ? { left } : {}) }));
  }
  return { ok: true, purged: out.data.purged === true, ...(left ? { left } : {}) };
}

/**
 * What a move would carry from here, for the person to see before they confirm it, and the secrets that
 * do not leave (moved-record.ts): the person stores those again at the new home.
 */
async function leavingOf(storage: MoveDeps['storage'], ghii: string): Promise<{ records: number; files: number; agents: number; morsels: number; secrets: string[] }> {
  const agents = await loadOwnerAgents(storage, localAccountName(ghii));
  let records = 0;
  let files = 0;
  const secrets: string[] = [];
  for (const o of [ghii, ...agents.map(a => a.gaii)]) {
    for (const row of await storage.listMemoryMeta(o)) {
      const why = recordStays(row.key);
      if (!why) records++;
      else if (why === 'secret' && secrets.length < NOT_MOVED_SHOWN) secrets.push(row.key);
    }
    files += (await storage.listStorageFiles(o)).filter(f => !fileStays(f)).length;
  }
  const morsels = Math.max(0, Math.floor((await storage.getGHII(ghii))?.morselBalance ?? 0));
  return { records, files, agents: agents.length, morsels, secrets };
}

/** The names of the home computers that may act in the account now: a move ends that. */
async function homeComputersThatAct(storage: MoveDeps['storage'], ghii: string): Promise<string[]> {
  return (await homeComputers(storage).list(ghii)).flatMap(r => (liveAccess(r.value) ? [r.value.name] : []));
}

/** What the person sees about a move: the one they asked here, and the one that waits for them here. */
export async function moveStatus(deps: Pick<MoveDeps, 'storage'>, ghii: string): Promise<{ move_in: Partial<MoveIn> | null; move_out: unknown }> {
  const personId = (await deps.storage.getGHII(ghii))?.externalIdentities?.[PERSON_PROVIDER] ?? '';
  const moveIn = personId ? await getMoveIn(deps.storage, personId) : null;
  const out = await getMoveOut(deps.storage, ghii);
  // How far the copy is, and the list for the old home, are the node's own bookkeeping.
  const seen: Partial<MoveIn> | null = moveIn && moveIn.ghii === ghii ? { ...moveIn } : null;
  if (seen) for (const k of ['copy_at', 'copied', 'kept_back'] as const) delete seen[k];
  return {
    move_in: seen,
    move_out: out ? {
      request_id: out.request_id, state: out.state, to: { node_id: out.to.node_id, url: out.to.url, address: out.to.ghii }, asked_at: out.asked_at, confirmed_at: out.confirmed_at ?? null,
      ...(out.state === 'waiting' && out.replaced ? { replaced: out.replaced } : {}),
      ...(out.state === 'waiting' ? { leaving: await leavingOf(deps.storage, ghii) } : {}),
      // While it waits: what it would leave. After it: what is still here now.
      left: await leftAtHome(deps.storage, out.state === 'waiting' ? { ghii, home_computers_ended: await homeComputersThatAct(deps.storage, ghii) } : out),
    } : null,
  };
}

