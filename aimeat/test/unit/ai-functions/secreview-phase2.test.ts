/**
 * @file test/unit/ai-functions/secreview-phase2.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The security review of AI functions phase 2, findings 2 and 3, on real storage:
 *   a workflow body runs only for its account's own side, judged from the principal and never from
 *   the session's ownerGhii; ctx.ai.fn started by another account runs no workflow or extension
 *   body; an update plan started by someone outside the account runs no tests in its name.
 *   (Finding 1, the function step's input_key read, is in e2e-ai-functions-compose.ts 8b.)
 *   A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/secreview-phase2.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (security review of AI functions phase 2).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from '../postgres-arm.js';
import { createStorage } from '../../../src/storage/storage-factory.js';
import type { Storage } from '../../../src/storage/interface.js';
import type { AimeatConfig } from '../../../src/config.js';
import { functionRecords, rowFor, upsertRow } from '../../../src/services/ai-functions-record/store.js';
import { checkDefinition, type AiFunctionDefinition, type AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';
import { runAiFunction, FunctionRunError } from '../../../src/services/ai-functions/run.js';
import { buildExtensionFnCall } from '../../../src/services/ai-functions/ext-fn.js';
import { startUpdatePlans, plansFor } from '../../../src/services/ai-functions/internal/plan.js';
import { principalCaller } from '../../../src/services/caller-facts.js';
import { writeCached } from '../../../src/services/ai-functions/internal/cache.js';
import { serviceNamespaceOf } from '../../../src/services/service-records.js';

requirePostgresWhenAsked('ai-functions-secreview-phase2');

const SQLITE_PATH = `./test/.aifn-secreview2-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-aifnsec2-001';
const config = { nodeId: NODE, capabilityPublishing: 'self_only' } as unknown as AimeatConfig;
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } } }
});

const IO = { input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } } };
const defOf = (raw: Record<string, unknown>): AiFunctionDefinition => {
  const r = checkDefinition({ title: 'T', summary: 'S', ...IO, ...raw });
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

/** A function record and its row, written as the store writes them, with no reference check. */
async function plant(storage: Storage, owner: string, def: AiFunctionDefinition): Promise<AiFunctionRecord> {
  const ghii = `${owner}@${NODE}`;
  const now = new Date().toISOString();
  const rec: AiFunctionRecord = { spec: 'aimeat.ai-function/v1', name: def.name, ownerGhii: ghii, current: def.version, versions: [{ version: def.version, def, publishedAt: now, publishedBy: ghii }], createdAt: now, updatedAt: now };
  await functionRecords(storage).put(ghii, def.name, rec);
  await upsertRow(storage, rowFor(owner, ghii, def, { visibility: 'private', status: 'active', now }));
  return rec;
}

const sessionOf = (principal: string, ownerGhii: string) => ({ principal, ownerGhii, payer: principalCaller(principal).payer, visitor: false, anonymous: false });
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'RAN'; } catch (err) { return err instanceof FunctionRunError ? err.code : String(err); } };

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const prov = () => provs.find(x => x.name === backend);

  it('finding 3: a session built for another owner\'s account does not run that owner\'s workflow body', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`;
    const rec = await plant(p.storage, alice, defOf({ name: 'wfbody', version: '1.0.0', body: { kind: 'workflow', workflow: 'shout', version: 1, output_key: 'o.{run}' } }));
    const operator = `op${randomUUID().slice(0, 8)}@${NODE}`;
    const forged = sessionOf(operator, `${alice}@${NODE}`);
    expect(await codeOf(runAiFunction({ storage: p.storage, config }, { session: forged, ai: { caller: 'owner' }, aiAllowed: true }, rec, { text: 'x' }))).toBe('BODY_RUNS_IN_OWNER_ACCOUNT');
    // The account's own side passes the check (and stops at the engine, which this test does not start).
    const own = sessionOf(`${alice}@${NODE}`, `${alice}@${NODE}`);
    expect(await codeOf(runAiFunction({ storage: p.storage, config }, { session: own, ai: { caller: 'owner' }, aiAllowed: true }, rec, { text: 'x' }))).toBe('WORKFLOW_ENGINE_OFF');
  });

  it('finding 2: ctx.ai.fn started by another account runs no workflow body; the owner\'s agent does', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`;
    const ghii = `${alice}@${NODE}`;
    await plant(p.storage, alice, defOf({ name: 'wfbody', version: '1.0.0', body: { kind: 'workflow', workflow: 'shout', version: 1, output_key: 'o.{run}' } }));
    const build = buildExtensionFnCall({ storage: p.storage, config });
    const ref = `aifn:${alice}/wfbody`;
    const other = await build({ extName: 'tools', installerGhii: ghii, caller: { gaii: `bob@${NODE}`, kind: 'owner' } })(ref, { text: 'x' });
    expect(other).toMatchObject({ ok: false, code: 'BODY_RUNS_IN_OWNER_ACCOUNT' });
    const visitor = await build({ extName: 'tools', installerGhii: ghii, caller: { gaii: ghii, kind: 'party' } })(ref, { text: 'x' });
    expect(visitor).toMatchObject({ ok: false, code: 'BODY_RUNS_IN_OWNER_ACCOUNT' });
    const agent = await build({ extName: 'tools', installerGhii: ghii, caller: { gaii: `claude#${ghii}`, kind: 'agent' } })(ref, { text: 'x' });
    expect(agent).toMatchObject({ ok: false, code: 'WORKFLOW_ENGINE_OFF' });
  });

  it('a cache record ends with its last entry, so a removed function leaves no cache in a caller\'s account', async () => {
    const p = prov(); if (!p) return;
    const caller = `carol${randomUUID().slice(0, 8)}@${NODE}`;
    await writeCached(p.storage, caller, 'k1', { hash: 'h', version: '1.0.0#x', fingerprint: 'f', ttlSeconds: 7200, model: 'm', result: { upper: 'A' } });
    const rec = await p.storage.getMemory(serviceNamespaceOf(caller), 'aifn-cache.k1');
    expect(rec?.ttlHours).toBe(2);
  });

  it('finding 3: an update plan published from outside the account runs no tests and says so', async () => {
    const p = prov(); if (!p) return;
    const alice = `alice${randomUUID().slice(0, 8)}`;
    const ghii = `${alice}@${NODE}`;
    await plant(p.storage, alice, defOf({ name: 'inner', version: '1.1.0', prompt: 'x' }));
    await plant(p.storage, alice, defOf({ name: 'outer', version: '1.0.0', body: { kind: 'extension', extension: 'tools', action: 'go' }, calls: [{ function: `aifn:${alice}/inner`, version: '1.0.0' }] }));
    const started = await startUpdatePlans({ storage: p.storage, config }, { principal: `op@${NODE}`, ownerGhii: ghii, aiAllowed: true }, `aifn:${alice}/inner`, '1.1.0');
    expect(started.map(s => s.status)).toEqual(['needs-review']);
    const [plan] = await plansFor(p.storage, ghii, 'outer');
    expect(plan?.status).toBe('needs-review');
    expect(plan?.reason).toContain('outside this account');
  });
});
