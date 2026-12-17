/**
 * @file test/unit/publication-outsider-trial-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover run on 79a4f600e9 and 8e4e7400e2 (session cc-jouni-fedauth-p5):
 *   1. an account marked an outsider after it made a publication still has the node sign use rights for it;
 *   2. uninstalling an extension removes the trial record it accumulated in the provider's memory.
 *   Both backends when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publication-outsider-trial-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial, from the change-prover run; the outsider test also covers posting a change, a
 *     feedback status and revoking, which stays the account's own.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { createPublication, issueCredential, postChange, feedbackUpdate, revokeCredential } from '../../src/services/federation/publications/publisher.js';
import { markExternal } from '../../src/services/account/external.js';
import { takeTrialCall } from '../../src/services/extension-access/trial.js';
import { uninstallExtension } from '../../src/services/extension/lifecycle.js';

requirePostgresWhenAsked('publication-outsider-trial-prover');

const SQLITE_PATH = `./test/.publication-outsider-trial-prover-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'p5node-prover';

const provs: Array<{ name: string; storage: Storage }> = [];
beforeAll(async () => {
  const nodeKey = await generateKeyPair();
  const s = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  await s.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  provs.push({ name: 'sqlite', storage: s });
  if (PG_URL) {
    const p = await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL });
    await p.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
    provs.push({ name: 'postgres-kysely', storage: p });
  }
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) rmSync(p); }
});

const deps = (storage: Storage) => ({ storage, config: { nodeId: NODE, federationTimeoutMs: 500 } });
const stamp = () => randomBytes(4).toString('hex');

for (const name of ['sqlite', 'postgres-kysely']) {
  describe(`publication outsider and trial on ${name}`, () => {
    const st = () => provs.find(p => p.name === name)?.storage;

    it('an account marked an outsider after it made a publication gets no use right signed in the node\'s name', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const o = `carol${stamp()}`;
      const made = await createPublication(deps(storage), o, { id: 'manual', title: 'M' });
      expect((made as { ok: boolean }).ok).toBe(true);
      // The account accepts an invitation that makes it an outsider (routes/invite-accept.ts, signed-in branch).
      await markExternal(storage, o, { days: 30, organismId: 'org-1' });
      // Designed refusal for a new publication, as the change ships it.
      const again = await createPublication(deps(storage), o, { id: 'second', title: 'S' });
      expect((again as { code?: string }).code).toBe('EXTERNAL_ACCOUNT');
      const holder = await generateKeyPair();
      const issued = await issueCredential(deps(storage), o, { publications: ['manual'], holder_key: holder.publicKey, days: 30 });
      expect((issued as { ok: boolean; code?: string }).ok ? 'signed' : (issued as { code?: string }).code).toBe('EXTERNAL_ACCOUNT');
      const posted = await postChange(deps(storage), o, 'manual', { title: 'v2' });
      expect((posted as { code?: string }).code).toBe('EXTERNAL_ACCOUNT');
      const answered = await feedbackUpdate(deps(storage), o, 'manual', 'x', { status: 'read' });
      expect((answered as { code?: string }).code).toBe('EXTERNAL_ACCOUNT');
      // Ending a use right signs nothing, so it stays the account's own.
      const revoked = await revokeCredential(deps(storage), o, 'manual', 'serial-x');
      expect((revoked as { ok: boolean }).ok).toBe(true);
    });

    it('uninstalling an extension removes the trial record it kept in the provider\'s memory', async (t) => {
      const storage = st(); if (!storage) return t.skip();
      const owner = `prov${stamp()}`;
      const ext = `trialext${stamp()}`;
      await storage.createExtension({
        name: ext, version: '1.0.0', description: 'x', author: owner, status: 'active', requiredApis: [],
        actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async function(){ return {}; }',
          commercial: { payMoney: { amount: 1_000_000, currency: 'EUR' }, trial: { calls: 2, perDay: 3 } } }],
        config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
        installedBy: owner, installedAt: new Date().toISOString(),
      } as never);
      const t1 = await takeTrialCall(storage, `${owner}@${NODE}`, ext, 'run', { calls: 2, perDay: 3 }, `bot#bob@${NODE}`);
      expect(t1.ok).toBe(true);
      expect(await storage.getMemory(`${owner}@${NODE}`, `ext.trial.${ext}.run`)).not.toBeNull();
      expect(await uninstallExtension({ storage, config: { nodeId: NODE } as never }, ext)).toBe(true);
      const left = await storage.getMemory(`${owner}@${NODE}`, `ext.trial.${ext}.run`);
      expect(left?.value ?? null, 'the trial record of the uninstalled extension').toBeNull();
    });
  });
}
