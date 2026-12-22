/**
 * @file test/unit/capability-account-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person leaves in the capability registry, on both providers: the calls their
 *   account made in other people's capabilities, the vouches it gave, and the entries one of its
 *   agents made. All of it is in the person's data export and goes with the account; another person's
 *   records and the counts of a capability stay. The call log also has an end of its own (a retention
 *   window), and a source two rows name answers the same row on both providers.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/capability-account-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33: F-c9e676a2bc, C3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, CapabilityRecord, OwnerRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { runCapabilityLogPrune } from '../../src/services/capabilities/log-prune.js';

requirePostgresWhenAsked('capability-account-records');

const SQLITE_PATH = `./test/.capability-account-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-capacct-001';
const provs: Array<{ name: string; storage: Storage }> = [];
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);
afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) { const p = SQLITE_PATH + suffix; if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } } }
});

const day = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();

function row(id: string, ownerGhii: string, over: Partial<CapabilityRecord> = {}): CapabilityRecord {
  return {
    id, name: id, summary: '', ownerGhii, visibility: 'public', scope: 'local', status: 'active',
    rejectionReason: null, deprecationMessage: null, replacedBy: null, source: { type: 'manual', ref: `manual-${id}`, version: '1' },
    authRequired: 'registered', callable: true, inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 2, successCount: 2, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [], createdAt: day(1), updatedAt: day(1), ...over,
  } as CapabilityRecord;
}

/** Two people, alice with an agent, a removed agent and an ecosystem app, and one capability of bob's that they all use. */
async function people(s: Storage) {
  const tag = randomUUID().slice(0, 8);
  const alice = `alice${tag}`; const bob = `bob${tag}`;
  const A = `${alice}@${NODE}`; const B = `${bob}@${NODE}`;
  for (const name of [alice, bob]) {
    await s.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: day(9) } as never);
    await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: day(9), updatedAt: day(9) } as never);
  }
  await s.createAgent({ name: 'star', owner: alice, gaii: `star#${A}`, publicKey: `pk-star-${tag}`, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: day(9), lastSeen: day(9) } as never);
  const shared = `shared-${tag}`;
  await s.createCapability(row(shared, B));
  // `xalice…` ends with alice's own name but is another account, and bob's agent is named after her.
  const callers = { own: A, agent: `star#${A}`, removed: `gone#${A}`, eco: `eco:news#${A}`, bob: B, lookalike: `x${A}`, bobsAgent: `${alice}#${B}` };
  for (const [who, callerGhii] of Object.entries(callers)) {
    await s.addCapabilityLog({ id: `log-${who}-${tag}`, capabilityId: shared, callerGhii, input: { said: `${who} said` }, status: 'success', durationMs: 1, error: null, timestamp: day(1) });
  }
  await s.addCapabilityVouch(shared, A, 'alice likes it');
  await s.addCapabilityVouch(shared, `x${A}`);
  return { tag, alice, bob, A, B, shared, callers };
}

const logged = async (s: Storage, id: string) => (await s.listCapabilityLogs(id, {} as never)).logs.map(l => l.callerGhii).sort();

async function exportOf(s: Storage, name: string): Promise<Record<string, unknown>> {
  const owner = (await s.getOwner(name)) as OwnerRecord;
  let json = '';
  const reader = readerFor({ storage: s, config }, { sub: name, owner: name, roles: ['owner'], scopes: [] });
  for await (const chunk of sectionsAsJsonObject(ownerExportSections({ storage: s, config }, { name, owner, reader, memories: true, provenance: false }))) json += chunk;
  return JSON.parse(json) as Record<string, unknown>;
}

