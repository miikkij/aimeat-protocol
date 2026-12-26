/**
 * @file test/unit/member-act-late-answer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a forwarded call used is counted once, whenever and however its answer comes, and never
 *   more than the call allowed (security review portion 46: F-9302488c61, F-e8f42fc428, F-479b0b1ee5,
 *   F-836339cdaa). Two servers: the home runs forwardToolCall and the outbox job; the other server is a
 *   stand-in whose answers each test writes, signed with its own key. The other server's own half (once per
 *   request id, the queue, a call a stop cut off) runs its real functions against its own storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-act-late-answer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

type Answer = { ok: true; status: number; json?: unknown } | { ok: false; reason: string; message: string; notSent?: true };
interface Sent { url: string; body: Record<string, unknown> }

const HOME = 'aimeat-unit-home-046';
const PEER = 'aimeat-unit-visit-046';
const PERSON = `alice@${HOME}`;

/** Every request the home made, and what the other server answers to the next ones. */
const sent: Sent[] = [];
let answer: (s: Sent) => Answer | Promise<Answer> = () => ({ ok: false, reason: 'unreachable', message: 'no answer set' });
const usage: Array<Record<string, unknown>> = [];

vi.mock('../../src/utils/peer-fetch.js', async (orig) => ({
  ...(await orig<object>()),
  peerFetch: async (url: string, init: { body: string }) => {
    const s = { url, body: JSON.parse(init.body) as Record<string, unknown> };
    sent.push(s);
    return answer(s);
  },
}));
vi.mock('../../src/services/federation/member-act/internal/consent.js', async (orig) => ({ ...(await orig<object>()), hasActConsent: async (_s: unknown, _g: unknown, node: string) => node !== 'aimeat-unit-closed-046' }));
vi.mock('../../src/services/identity/person-store.js', async (orig) => ({ ...(await orig<object>()), homeLogOf: async () => ({ id: undefined }) }));
vi.mock('../../src/services/usage/usage-buffer.js', async (orig) => ({ ...(await orig<object>()), recordUsageCall: (r: Record<string, unknown>) => { usage.push(r); } }));

const { forwardToolCall } = await import('../../src/services/federation/member-act/forward.js');
const { signReceipt, inputHash } = await import('../../src/services/federation/member-act/wire.js');
const { discoverOnMemberNodes } = await import('../../src/services/federation/member-act/discover.js');
const { MEMBERSHIPS_KEY } = await import('../../src/services/federation/member-act/memberships.js');
const { USE_BUDGET_KEY, withLentHold } = await import('../../src/services/federation/member-act/internal/pacing.js');
const { utcDayOf } = await import('../../src/services/federation/member-act/use-counter.js');
const { peerRegistry } = await import('../../src/services/peer/registry.js');
const { updateRecord } = await import('../../src/services/record-cas.js');

/** The outbox job's part for forwarded calls; a version without it has none. */
const job = async (storage: Storage, config: AimeatConfig): Promise<void> => {
  const m = await import('../../src/services/federation/member-act/open-calls.js').catch(() => null);
  if (m) await m.askOpenCalls({ storage, config });
};
/** Let every waiting question be due now. */
const due = async (storage: Storage): Promise<void> => {
  for (const r of await storage.listMemory('federation-outbox', { prefix: 'call.', limit: 50 })) {
    await storage.setMemory({ ...r, value: { ...(r.value as object), next_at: new Date(0).toISOString() }, version: r.version + 1 });
  }
};

let key: { publicKey: string; privateKey: string };
let storage: Storage;
let config: AimeatConfig;
let peers: Map<string, PeerInfo>;
const TOOL = 'aimeat_app_tool_invoke';

