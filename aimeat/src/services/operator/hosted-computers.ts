/**
 * @file src/services/operator/hosted-computers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's computers for the accounts: a connector that the operator runs for one
 *   person, for example an agent computer the person bought. Add one, replace its key, end it, and read
 *   where each one is. The routes (routes/admin/hosted-computers.ts) and the MCP tool
 *   aimeat_admin_computers both run these functions.
 *
 *   ONE COMPUTER, ONE ORDER REFERENCE. The caller names the order, and this node makes the connector's
 *   install id. A call that is sent again with the same reference and the same key answers what is there,
 *   and finishes what a stopped call left.
 *
 *   THE PRIVATE KEY NEVER COMES HERE. The computer makes its own key pair, and only the public half is sent.
 *   The key is an anchor's (services/agent-record/anchor.ts): it holds the connection and takes on the agents
 *   the person approves, and it does no work.
 *
 *   A NEW KEY ENDS THE OLD COMPUTER. The disk of the computer holds the keys of its agents, so a computer that
 *   was made again on another disk has none of them. The replacement ends every credential of the old one and
 *   sends its agents to wait for the same connector id, where the new one receives them. A key that ended, or
 *   that another order has, is never taken: a copied container disk would hold one key for two accounts.
 *
 *   THE ORDER ENDS even when the person removed the computer first, or the account is closed or read only.
 *   The agents and their data stay, and the agents wait for the person's next computer.
 *
 *   MORE THAN ONE PROCESS may serve this node. The record is written before the work it asks for, and each
 *   later write is made only while the record is still the order and the key the call started with. A call
 *   that finds another one there takes its own anchor back. The old keys end only while the record says that
 *   they have to: a call that another one overtook leaves the new computer's keys alone.
 *
 *   THE SWITCH. Adding and replacing ask agents.operator_anchors, as the operator's other acts on a person's
 *   connector do. Reading and ending do not: an order can always be ended.
 *
 *   THE PERSON SEES IT. Each change is a line in the account's history (operator_acted, area computer).
 * @structure HostedState · HostedView · hostedComputersPage() · hostedComputerView() · addHostedComputer() ·
 *   replaceHostedKey() · endHostedComputer()
 * @usage const r = await addHostedComputer({ config, storage }, actor, 'alice', 'order-17', { public_key, name });
 * @version-history
 *   2026-12-30 — A new order is refused while the connector tunnel is off: its computer could never connect.
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 9).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { buildGAII } from '../../utils/gaii.js';
import { AccountGoneError, accountsNow, type AccountsNow } from '../account/late-write.js';
import { createAnchor } from '../agent/anchor-create.js';
import { isAnchor } from '../agent-record/anchor.js';
import { removeAgent } from '../agents/remove-agent.js';
import { endComputer, type ComputerRemoved } from '../agents/remove-computer.js';
import { HOSTED_REF, everyHostedComputer, hostedComputerRecords, type HostedComputer } from '../computer-record/hosted.js';
import { expectConnector, forgetConnector, listConnectors, liveConnectorOf, type ConnectorView } from '../connector/registry.js';
import { INSTALL_NAME_MAX } from '../connect-tunnel/roster.js';
import { tunnelOff } from '../connect-tunnel/switched-off.js';
import { emitChange } from '../event-bus.js';
import { nodeContext } from '../node/context.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { connectorAccountRefusal, type ConnectorActor } from './owner-connector.js';

interface Deps { config: AimeatConfig; storage: Storage }

/**
 * - `unfinished`: a call stopped before its work was done. Send the same call again.
 * - `waiting`: it has not connected with its present key yet.
 * - `online`, `offline`: whether it is connected right now.
 * - `detached`: its key works no more, because the person removed the computer or its key. The order runs.
 * - `removed`: the order ended.
 */
export type HostedState = 'unfinished' | 'waiting' | 'online' | 'offline' | 'detached' | 'removed';