describe.each([['sqlite'], ['postgres-kysely']])('%s', (backend) => {
  const on = () => provs.find(p => p.name === backend)?.storage;

  it('an account\'s calls and vouches are those of its own identities, and nobody else\'s', async () => {
    const s = on(); if (!s) return;
    const { A, B, shared, callers } = await people(s);
    const own = [callers.own, callers.agent, callers.removed, callers.eco].sort();
    expect((await s.listCapabilityLogsOfAccount(A, { limit: 50, offset: 0 })).map(l => l.callerGhii).sort()).toEqual(own);
    expect(await s.listCapabilityLogsOfAccount(A, { limit: 3, offset: 3 })).toHaveLength(1);
    expect((await s.listCapabilityVouchesOfAccount(A)).map(v => [v.capabilityId, v.comment])).toEqual([[shared, 'alice likes it']]);
    expect((await s.getCapability(shared))!.trust.vouchCount).toBe(2);
    expect(await s.deleteCapabilityUseOfAccount(A)).toEqual({ logs: 4, vouches: 1 });
    expect(await logged(s, shared)).toEqual([callers.bob, callers.lookalike, callers.bobsAgent].sort());
    expect((await s.getCapability(shared))!.trust.vouchCount).toBe(1);
    expect((await s.listCapabilityLogsOfAccount(B, { limit: 50, offset: 0 })).map(l => l.callerGhii).sort()).toEqual([callers.bob, callers.bobsAgent].sort());
  });

  it('a source two rows name answers the node\'s own row, then the oldest, on a single and a bulk read', async () => {
    const s = on(); if (!s) return;
    const tag = randomUUID().slice(0, 8);
    const ref = `ext:weather${tag}:go`; const only = `ext:tides${tag}:go`;
    const source = (r: string) => ({ source: { type: 'extension', ref: r, version: '1' } as never });
    await s.createCapability(row(`mine-${tag}`, `bob@${NODE}`, { ...source(ref), createdAt: day(5) }));
    await s.createCapability(row(ref, `alice@${NODE}`, { ...source(ref), createdAt: day(1) }));
    await s.createCapability(row(`younger-${tag}`, `bob@${NODE}`, { ...source(only), createdAt: day(2) }));
    await s.createCapability(row(`older-${tag}`, `bob@${NODE}`, { ...source(only), createdAt: day(3) }));
    expect((await s.getCapabilityBySourceRef(ref))!.id).toBe(ref);
    expect((await s.getCapabilityBySourceRef(only))!.id).toBe(`older-${tag}`);
    const bulk = await s.getCapabilitiesBySourceRefs([ref, only]);
    expect([ref, only].map(r => bulk.find(c => c.source.ref === r)!.id)).toEqual([ref, `older-${tag}`]);
  });

  it('the export carries the calls, the vouches and the entries of every agent, and none of another person\'s', async () => {
    const s = on(); if (!s) return;
    const { tag, alice, A, B } = await people(s);
    await s.createCapability(row(`by-agent-${tag}`, `star#${A}`, { visibility: 'private' }));
    await s.createCapability(row(`by-removed-${tag}`, `gone#${A}`, { visibility: 'private' }));
    await s.createCapability(row(`bobs-${tag}`, B));
    const out = await exportOf(s, alice);
    const calls = JSON.stringify(out.capability_calls);
    for (const who of ['own', 'agent', 'removed', 'eco']) expect(calls).toContain(`${who} said`);
    for (const who of ['bob', 'lookalike', 'bobsAgent']) expect(calls).not.toContain(`${who} said`);
    expect(JSON.stringify(out.capability_vouches)).toContain('alice likes it');
    const entries = JSON.stringify(out.capabilities);
    expect(entries).toContain(`by-agent-${tag}`);
    expect(entries).toContain(`by-removed-${tag}`);
    expect(entries).not.toContain(`bobs-${tag}`);
  });

  it('erasing the account removes them, and leaves another person\'s calls, vouch and capability', async () => {
    const s = on(); if (!s) return;
    const { tag, alice, A, shared, callers } = await people(s);
    await s.createCapability(row(`by-own-${tag}`, A));
    await s.createCapability(row(`by-agent-${tag}`, `star#${A}`));
    await s.createCapability(row(`by-removed-${tag}`, `gone#${A}`));
    const done = await eraseOwner(s, NODE, alice, config);
    expect(JSON.stringify(done)).not.toContain('"failed":["');
    expect(await s.getOwner(alice)).toBeNull();
    for (const id of ['by-own', 'by-agent', 'by-removed']) expect(await s.getCapability(`${id}-${tag}`), id).toBeNull();
    expect(await logged(s, shared)).toEqual([callers.bob, callers.lookalike, callers.bobsAgent].sort());
    expect(await s.listCapabilityVouchesOfAccount(A)).toEqual([]);
    const kept = (await s.getCapability(shared))!;
    expect(kept.trust.vouchCount).toBe(1);
    expect(kept.stats.totalInvocations).toBe(2);
  });

  it('the nightly sweep removes the lines past the window for every caller, and 0 keeps them all', async () => {
    const s = on(); if (!s) return;
    const tag = randomUUID().slice(0, 8);
    const id = `aged-${tag}`;
    await s.createCapability(row(id, `bob@${NODE}`));
    const line = (n: number) => s.addCapabilityLog({ id: `log-${n}-${tag}`, capabilityId: id, callerGhii: `c${n}@${NODE}`, input: {}, status: 'success', durationMs: 1, error: null, timestamp: day(n) });
    await line(400); await line(40); await line(2);
    expect(await runCapabilityLogPrune({ ...config, capabilityLogRetentionDays: 0 }, s)).toBe(0);
    expect(await logged(s, id)).toHaveLength(3);
    await runCapabilityLogPrune({ ...config, capabilityLogRetentionDays: 365 }, s);
    expect(await logged(s, id)).toEqual([`c2@${NODE}`, `c40@${NODE}`]);
    await runCapabilityLogPrune({ ...config, capabilityLogRetentionDays: 30 }, s);
    expect(await logged(s, id)).toEqual([`c2@${NODE}`]);
    expect((await s.getCapability(id))!.stats.totalInvocations).toBe(2);
  });
});