const at = () => new Date().toISOString();
async function person(s: Storage, ghii: string, balance: number): Promise<void> {
  const [name, node] = ghii.split('@') as [string, string];
  await s.createGHII({ username: name, nodeId: node, ghii, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at(), updatedAt: at(), morselBalance: balance } as never);
}
const balance = async (s = storage, g = PERSON) => (await s.getGHII(g))?.morselBalance ?? 0;
const tally = async () => ((await storage.getMemory(PERSON, `federation.work.money.${utcDayOf()}`))?.value as Record<string, number> | undefined)?.EUR ?? 0;
const used = async () => {
  const s = await storage.sumTransactionsByType(new Date(0).toISOString(), PERSON);
  const t = (type: string) => s.find(x => x.type === type)?.total ?? 0;
  return -(t('federation_use_hold') + t('federation_use_return'));
};
const call = (tool = TOOL, node = PEER) => forwardToolCall({ storage, config, peers }, { principal: `claude#${PERSON}`, ownerGhii: PERSON, scopes: ['*'] },
  { node, tool, input: { owner: 'bob', app: 'a.html', tool: 't' } });

/** The receipt the other server signs for the call `b`. */
async function receiptOf(b: Record<string, unknown>, result: unknown, extra: { paced?: number; money?: Array<{ id: string; amount: number; currency: string }> }) {
  return signReceipt(key.privateKey, {
    request_id: String(b.request_id), node: PEER, home: HOME, ghii: String(b.ghii), agent: String(b.agent), tool: String(b.tool),
    status: 200, result_hash: inputHash(result), at: at(), ...extra,
  });
}
const ran = async (b: Record<string, unknown>, extra: Parameters<typeof receiptOf>[2]): Promise<Answer> => ({
  ok: true, status: 200, json: { data: { ok: true, status: 200, result: { done: true }, memberships: [], receipt: await receiptOf(b, { done: true }, extra) } },
});
const isQuestion = (s: Sent) => s.url.endsWith('/act/receipt');

beforeEach(async () => {
  sent.length = 0;
  usage.length = 0;
  key = await generateKeyPair();
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { nodeId: HOME, baseUrl: 'http://home.test', federationTimeoutMs: 1000 } as AimeatConfig;
  const home = await generateKeyPair();
  await storage.setNodeKey(home.publicKey, home.privateKey);
  peers = peerRegistry<PeerInfo>(HOME);
  peers.set(PEER, { nodeId: PEER, url: 'http://visit.test', status: 'active', publicKey: key.publicKey, tier: 'member' } as unknown as PeerInfo);
  await person(storage, PERSON, 100);
});

