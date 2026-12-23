/**
 * @file test/unit/backup-computers-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approved computers of an account when two requests meet
 *   (services/backup-computers/ops.ts), on both storage backends:
 *   1. a computer removed while its start of an export is under way leaves no export behind;
 *   2. approvals made at the same moment give an account at most ten computers.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/backup-computers-concurrent.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';

// The export's build is not under test: a job that is written at all is the defect.
vi.mock('../../src/services/owner-export/runner.js', () => ({
  EXPORT_DOMAIN: 'owner-export', kickExports: () => {}, cancelRunning: () => false,
}));
vi.mock('../../src/services/notify.js', () => ({ notify: async () => {} }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { approveComputer, listComputers, removeComputer, startBackup, takeKey, verifyComputer } = await import('../../src/services/backup-computers/ops.js');
const { dequeue, readExportJob } = await import('../../src/services/owner-export/job-store.js');
type Storage = import('../../src/storage/interface.js').Storage;

requirePostgresWhenAsked('backup-computers-concurrent');

const SQLITE_PATH = `./test/.backup-computers-${process.pid}.db`;
const EXPORT_DIR = `./test/.backup-computers-exports-${process.pid}`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-bkpcomputers-001';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const f of [SQLITE_PATH, `${SQLITE_PATH}-wal`, `${SQLITE_PATH}-shm`]) if (existsSync(f)) rmSync(f, { force: true });
  rmSync(EXPORT_DIR, { recursive: true, force: true });
});

async function person(storage: Storage, tag: string) {
  const owner = `${tag}${randomBytes(4).toString('hex')}`;
  const at = new Date(Date.now() - 60_000).toISOString();
  await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: owner, nodeId: NODE, ghii: `${owner}@${NODE}`, displayName: owner, verificationLevel: 0,
    ownerName: owner, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
  } as never);
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', exportDir: EXPORT_DIR };
  return { owner, deps: { storage, config }, caller: callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] }, NODE, storage) };
}
type Person = Awaited<ReturnType<typeof person>>;

const proof = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

async function connect(p: Person, name: string) {
  const { verifier, challenge } = proof();
  const a = await approveComputer(p.deps, p.caller, { name, challenge });
  if (!a.ok) throw new Error(a.message);
  const id = (a.data.computer as { id: string }).id;
  const k = await takeKey(p.deps, { owner: p.owner, id }, { code: String(a.data.code), code_verifier: verifier });
  if (!k.ok) throw new Error(k.message);
  return { id, key: String(k.data.key) };
}

describe('approved computers when two requests meet', () => {
  it('a computer removed while its start of an export is under way leaves no export behind', async () => {
    const left: Record<string, string> = {};
    for (const { name, storage } of provs) {
      const p = await person(storage, 'race');
      const ghii = `${p.owner}@${NODE}`;
      const pc = await connect(p, 'Desk');
      // The request's key is checked, and the person removes the computer before the job is written.
      const v = await verifyComputer(p.deps, { authorization: `Bearer ${pc.key}`, owner: p.owner, id: pc.id });
      if (!v.ok) throw new Error(v.message);
      expect((await removeComputer(p.deps, p.caller, pc.id)).ok).toBe(true);
      await startBackup(p.deps, v.ctx, { parts: ['memories'] });
      const job = await readExportJob(storage, ghii);
      if (job && job.state !== 'cancelled') left[name] = job.state;
      if (job) await dequeue(storage, NODE, job.id);
      await storage.deleteOwner(p.owner);
    }
    expect(left, 'exports of a removed computer').toEqual({});
  }, 60_000);

  it('approvals made at the same moment give an account at most ten computers', async () => {
    const over: Record<string, number> = {};
    for (const { name, storage } of provs) {
      const p = await person(storage, 'ten');
      const made = await Promise.all(Array.from({ length: 15 }, async (_, i) => {
        const pr = proof();
        const a = await approveComputer(p.deps, p.caller, { name: `PC ${i}`, challenge: pr.challenge });
        return a.ok ? { id: (a.data.computer as { id: string }).id, code: String(a.data.code), verifier: pr.verifier } : null;
      }));
      for (const m of made) if (m) await takeKey(p.deps, { owner: p.owner, id: m.id }, { code: m.code, code_verifier: m.verifier });
      const list = await listComputers(p.deps, p.caller);
      const count = list.ok ? (list.data.computers as unknown[]).length : -1;
      if (count > 10) over[name] = count;
      await storage.deleteOwner(p.owner);
    }
    expect(over, 'computers that hold a key, past the limit of ten').toEqual({});
  }, 60_000);
});