/** One computer as the operator reads it. The person's agents are counted, never named. */
export interface HostedView {
  owner: string;
  ref: string;
  state: HostedState;
  /** What the computer's connector must present as its install id. */
  connector_id: string;
  /** The anchor the computer's key belongs to. */
  anchor: { name: string; gaii: string };
  name: string | null;
  notice: string | null;
  created_at: string;
  removed_at: string | null;
  /** When it last connected or disconnected; null before the first time. */
  last_seen: string | null;
  agents: number;
  /** Agents that were ordered to it and have no key yet. */
  waiting_agents: number;
}

type Refused = { ok: false; status: number; code: string; message: string };
export type HostedAnswer = { ok: true; status: number; view: HostedView; changed: boolean; ended?: { keys: number; waiting: number } } | Refused;

/** What the operator writes on a computer. An absent field stays as it is, null takes the text away. */
export interface HostedInput { public_key: string; name?: string | null; notice?: string | null }

export const NOTICE_MAX = 300;

const refuse = (status: number, code: string, message: string): Refused => ({ ok: false, status, code, message });
const noAccount = (owner: string) => refuse(404, 'NOT_FOUND', `No account named ${owner} on this node.`);
const noComputer = (owner: string, ref: string) => refuse(404, 'NOT_FOUND', `The account ${owner} has no computer with the reference ${ref}.`);

/** The 32 bytes of an Ed25519 public key in either base64 alphabet, as one spelling; null when it is not one. */
function keyBytes(key: unknown): string | null {
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/_-]+=*$/.test(key.trim())) return null;
  const raw = Buffer.from(key.trim(), 'base64url');
  return raw.length === 32 ? raw.toString('base64url') : null;
}

/** One line of plain text, or null for an empty one. */
const line = (v: string | null | undefined, max: number): string | null => (v ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim() || null;

/** A new anchor's name: each key gets its own, so a removed one of the same name is never waited for. */
const anchorName = () => `agent-computer-${randomBytes(4).toString('hex')}`;

/**
 * One change of one order, and of one key, at a time in this process: a call sent twice at once would otherwise
 * end the keys the first one has just given. A second process is held by the record (see the header).
 */
// process-local: two processes may run one order at once; writeIfSame then lets one of them finish, and the other takes back what it made.
const running = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = running.get(key) ?? Promise.resolve();
  const next = before.then(work, work);
  const settled = next.then(() => undefined, () => undefined);
  running.set(key, settled);
  try { return await next; } finally { if (running.get(key) === settled) running.delete(key); }
}

const orderLock = (owner: string, ref: string) => `order\n${owner}\n${ref}`;

/** The record is no longer the order and the key that this call works on. */
class OrderChanged extends Error {}

/** Write the record while its order runs and has the anchor `c` has. Null when another call changed that, or it is gone. */
async function writeIfSame(deps: Deps, ghii: string, c: HostedComputer, change: (live: HostedComputer) => Partial<HostedComputer>): Promise<HostedComputer | null> {
  try {
    return await hostedComputerRecords(deps.storage).update(ghii, c.ref, (live) => {
      if (!live || live.removed_at || live.anchor !== c.anchor) throw new OrderChanged();
      return { ...live, ...change(live) };
    }, { existingOnly: true });
  } catch (err) {
    if (err instanceof OrderChanged) return null;
    throw err;
  }
}

const orderEnded = (c: HostedComputer) => refuse(409, 'COMPUTER_REMOVED', `The order ${c.ref} ended on ${c.removed_at}. A new computer needs a new reference.`);
const changedMeanwhile = () => refuse(503, 'RETRY', 'The computer changed while it was read. Send the same call again.');

/** Why the key cannot be the one of this order: it ended on this node, or another order has it. Null when it can. */
async function keyRefusal(deps: Deps, owner: string, ref: string, key: string): Promise<Refused | null> {
  for (const r of await everyHostedComputer(deps)) {
    const present = keyBytes(r.computer.public_key) === key;
    if (r.computer.past.some(p => p.key === key) || (present && r.computer.removed_at)) {
      return refuse(409, 'KEY_ENDED', 'That key was ended on this node, so it cannot be used again. Make a new key pair on the computer and send its public key.');
    }
    if (present && !(r.owner === owner && r.computer.ref === ref)) {
      return refuse(409, 'KEY_IN_USE', `The computer ${r.computer.ref} of the account ${r.owner} has that key. Each computer makes its own key pair: a copied disk or image must not carry one.`);
    }
  }
  return null;
}