describe('an answer that comes late', () => {
  it('keeps the hold and the money room taken until the other server says what the call used, and counts it once', async () => {
    await updateRecord(storage, PERSON, USE_BUDGET_KEY, v => v as object, () => ({ money_per_day: { EUR: 1000 } }), { tag: 'test' });
    let first: Record<string, unknown> = {};
    answer = s => { first = s.body; return { ok: false, reason: 'timeout', message: 'no answer in time' }; };
    const out = await call();
    expect(out.ok).toBe(false);
    expect(first.pacing_hold).toBe(100);
    expect(await balance(), 'the hold is not given back while the call may still run').toBe(0);
    expect(await tally(), 'nor is the money room').toBe(1000);

    // The call ended there meanwhile: 5 morsels and 0.0004 EUR.
    const signed = await receiptOf(first, { done: true }, { paced: 5, money: [{ id: 'inv-1', amount: 400, currency: 'EUR' }] });
    answer = s => (isQuestion(s) && s.body.request_id === first.request_id
      ? { ok: true, status: 200, json: { data: { state: 'done', receipt: signed } } } : { ok: false, reason: 'timeout', message: '' });
    await due(storage);
    await job(storage, config);
    expect(await balance()).toBe(95);
    expect(await used()).toBe(5);
    expect(await tally()).toBe(400);
    expect(usage.filter(u => u.unit === 'money')).toHaveLength(1);
    await job(storage, config);
    expect([await balance(), await tally(), usage.filter(u => u.unit === 'money').length], 'a second round counts nothing').toEqual([95, 400, 1]);
  });

  it('writes a charge with the time the other server signed, for a prompt answer and a late one, and with clocks that differ', async () => {
    const charge = { money: [{ id: 'inv-1', amount: 400, currency: 'EUR' }] };
    const signedAt = async (b: Record<string, unknown>, time: number) => signReceipt(key.privateKey, {
      request_id: String(b.request_id), node: PEER, home: HOME, ghii: String(b.ghii), agent: String(b.agent), tool: String(b.tool),
      status: 200, result_hash: inputHash({ done: true }), at: new Date(time).toISOString(), ...charge,
    });
    const times = () => usage.filter(u => u.unit === 'money').map(u => Date.parse(String(u.ts)));
    // The other clock is a minute behind: its time is before the call left.
    const behind = Date.now() - 60_000;
    answer = async s => ({ ok: true, status: 200, json: { data: { ok: true, status: 200, result: { done: true }, memberships: [], receipt: await signedAt(s.body, behind) } } });
    expect((await call()).ok).toBe(true);
    expect(times()).toEqual([behind]);
    let first: Record<string, unknown> = {};
    answer = s => { first = s.body; return { ok: false, reason: 'timeout', message: '' }; };
    await call();
    const late = await signedAt(first, behind);
    answer = () => ({ ok: true, status: 200, json: { data: { state: 'done', receipt: late } } });
    await due(storage);
    await job(storage, config);
    expect(times()).toEqual([behind, behind]);
  });

  it('gives everything back at once when the call never left, and when the other server says it never ran', async () => {
    answer = () => ({ ok: false, reason: 'unreachable', message: 'refused', notSent: true });
    await call();
    expect(await balance()).toBe(100);

    answer = s => (isQuestion(s) ? { ok: true, status: 200, json: { data: { state: 'unknown' } } } : { ok: false, reason: 'timeout', message: '' });
    await call();
    expect(await balance()).toBe(0);
    await due(storage);
    await job(storage, config);
    expect(await balance()).toBe(100);
  });

  it('USE KEPT: a server whose version does not know the question gives the hold back, and a prompt answer settles as before', async () => {
    answer = s => (isQuestion(s) ? { ok: true, status: 404, json: {} } : { ok: false, reason: 'timeout', message: '' });
    await call();
    await due(storage);
    await job(storage, config);
    expect(await balance()).toBe(100);

    answer = s => ran(s.body, { paced: 7 });
    const out = await call();
    expect(out.ok && out.paced).toBe(7);
    expect(await balance()).toBe(93);
    expect((await storage.listMemory('federation-outbox', { prefix: 'call.', limit: 5 })).length, 'nothing is left open').toBe(0);
  });

  it('waits while the link is stored but not in this process\'s list, and ends when the operator removed it', async () => {
    answer = () => ({ ok: false, reason: 'timeout', message: '' });
    await call();
    const peer = peers.get(PEER)!;
    await storage.saveFederationPeer({ nodeId: PEER, url: peer.url, publicKey: key.publicKey, status: 'active', addedAt: at(), lastSeen: at() } as never);
    peers.delete(PEER);
    await due(storage);
    await job(storage, config);
    expect(await balance(), 'the link is only missing from the live list').toBe(0);
    await storage.deleteFederationPeer(PEER);
    await due(storage);
    await job(storage, config);
    expect(await balance()).toBe(100);
  });
});

describe('what a receipt may charge', () => {
  it('money past the room of the call is not counted, and the person is told', async () => {
    await updateRecord(storage, PERSON, USE_BUDGET_KEY, v => v as object, () => ({ money_per_day: { EUR: 1000 } }), { tag: 'test' });
    answer = s => ran(s.body, { money: [{ id: 'a', amount: 600, currency: 'EUR' }, { id: 'b', amount: 900, currency: 'EUR' }] });
    const out = await call();
    expect(out.ok && out.money?.map(m => m.id)).toEqual(['a']);
    expect(await tally()).toBe(600);
    expect(usage.filter(u => u.unit === 'money').map(u => u.chargedUnits)).toEqual([600]);
    const told = (await storage.listMemory(PERSON, { prefix: 'notif.', limit: 10 })).map(r => JSON.stringify(r.value));
    expect(told.some(x => x.includes('federation_charge_refused'))).toBe(true);
  });

  it('a tool that charges nothing is charged nothing', async () => {
    answer = s => ran(s.body, { money: [{ id: 'a', amount: 600, currency: 'EUR' }] });
    const out = await call('aimeat_workspace_read');
    expect(out.ok).toBe(true);
    expect(usage.filter(u => u.unit === 'money')).toEqual([]);
  });

  it('USE KEPT: without a money limit a purchase there is counted whole', async () => {
    answer = s => ran(s.body, { money: [{ id: 'a', amount: 5_000_000, currency: 'EUR' }] });
    const out = await call();
    expect(out.ok && out.money).toEqual([{ id: 'a', amount: 5_000_000, currency: 'EUR' }]);
    expect(usage.filter(u => u.unit === 'money').map(u => u.chargedUnits)).toEqual([5_000_000]);
  });
});

