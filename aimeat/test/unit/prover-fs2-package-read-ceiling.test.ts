/**
 * @file test/unit/prover-fs2-package-read-ceiling.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package shared with a person for free reads through their home server also when the
 *   settlement ceiling the other server set for that home leaves less room than the person's balance: the
 *   read uses no morsels, so the ceiling has nothing to count. Nor does the read take the morsels a call
 *   beside it needs (security review portion 46, change-prover run).
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fs2-package-read-ceiling.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { it, expect, vi, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

const HOME = 'aimeat-unit-home-fs2c';
const VISIT = 'aimeat-unit-visit-fs2c';
const PERSON = `alice@${HOME}`;
const ACCOUNT = `fx-alice@${VISIT}`;
const at = () => new Date().toISOString();

type Body = Record<string, unknown>;
let answer: (b: Body) => Promise<unknown>;
vi.mock('../../src/utils/peer-fetch.js', async (orig) => ({
  ...(await orig<object>()),
  peerFetch: async (_url: string, init: { body: string }) => answer(JSON.parse(init.body) as Body),
}));
vi.mock('../../src/services/federation/member-act/internal/consent.js', async (orig) => ({ ...(await orig<object>()), hasActConsent: async () => true }));
vi.mock('../../src/services/identity/person-store.js', async (orig) => ({ ...(await orig<object>()), homeLogOf: async () => ({ id: undefined }) }));

const { forwardToolCall } = await import('../../src/services/federation/member-act/forward.js');
const { signReceipt, inputHash } = await import('../../src/services/federation/member-act/wire.js');
const { withLentHold } = await import('../../src/services/federation/member-act/internal/pacing.js');
const { writePeerSettlementCeiling } = await import('../../src/services/settlement-ceiling.js');

let home: Storage;
let visit: Storage;
let key: { publicKey: string; privateKey: string };
let runs = 0;

async function person(s: Storage, ghii: string, balance: number): Promise<void> {
  const [name, node] = ghii.split('@') as [string, string];
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at() } as never);
  await s.createGHII({ username: name, nodeId: node, ghii, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at(), updatedAt: at(), morselBalance: balance } as never);
}
const send = (tool: string, input: Record<string, unknown>) => forwardToolCall(
  { storage: home, config: { nodeId: HOME, baseUrl: 'http://home.test', federationTimeoutMs: 1000 } as AimeatConfig,
    peers: new Map([[VISIT, { nodeId: VISIT, url: 'http://visit.test', status: 'active', publicKey: key.publicKey, tier: 'member' } as unknown as PeerInfo]]) },
  { principal: `claude#${PERSON}`, ownerGhii: PERSON, scopes: ['*'] },
  { node: VISIT, tool, input });
const read = () => send('aimeat_datapackage_export', { ref: 'pkg:bob/towns', resource: 'rows', format: 'json' });

beforeEach(async () => {
  runs = 0;
  key = await generateKeyPair();
  const own = await generateKeyPair();
  home = new SqliteStorage(':memory:') as unknown as Storage;
  visit = new SqliteStorage(':memory:') as unknown as Storage;
  await home.setNodeKey(own.publicKey, own.privateKey);
  await person(home, PERSON, 1000);
  await person(visit, ACCOUNT, 0);
  // The other server, as act.ts runs a call: the hold the body carries is lent, then the tool runs.
  answer = async b => {
    const ran = await withLentHold({ config: { nodeId: VISIT, maxOperatorMintPerDay: 10_000 } as AimeatConfig, storage: visit },
      { accountGhii: ACCOUNT, home: HOME, hold: Number(b.pacing_hold ?? 0), requestId: String(b.request_id) },
      async () => { runs++; return { rows: ['Kemi'] }; });
    if (ran.refused) return { ok: true, status: ran.status, json: { ok: false, error: { code: ran.code, message: ran.message } } };
    const receipt = await signReceipt(key.privateKey, {
      request_id: String(b.request_id), node: VISIT, home: HOME, ghii: String(b.ghii), agent: String(b.agent), tool: String(b.tool),
      status: 200, result_hash: inputHash(ran.result), at: at(), paced: ran.paced,
    });
    return { ok: true, status: 200, json: { data: { ok: true, status: 200, result: ran.result, memberships: [], receipt } } };
  };
});

it('a free read runs when the other server takes at most 500 morsels a day from this home', async () => {
  await writePeerSettlementCeiling(visit, HOME, 500, 'op');
  const out = await read();
  expect(out).toMatchObject({ ok: true, result: { rows: ['Kemi'] } });
  expect(runs).toBe(1);
  expect((await home.getGHII(PERSON))?.morselBalance, 'nothing was used').toBe(1000);
});

it('a free read on its way leaves the person\'s morsels to a pacing call beside it', async () => {
  const run = answer;
  let arrived: () => void = () => {};
  let release: () => void = () => {};
  const reading = new Promise<void>(r => { arrived = r; });
  const held = new Promise<void>(r => { release = r; });
  let appHold: unknown;
  answer = async b => {
    if (b.tool === 'aimeat_datapackage_export') { arrived(); await held; } else appHold = b.pacing_hold;
    return run(b);
  };
  const first = read();
  await reading;
  await send('aimeat_app_tool_invoke', { owner: 'bob', app: 'a.html', tool: 't' });
  release();
  expect(await first).toMatchObject({ ok: true });
  expect(appHold, 'the morsels the app tool may use').toBe(1000);
});