async function viewOf(deps: Deps, owner: string, c: HostedComputer, rows: readonly ConnectorView[]): Promise<HostedView> {
  const gaii = buildGAII(c.anchor, owner, deps.config.nodeId);
  const row = rows.find(r => r.id === c.connector_id);
  let state: HostedState;
  if (c.removed_at) state = c.replaced.length ? 'unfinished' : 'removed';
  else if (!c.made_at) state = 'unfinished';
  else {
    const anchor = await deps.storage.getAgent(gaii);
    if (!anchor || !isAnchor(anchor) || keyBytes(anchor.publicKey) !== keyBytes(c.public_key)) state = 'detached';
    // Its own key is connected: something else of the account's may present the same install id.
    else if (liveConnectorOf(owner, gaii) === c.connector_id) state = 'online';
    else state = row?.hosted?.key_used ? 'offline' : 'waiting';
  }
  const here = c.removed_at || state === 'detached' ? undefined : row;
  return {
    owner, ref: c.ref, state, connector_id: c.connector_id, anchor: { name: c.anchor, gaii }, name: c.name, notice: c.notice,
    created_at: c.created_at, removed_at: c.removed_at, last_seen: here?.hosted?.connected_before ? here.last_seen : null,
    agents: here?.agents.length ?? 0, waiting_agents: here?.waiting.length ?? 0,
  };
}

const answer = async (deps: Deps, owner: string, c: HostedComputer, changed: boolean, status = 200): Promise<HostedAnswer> =>
  ({ ok: true, status, view: await viewOf(deps, owner, c, await listConnectors(deps, owner)), changed });

/** Run `work` with the order and the key held, and answer an account that was erased meanwhile as one that is not here. */
async function heldFor(owner: string, ref: string, key: string, work: () => Promise<HostedAnswer>): Promise<HostedAnswer> {
  try {
    return await oneAtATime(`key\n${key}`, () => oneAtATime(orderLock(owner, ref), work));
  } catch (err) {
    if (err instanceof AccountGoneError) return noAccount(owner);
    throw err;
  }
}

/** One computer of one account. */
export async function hostedComputerView(deps: Deps, owner: string, ref: string): Promise<HostedAnswer> {
  if (!(await deps.storage.getOwner(owner))) return noAccount(owner);
  const c = await hostedComputerRecords(deps.storage).get(`${owner}@${deps.config.nodeId}`, ref);
  return c ? answer(deps, owner, c, false) : noComputer(owner, ref);
}

/** Every hosted computer on the node, by account and reference, one page at a time. */
export async function hostedComputersPage(
  deps: Deps, opts: { owner?: string; limit?: number; cursor?: string },
): Promise<{ computers: HostedView[]; total: number; next_cursor: string | null }> {
  const limit = Math.min(200, Math.max(1, Math.trunc(opts.limit ?? 100) || 100));
  const all = (await everyHostedComputer(deps)).filter(r => !opts.owner || r.owner === opts.owner);
  const at = (r: { owner: string; computer: HostedComputer }) => `${r.owner}/${r.computer.ref}`;
  const start = opts.cursor ? all.findIndex(r => at(r) === opts.cursor) + 1 : 0;
  const page = all.slice(start, start + limit);
  const rows = new Map<string, ConnectorView[]>();
  for (const owner of new Set(page.map(r => r.owner))) rows.set(owner, await listConnectors(deps, owner));
  const computers: HostedView[] = [];
  for (const r of page) computers.push(await viewOf(deps, r.owner, r.computer, rows.get(r.owner) ?? []));
  return { computers, total: all.length, next_cursor: start + limit < all.length ? at(page[page.length - 1]!) : null };
}