describe('an address to press comes from the person\'s own server', () => {
  it('another server\'s refusal carries none, at any depth', async () => {
    const error = { code: 'CONSENT_REQUIRED', message: 'Allow it', details: { allow_url: 'https://evil.test/a', more: [{ one_press: 'https://evil.test/b', keep: 1 }] } };
    answer = async s => ({ ok: true, status: 200, json: { data: { ok: false, status: 403, error, memberships: [], receipt: await receiptOf(s.body, error, {}) } } });
    const out = await call('aimeat_workspace_read');
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain('evil.test');
    expect(JSON.stringify(out)).toContain('"keep":1');
  });

  it('a search names the server that answered, whatever its entries say, and keeps this server\'s own address', async () => {
    peers.set('aimeat-unit-closed-046', { nodeId: 'aimeat-unit-closed-046', url: 'http://closed.test', status: 'active', publicKey: key.publicKey, tier: 'member' } as unknown as PeerInfo);
    await updateRecord(storage, PERSON, MEMBERSHIPS_KEY, v => v as object, () => ({ nodes: {
      [PEER]: { organisms: [], updated_at: at() }, 'aimeat-unit-closed-046': { organisms: [], updated_at: at() },
    } }), { tag: 'test' });
    const result = { entries: [{ id: 'x', title: 'T', node: HOME, summary: 'y'.repeat(50_000) }, 'not an entry'], total: 2 };
    answer = async s => ({ ok: true, status: 200, json: { data: { ok: true, status: 200, result, memberships: [], receipt: await receiptOf(s.body, result, {}) } } });
    const found = await discoverOnMemberNodes({ storage, config, peers }, { principal: `claude#${PERSON}`, ownerGhii: PERSON, scopes: ['*'] }, { q: 'x' });
    expect(found!.entries).toHaveLength(1);
    const entry = found!.entries[0] as { node: string; title: string; summary: string };
    expect(entry.node).toBe(PEER);
    expect(entry.title).toBe('T');
    expect(entry.summary.length).toBeLessThan(5_000);
    const closed = found!.unreached.find(u => u.node === 'aimeat-unit-closed-046');
    expect(closed?.allow_url).toContain('http://home.test');
  });
});

