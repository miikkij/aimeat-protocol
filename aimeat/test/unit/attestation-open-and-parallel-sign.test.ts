/**
 * @file attestation-open-and-parallel-sign.test.ts
 * @description Two rules of the co-signed record (src/services/attestation/attestation.ts, routes/attestations.ts):
 *   - `verified` is true only for a complete record; an open one answers false with who has signed and
 *     who is missing (security review portion 66, F-bf4924ce53);
 *   - signatures that arrive at the same moment are all kept, and the last one completes the record
 *     (F-86e6e7cb78).
 *   The public read is driven through the real router over HTTP, on real in-memory SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/attestation-open-and-parallel-sign.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { attestationsRouter } from '../../src/routes/attestations.js';
import {
  createAttestation, getAttestation, signAttestation, verifyAttestation, attestMessage, type AttestationRecord,
} from '../../src/services/attestation/attestation.js';

const NODE = 'aimeat-test-001-attest-open';
const NAMES = ['alice', 'bob', 'carol'] as const;
const [ALICE, BOB, CAROL] = NAMES.map((n) => `${n}@${NODE}`);
const config = { nodeId: NODE } as AimeatConfig;
const keys: Record<string, string> = {};
let storage: Storage;
let server: Server;
let base = '';

beforeAll(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of NAMES) {
    const kp = await generateKeyPair();
    keys[`${name}@${NODE}`] = kp.privateKey;
    await storage.createOwner({ name, displayName: name, publicKey: kp.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
  const app = express();
  app.use(express.json());
  app.use(attestationsRouter(config, storage));
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  setThisNodeId(null);
  await new Promise((done) => { server.close(done); });
});

const create = (parties: string[]) => createAttestation(storage, config, { payload: { deed: 'trade', amount: 3 }, parties, creatorIdentity: parties[0] });
const signAs = async (att: AttestationRecord, who: string) => signAttestation(storage, config, {
  id: att.id, signerIdentity: who, signature: await sign(keys[who], attestMessage(att.id, att.payloadHash)),
});
interface Answer { attestation: AttestationRecord; verified: boolean; signed?: string[]; missing?: string[] }
const read = async (id: string): Promise<Answer> => {
  const res = await fetch(`${base}/v1/attestations/${id}`, { headers: { Accept: 'application/json' } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Answer }).data;
};

describe('the public read of an open record', () => {
  it('is not verified while nobody has signed, and names everybody as missing', async () => {
    const att = await create([ALICE, BOB]);
    const answer = await read(att.id);
    expect(answer.attestation.state).toBe('open');
    expect(answer.verified).toBe(false);
    expect(answer.signed).toEqual([]);
    expect(answer.missing).toEqual([ALICE, BOB]);
  });

  it('is not verified after one of two signatures, and says who signed and who is missing', async () => {
    const att = await create([ALICE, BOB]);
    await signAs(att, BOB);
    const answer = await read(att.id);
    expect(answer.verified).toBe(false);
    expect(answer.signed).toEqual([BOB]);
    expect(answer.missing).toEqual([ALICE]);
  });

  it('does not list a party as signed when the stored signature does not hold', async () => {
    const att = await create([ALICE, BOB]);
    const stored = await signAs(att, ALICE);
    stored.signatures[BOB] = { ...stored.signatures[ALICE] };
    expect(await verifyAttestation(storage, stored)).toBe(false);
    const rec = await storage.getMemory('sys:attest', `attestation.${att.id}`);
    await storage.setMemory({ ...rec!, value: stored as unknown as Record<string, unknown>, version: rec!.version + 1 });
    const answer = await read(att.id);
    expect(answer.signed).toEqual([ALICE]);
    expect(answer.missing).toEqual([BOB]);
  });

  it('keeps the complete record verified, with no missing party', async () => {
    const att = await create([ALICE, BOB, CAROL]);
    for (const who of [ALICE, BOB, CAROL]) await signAs(att, who);
    const answer = await read(att.id);
    expect(answer.attestation.state).toBe('complete');
    expect(answer.verified).toBe(true);
    expect(answer.signed).toEqual([ALICE, BOB, CAROL]);
    expect(answer.missing).toEqual([]);
  });
});

describe('signatures that arrive at the same moment', () => {
  it('are all kept, and the record completes', async () => {
    for (let round = 0; round < 5; round++) {
      const att = await create([ALICE, BOB, CAROL]);
      await Promise.all([ALICE, BOB, CAROL].map((who) => signAs(att, who)));
      const stored = await getAttestation(storage, att.id);
      expect(Object.keys(stored.signatures).sort()).toEqual([ALICE, BOB, CAROL].sort());
      expect(stored.state).toBe('complete');
      expect(stored.completedAt).toBeTruthy();
      expect(await verifyAttestation(storage, stored)).toBe(true);
    }
  });

  it('of one party store one signature and refuse the other', async () => {
    const att = await create([ALICE, BOB]);
    const both = await Promise.allSettled([signAs(att, ALICE), signAs(att, ALICE)]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as { code?: string }).code).toBe('ALREADY_SIGNED');
    expect(Object.keys((await getAttestation(storage, att.id)).signatures)).toEqual([ALICE]);
  });
});

describe('the refusals of a signature stay as they were', () => {
  it('unknown record 404, not a party 403, bad signature 422, complete record 409, and nothing is written', async () => {
    const codeOf = (p: Promise<unknown>) => p.then(() => 'accepted', (e: { code: string; statusCode: number }) => `${e.statusCode} ${e.code}`);
    const att = await create([ALICE, BOB]);
    expect(await codeOf(signAs({ ...att, id: 'att-none' }, ALICE))).toBe('404 ATTESTATION_NOT_FOUND');
    expect(await storage.getMemory('sys:attest', 'attestation.att-none')).toBeNull();
    expect(await codeOf(signAs(att, CAROL))).toBe('403 NOT_A_PARTY');
    expect(await codeOf(signAttestation(storage, config, { id: att.id, signerIdentity: ALICE, signature: await sign(keys[BOB], attestMessage(att.id, att.payloadHash)) }))).toBe('422 BAD_SIGNATURE');
    expect((await getAttestation(storage, att.id)).signatures).toEqual({});
    await signAs(att, ALICE);
    await signAs(att, BOB);
    expect(await codeOf(signAs(att, ALICE))).toBe('409 ATTESTATION_COMPLETE');
  });
});