/** Delete an anchor that may be on no row of the connector list, which is the owner's own record. Null when it is gone. */
async function removeAnchor({ config, storage }: Deps, actor: ConnectorActor, owner: string, name: string): Promise<Refused | null> {
  if (!(await storage.getAgent(buildGAII(name, owner, config.nodeId)))) return null;
  const out = await removeAgent(
    { storage, config, closeMcpSessions: (gaii) => { nodeContext().mcpSessions?.closeForGaii(gaii); return 0; } },
    { owner, principal: actor.actorGaii, ownerInPerson: true }, name);
  return out.ok || out.status === 404 ? null : refuse(out.status, out.code, out.message);
}

/** Another call ended the order or gave it another key while this one worked: take back what this one made, and say so. */
async function takeBack(deps: Deps, actor: ConnectorActor, owner: string, c: HostedComputer): Promise<Refused> {
  const gone = await removeAnchor(deps, actor, owner, c.anchor);
  if (gone) return gone;
  const live = await hostedComputerRecords(deps.storage).get(`${owner}@${deps.config.nodeId}`, c.ref);
  if (!live) return noComputer(owner, c.ref);
  if (!live.removed_at) return changedMeanwhile();
  await forgetConnector(deps, owner, c.connector_id, { keepOrders: false });
  return orderEnded(live);
}

/** Finish what the record asks for: end the old computer's credentials, make the anchor, list the connector. */
async function finish(deps: Deps, actor: ConnectorActor, owner: string, account: AccountsNow, record: HostedComputer): Promise<{ ok: true; computer: HostedComputer; ended?: ComputerRemoved } | Refused> {
  const { config, storage } = deps;
  const ghii = `${owner}@${config.nodeId}`;
  let c = record;
  let ended: ComputerRemoved | undefined;
  if (c.replaced.length) {
    // False once another process ended the old keys (it then makes the anchor), or changed the order.
    const still = async () => {
      const now = await hostedComputerRecords(storage).get(ghii, c.ref);
      return !!now && !now.removed_at && now.anchor === c.anchor && now.replaced.length > 0;
    };
    const row = (await listConnectors(deps, owner)).find(r => r.id === c.connector_id);
    if (row) {
      const out = await endComputer(deps, { owner, principal: actor.actorGaii }, row, { inPerson: true, keepConnector: true, still });
      if (out.ok) ended = out.data;
      // Overtaken: the write below tells whether by this same key, and the call goes on, or by another one.
      else if (await still()) return out;
    }
    for (const name of c.replaced) {
      const gone = await removeAnchor(deps, actor, owner, name);
      if (gone) return gone;
    }
    const cleared = await writeIfSame(deps, ghii, c, () => ({ replaced: [] }));
    if (!cleared) return takeBack(deps, actor, owner, c);
    c = cleared;
  }
  const made = await createAnchor(deps, owner, { name: c.anchor, publicKeyX: c.public_key });
  if (!made.ok) {
    const there = made.code === 'NAME_TAKEN' ? await storage.getAgent(buildGAII(c.anchor, owner, config.nodeId)) : null;
    // An earlier try of this same call made it.
    if (!there || !isAnchor(there) || keyBytes(there.publicKey) !== keyBytes(c.public_key)) return made;
  }
  await account.write(() => expectConnector(deps, owner, c.connector_id, { name: c.name, anchor: c.anchor }));
  const at = new Date().toISOString();
  const done = await writeIfSame(deps, ghii, c, () => ({ made_at: at, updated_at: at }));
  if (!done) return takeBack(deps, actor, owner, c);
  return { ok: true, computer: done, ...(ended ? { ended } : {}) };
}

const note = (deps: Deps, actor: ConnectorActor, owner: string, action: 'add' | 'replace-key' | 'remove', c: HostedComputer, agents?: ComputerRemoved) =>
  recordOperatorAction(deps.storage, deps.config, {
    ...actor, ownerOf: `${owner}@${deps.config.nodeId}`, area: 'computer', action, subject: c.connector_id,
    data: { name: c.name ?? '', agents: (agents?.keys_ended ?? []).filter(n => n !== c.anchor && !/^agent-computer-[0-9a-f]{8}$/.test(n)).join(', ') },
  });