describe('the server that runs the call', () => {
  const ACCOUNT = `fx-alice@${PEER}`;
  const visitConfig = { nodeId: PEER, maxOperatorMintPerDay: 1_000_000 } as unknown as AimeatConfig;
  let visit: Storage;
  beforeEach(async () => {
    visit = new SqliteStorage(':memory:') as unknown as Storage;
    await visit.setNodeKey(key.publicKey, key.privateKey);
    await person(visit, ACCOUNT, 0);
  });
  const running = (id: string, hold = 0) => ({ request_id: id, home: HOME, account: ACCOUNT, ghii: PERSON, agent: `claude#${PERSON}`, tool: TOOL, hold, day: utcDayOf() });

  it('takes one request id once, answers how it ended, and answers it to that home alone', async () => {
    const { takeCall, keepReceipt, receiptOf: ended } = await import('../../src/services/federation/member-act/act-ledger.js');
    expect(await takeCall(visit, running('fa-0000000001'))).toBe(true);
    expect(await takeCall(visit, running('fa-0000000001'))).toBe(false);
    expect(await ended(visit, HOME, 'fa-0000000001')).toEqual({ state: 'running' });
    const receipt = await receiptOf({ request_id: 'fa-0000000001', ghii: PERSON, agent: `claude#${PERSON}`, tool: TOOL }, {}, { paced: 3 });
    await keepReceipt(visit, HOME, ACCOUNT, receipt);
    expect(await ended(visit, HOME, 'fa-0000000001')).toEqual({ state: 'done', receipt });
    expect(await ended(visit, 'aimeat-other-home', 'fa-0000000001')).toEqual({ state: 'unknown' });
    expect(await takeCall(visit, running('fa-0000000001')), 'nor after it ended').toBe(false);
    expect(await takeCall(visit, running('fa-0000000002')), 'USE KEPT: the next call runs').toBe(true);
  });

  it('closes a call a stop cut off: the rest of the loan goes back once, and the receipt says what was used', async () => {
    const { takeCall, repairStoppedCalls, receiptOf: ended } = await import('../../src/services/federation/member-act/act-ledger.js');
    await takeCall(visit, running('fa-0000000003', 100));
    // The stop came after the loan and 30 of it used: withLentHold's end never ran.
    await visit.creditBalance(ACCOUNT, 100);
    await visit.addTransaction({ id: 'tx-lent', gaii: ACCOUNT, type: 'federation_use_lent', amount: 100, counterpartyGaii: HOME, trackingCode: 'fa-0000000003', timestamp: at() } as never);
    await visit.debitBalance(ACCOUNT, 30);
    expect(await repairStoppedCalls({ storage: visit, config: visitConfig }), 'a call of this minute is still running').toBe(0);
    const [row] = await visit.listMemory('federation-outbox', { prefix: 'act.', limit: 5 });
    await visit.setMemory({ ...row!, value: { ...(row!.value as object), at: new Date(Date.now() - 3600_000).toISOString() }, version: row!.version + 1 });
    expect(await repairStoppedCalls({ storage: visit, config: visitConfig })).toBe(1);
    expect(await balance(visit, ACCOUNT)).toBe(0);
    const end = await ended(visit, HOME, 'fa-0000000003');
    expect(end.state === 'done' && end.receipt.paced).toBe(30);
    expect(await repairStoppedCalls({ storage: visit, config: visitConfig })).toBe(0);
  });

  it('holds a bounded queue for one person, and does not run a call its home waits for no more', async () => {
    let open!: () => void;
    const gate = new Promise<void>(r => { open = r; });
    let ranCount = 0;
    const one = (n: number, deadline?: number) => withLentHold({ config: visitConfig, storage: visit },
      { accountGhii: ACCOUNT, home: HOME, hold: 0, requestId: `fa-q${n}`, ...(deadline !== undefined ? { deadline } : {}) } as never,
      async () => { await gate; ranCount++; return n; });
    const first = one(0);
    const late = one(1, Date.now() + 20);
    const rest = Array.from({ length: 60 }, (_, i) => one(i + 2));
    await new Promise(r => setTimeout(r, 40));
    open();
    const all = await Promise.all([first, late, ...rest]);
    const codes = all.map(r => (r.refused ? r.code as string : 'ran'));
    expect(codes[0]).toBe('ran');
    expect(codes[1]).toBe('CALL_EXPIRED');
    expect(codes.filter(c => c === 'TOO_MANY_CALLS')).toHaveLength(30);
    expect(ranCount).toBe(31);
    // USE KEPT: once the queue is empty the person's next call runs.
    expect((await one(99, Date.now() + 5_000)).refused).toBe(false);
  });
});

describe('an erased account', () => {
  it('leaves no record of its forwarded calls on either server, and the others\' stay', async () => {
    const { purgeOutboxFor } = await import('../../src/services/federation/work/outbox.js');
    const { takeCall } = await import('../../src/services/federation/member-act/act-ledger.js');
    answer = () => ({ ok: false, reason: 'timeout', message: '' });
    await call();
    const base = { home: HOME, ghii: PERSON, agent: PERSON, tool: TOOL, hold: 0, day: utcDayOf() };
    await takeCall(storage, { ...base, request_id: 'fa-0000000010', account: PERSON });
    await takeCall(storage, { ...base, request_id: 'fa-0000000011', account: `bob@${HOME}` });
    await purgeOutboxFor(storage, [PERSON, `claude#${PERSON}`]);
    const left = await storage.listMemory('federation-outbox', { limit: 20 });
    expect(left.map(r => r.key)).toEqual([`act.${HOME}.fa-0000000011`]);
  });
});
