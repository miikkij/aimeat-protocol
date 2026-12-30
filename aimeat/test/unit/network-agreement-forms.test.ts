/**
 * @file test/unit/network-agreement-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The partner hub's part of a network agreement is read by its form: an answer whose role map
 *   or time has another type is refused and the proposal waits on, a signed agreement with a side of
 *   another form is a refusal and no crash, and an ending counts whatever time it names.
 * @usage cd aimeat && pnpm exec vitest run test/unit/network-agreement-forms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-8).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import {
  AGREEMENT_END_KIND, AGREEMENT_KIND, getAgreement, putAgreement, readAgreement, signAgreement, type AgreementRecord,
} from '../../src/services/federation/network/agreement.js';
import { receiveAnswer, receiveEnd } from '../../src/services/federation/network/agreement-hub.js';

const ID = 'agr-forms0001';
const HERE = 'node-a';
const THERE = 'node-b';
const MAP = { sisainen: 'sisainen' };
const term = new Date(Date.now() + 90 * 86_400_000).toISOString();
let s: SqliteStorage;
let ours: { publicKey: string; privateKey: string };
let theirs: { publicKey: string; privateKey: string };
const deps = () => ({ storage: s, config: { nodeId: HERE, baseUrl: 'https://a.example', federationTimeoutMs: 100 } }) as never;
const keyOf = (k: { publicKey: string; privateKey: string }) => ({ getNodeKey: async () => k }) as never;

const sides = (their: Record<string, unknown> = {}, our: Record<string, unknown> = {}) => [
  { network: 'neta', hub: HERE, hub_url: 'https://a.example', hub_key: ours.publicKey, hub_pq_key: null, map: MAP, ...our },
  { network: 'netb', hub: THERE, hub_url: 'https://b.example', hub_key: theirs.publicKey, hub_pq_key: null, map: MAP, ...their },
];
const textOf = (over: Record<string, unknown> = {}) => JSON.stringify({ kind: AGREEMENT_KIND, id: ID, version: 1, valid_until: term, at: new Date().toISOString(), sides: sides(), ...over });
const record = async (): Promise<AgreementRecord> => (await getAgreement(s, ID))!;
const answer = async (over: Record<string, unknown>) => {
  const text = textOf(over);
  return receiveAnswer(deps(), { kind: 'answer', from: THERE, record: await record(), body: { agreement_id: ID, decision: 'approve', text, ...(await signAgreement(keyOf(theirs), text))! } });
};

beforeEach(async () => {
  s = new SqliteStorage(':memory:');
  [ours, theirs] = [await generateKeyPair(), await generateKeyPair()];
  await s.setNodeKey(ours.publicKey, ours.privateKey);
  await putAgreement(s, ID, () => ({
    id: ID, network: 'neta', partner: { network: 'netb', hub: THERE, hub_url: 'https://b.example', hub_key: theirs.publicKey }, state: 'proposed', outgoing: true,
    our_map: MAP, valid_until: term, proposed_at: new Date().toISOString(),
  }));
});
afterEach(() => { s.close(); });

describe('the partner hub\'s answer', () => {
  it.each([
    ['a map that is a text', { map: 'all' }], ['a map that is a list', { map: ['sisainen'] }], ['a map to a number', { map: { sisainen: 5 } }],
    ['no map', { map: undefined }], ['an empty map', { map: {} }], ['a map of too many roles', { map: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`r${i}`, 'x'])) }],
    ['an address that is a number', { hub_url: 5 }],
  ])('with %s is refused, and the proposal waits on', async (_what, side) => {
    expect(await answer({ sides: sides(side) })).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    expect(await record()).toMatchObject({ state: 'proposed' });
    expect(await answer({})).toMatchObject({ ok: true, state: 'active' });
  });

  it.each([['a number', 5], ['no time', 'soon'], ['missing', undefined]])('whose time is %s is refused, and the proposal waits on', async (_what, at) => {
    expect(await answer({ at })).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    expect((await record()).state).toBe('proposed');
  });

  it('that fits makes the agreement active, with the partner\'s map and time', async () => {
    const at = new Date().toISOString();
    expect(await answer({ at, later_field: { a: 1 } })).toMatchObject({ ok: true, state: 'active' });
    expect(await record()).toMatchObject({ state: 'active', their_map: MAP, decided_at: at });
  });
});

describe('a signed agreement', () => {
  const read = async (over: Record<string, unknown>) => {
    const text = textOf(over);
    const signatures = { [HERE]: (await signAgreement(keyOf(ours), text))!, [THERE]: (await signAgreement(keyOf(theirs), text))! };
    return readAgreement({ text, signatures }, { network: 'neta', hub: HERE, hubKey: ours.publicKey });
  };

  it('with a side of another form is a refusal', async () => {
    const [mine, partner] = sides();
    for (const bad of [[null, mine], [mine, null], [mine, 'x'], [mine, { ...partner, hub_key: 5 }], [mine, { ...partner, network: {} }], [mine, { ...partner, map: 5 }], [{ ...mine, map: null }, partner], [mine, { ...partner, hub_pq_key: {} }]]) {
      expect(await read({ sides: bad })).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR' });
    }
  });

  it('that fits is read, whichever side comes first', async () => {
    const [mine, partner] = sides();
    for (const both of [[mine, partner], [partner, mine]]) expect(await read({ sides: both })).toMatchObject({ ok: true, mine: { hub: HERE }, theirs: { hub: THERE } });
  });
});

describe('the partner hub\'s ending', () => {
  it.each([['a time', new Date(Date.now() - 1000).toISOString()], ['a number', 5], ['an object', { a: 1 }]])('that names %s ends the agreement, with a time that can be read', async (_what, at) => {
    await answer({});
    const text = JSON.stringify({ kind: AGREEMENT_END_KIND, id: ID, hub: THERE, at });
    const end = { text, ...(await signAgreement(keyOf(theirs), text))! };
    expect(await receiveEnd(deps(), { kind: 'end', from: THERE, record: await record(), body: { agreement_id: ID, end } })).toMatchObject({ ok: true, state: 'ended' });
    const rec = await record();
    expect(rec.state).toBe('ended');
    expect(typeof rec.ended_at).toBe('string');
    expect(Number.isFinite(Date.parse(rec.ended_at!))).toBe(true);
    if (typeof at === 'string') expect(rec.ended_at).toBe(at);
  });
});