/**
 * Give the account a computer under the operator's order reference. The same call again changes nothing, or
 * changes the name and the notice when they differ. Another key for the same order is refused: that ends the
 * keys on the computer, so it is a call of its own.
 */
export async function addHostedComputer(deps: Deps, actor: ConnectorActor, owner: string, ref: string, input: HostedInput): Promise<HostedAnswer> {
  const { config, storage } = deps;
  const ghii = `${owner}@${config.nodeId}`;
  const account = await accountsNow(storage, ghii);
  const refused = await connectorAccountRefusal(deps, owner);
  if (refused) return refused;
  if (!HOSTED_REF.test(ref)) return refuse(400, 'INVALID_INPUT', 'The reference is 1 to 80 letters, digits, dots, hyphens and underscores, starting with a letter or a digit.');
  const key = keyBytes(input.public_key);
  if (!key) return refuse(400, 'INVALID_INPUT', 'public_key is the computer\'s Ed25519 public key: 32 bytes as base64url, the `x` of its JWK.');
  const records = hostedComputerRecords(storage);
  return heldFor(owner, ref, key, async () => {
    let c = await records.get(ghii, ref);
    let isNew = false;
    if (!c) {
      const off = tunnelOff(config);
      if (off) return off;
      const used = await keyRefusal(deps, owner, ref, key);
      if (used) return used;
      if ((await storage.getOwner(owner))?.readOnlyAt) return refuse(409, 'ACCOUNT_READ_ONLY', `The account ${owner} is read only, so it gets no new computer. Let it write again first.`);
      const at = new Date().toISOString();
      const fresh: HostedComputer = {
        ref, connector_id: randomUUID(), anchor: anchorName(), public_key: key, name: line(input.name, INSTALL_NAME_MAX), notice: line(input.notice, NOTICE_MAX),
        made_at: null, replaced: [], past: [], held: [], created_at: at, updated_at: at, removed_at: null,
      };
      isNew = await account.write(() => records.create(ghii, ref, fresh));
      // Another process made it in between: go on with its record.
      c = isNew ? fresh : await records.get(ghii, ref);
      if (!c) return changedMeanwhile();
    }
    if (c.removed_at) return orderEnded(c);
    if (keyBytes(c.public_key) !== key) return refuse(409, 'KEY_DIFFERS', `The computer ${ref} has another key. Replace the key with its own call: that ends the keys on the computer there is now.`);
    const words = {
      name: input.name === undefined ? c.name : line(input.name, INSTALL_NAME_MAX),
      notice: input.notice === undefined ? c.notice : line(input.notice, NOTICE_MAX),
    };
    const reworded = words.name !== c.name || words.notice !== c.notice;
    if (reworded) {
      c = await writeIfSame(deps, ghii, c, () => ({ ...words, updated_at: new Date().toISOString() }));
      if (!c) return changedMeanwhile();
    }
    const unfinished = !c.made_at;
    if (unfinished) {
      const done = await finish(deps, actor, owner, account, c);
      if (!done.ok) {
        // A refused new order leaves nothing behind, so the same reference can be used once the reason is gone. One
        // that another call ended or gave another key keeps its record.
        if (isNew && await writeIfSame(deps, ghii, c, () => ({}))) await records.delete(ghii, ref);
        return done;
      }
      c = done.computer;
      await note(deps, actor, owner, 'add', c);
    }
    if (unfinished || reworded) emitChange('agents');
    return answer(deps, owner, c, unfinished || reworded, unfinished ? 201 : 200);
  });
}

/** Give the computer a new key: it was made again, or the person removed the key it had. */
export async function replaceHostedKey(deps: Deps, actor: ConnectorActor, owner: string, ref: string, publicKey: string): Promise<HostedAnswer> {
  const { config, storage } = deps;
  const account = await accountsNow(storage, `${owner}@${config.nodeId}`);
  const refused = await connectorAccountRefusal(deps, owner);
  if (refused) return refused;
  const key = keyBytes(publicKey);
  if (!key) return refuse(400, 'INVALID_INPUT', 'public_key is the computer\'s new Ed25519 public key: 32 bytes as base64url, the `x` of its JWK.');
  const ghii = `${owner}@${config.nodeId}`;
  const records = hostedComputerRecords(storage);
  return heldFor(owner, ref, key, async () => {
    let c = await records.get(ghii, ref);
    if (!c) return noComputer(owner, ref);
    if (c.removed_at) return orderEnded(c);
    if (keyBytes(c.public_key) === key) {
      const now = await answer(deps, owner, c, false);
      // The key the person removed is not given back: whoever holds the old disk has it.
      if (now.ok && now.view.state === 'detached') return refuse(409, 'KEY_ENDED', 'That key was ended on this node, so it cannot be used again. Make a new key pair on the computer and send its public key.');
      if (c.made_at) return now;
    } else {
      const used = await keyRefusal(deps, owner, ref, key);
      if (used) return used;
      const next = anchorName();
      c = await writeIfSame(deps, ghii, c, live => ({
        anchor: next, public_key: key, made_at: null, updated_at: new Date().toISOString(),
        replaced: [...new Set([...live.replaced, live.anchor])], past: [...live.past, { anchor: live.anchor, key: keyBytes(live.public_key) ?? live.public_key }],
      }));
      if (!c) return changedMeanwhile();
    }
    const done = await finish(deps, actor, owner, account, c);
    if (!done.ok) return done;
    await note(deps, actor, owner, 'replace-key', done.computer, done.ended);
    emitChange('agents');
    const out = await answer(deps, owner, done.computer, true);
    return out.ok ? { ...out, ended: { keys: done.ended?.keys_ended.length ?? 0, waiting: done.ended?.waiting_for_computer.length ?? 0 } } : out;
  });
}

/** End the order: every credential on the computer ends, and its agents wait for the person's next computer. */
export async function endHostedComputer(deps: Deps, actor: ConnectorActor, owner: string, ref: string): Promise<HostedAnswer> {
  const { config, storage } = deps;
  if (!(await storage.getOwner(owner))) return noAccount(owner);
  const ghii = `${owner}@${config.nodeId}`;
  const records = hostedComputerRecords(storage);
  return oneAtATime(orderLock(owner, ref), async () => {
    let c = await records.get(ghii, ref);
    if (!c) return noComputer(owner, ref);
    const at = new Date().toISOString();
    // The record first: a call of another process that is still making a key finds the order ended and takes it back.
    if (!c.removed_at) {
      c = await records.update(ghii, ref, (live) => {
        const now = live ?? c!;
        return now.removed_at ? now : { ...now, removed_at: at, updated_at: at, replaced: [...new Set([...now.replaced, now.anchor])] };
      }, { existingOnly: true });
    }
    // A repeated call finishes one that stopped, and ends a key that a stopped call left behind.
    const holders = [...new Set([...c.replaced, ...c.past.map(p => p.anchor), c.anchor])];
    let left = c.replaced.length > 0;
    for (const name of holders) left ||= !!(await storage.getAgent(buildGAII(name, owner, config.nodeId)));
    if (!left) return answer(deps, owner, c, false);
    const row = (await listConnectors(deps, owner)).find(r => r.id === c!.connector_id);
    let ended: ComputerRemoved | undefined;
    if (row) {
      const out = await endComputer(deps, { owner, principal: actor.actorGaii }, row, { inPerson: true });
      if (!out.ok) return out;
      ended = out.data;
    }
    for (const name of holders) {
      const gone = await removeAnchor(deps, actor, owner, name);
      if (gone) return gone;
    }
    const done = await records.update(ghii, ref, live => ({ ...(live ?? c!), replaced: [], updated_at: new Date().toISOString() }), { existingOnly: true });
    await note(deps, actor, owner, 'remove', done, ended);
    emitChange('agents');
    const out = await answer(deps, owner, done, true);
    return out.ok ? { ...out, ended: { keys: ended?.keys_ended.length ?? 0, waiting: ended?.waiting_for_computer.length ?? 0 } } : out;
  });
}
