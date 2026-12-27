/**
 * @file test/unit/storage-conformance-identity-create.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description createOwner and createAgent write every field they are given, on both storage
 *   providers. A field a create method leaves out is lost with no error: a restored account came back
 *   active, and a restored agent came back without its daily spend limit.
 *
 *   FULL_OWNER and FULL_AGENT are `Required<…>`, so a field added to either record fails the type
 *   check here until this test, and with it both providers, know it.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-identity-create.test.ts
 * @version-history
 *   2026-12-27 — The read-only fields of an account (consumer accounts phase 7).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-685a2a8653, coherence C5).
 */
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AgentRecord, OwnerRecord } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('storage-conformance-identity-create');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const AT = '2026-01-02T03:04:05.000Z';

const fullOwner = (name: string): Required<OwnerRecord> => ({
  name, displayName: 'Alice', publicKey: 'pk-owner', roles: ['owner'], createdAt: AT,
  disabledAt: '2026-02-01T00:00:00.000Z', disabledBy: 'opal', managedBy: 'sso-connection',
  readOnlyAt: '2026-01-20T00:00:00.000Z', readOnlyBy: 'shop#opal@identity-create', readOnlyReason: 'The invoice is open.',
});

const fullAgent = (owner: string): Required<AgentRecord> => ({
  name: 'claude', owner, gaii: `claude#${owner}@identity-create`, displayName: 'Claude', description: 'an agent',
  capabilities: ['text'], publicKey: 'pk-agent', trustScore: 61, morselBalance: 0, createdAt: AT, lastSeen: AT,
  semantic: { type: 'Agent' } as unknown as Required<AgentRecord>['semantic'],
  defaultScopes: ['memory:read'], allowedOrigins: ['https://app.example'],
  dailySpendLimit: 5, scheduleConstraintDefaults: [{ type: 'max_runs', enabled: true, params: { limit: 2 } }],
  federate: true, technicalCapabilities: [{ name: 'search', type: 'tool', verified: true }],
  domainCapabilities: ['news'], languages: ['fi'],
  activityStats: { tasksCompleted: 1, tasksFailed: 0, tokensUsed30d: 2, aiCalls30d: 3, successRate: 1, extensionsCreated: 0, appsPublished: 0 },
  modulesLoaded: ['core'], agentLimitations: ['no images'],
  identities: [{ system: 'entra', id: 'x-1', status: 'claimed' }] as Required<AgentRecord>['identities'],
  helloFacts: { where: 'computer', at: AT },
  capabilityMap: { runId: 'run-1', startedAt: AT, items: [] } as Required<AgentRecord>['capabilityMap'],
  webhookUrl: 'https://hook.example/x', webhookSecret: 'sealed', webhookEnabled: true,
  webhookLastSuccess: AT, webhookLastFailure: AT, webhookFailCount: 3,
  platform: 'claude-code', platformVersion: '2.0', platformDetectedBy: 'auto', model: 'opus', modelDetectedBy: 'self_report',
  tags: ['unlisted'], mode: 'task-runner', maxConcurrentTasks: 4, consoleUrl: 'https://console.example', registeredBy: 'claude#bob@identity-create',
  runMode: 'spawn', taskStart: 'confirm', stoppedAt: AT, stoppedBy: 'opal',
  runtimeSource: { kind: 'python', file: 'a.py' }, identityVersion: 2, cardJws: 'jws', cardIssuedAt: AT, enrolledAt: AT,
  mcpClient: 'claude', mcpLastSeen: AT, clearance: 'sisainen', taskStartFloor: ['memory:read'], taskStartAppWaits: true,
  credentialsValidAfter: AT, approvedByPat: 'pat-1', managedBy: 'sso-connection', managedGroups: ['staff'],
  pqPublicKey: 'pq-key', pqPinnedAt: AT,
});

describe.each(names)('a created identity row holds every field it was given, %s', (backend) => {
  const made: string[] = [];
  afterAll(async () => { for (const n of made) await storageOf(backend).deleteOwner(n).catch(() => false); });

  it('createOwner', async () => {
    const s = storageOf(backend);
    const row = fullOwner(`alice${randomUUID().slice(0, 8)}`);
    made.push(row.name);
    expect(await s.createOwner(row)).toEqual(row);
    expect(await s.getOwner(row.name)).toEqual(row);
  });

  it('createAgent', async () => {
    const s = storageOf(backend);
    const owner = `bob${randomUUID().slice(0, 8)}`;
    made.push(owner);
    await s.createOwner({ name: owner, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    const row = fullAgent(owner);
    await s.createAgent(row);
    expect(await s.getAgent(row.gaii)).toEqual(row);
  });

  it('use: a row with only the required fields is created as before', async () => {
    const s = storageOf(backend);
    const owner = `carol${randomUUID().slice(0, 8)}`;
    made.push(owner);
    await s.createOwner({ name: owner, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    expect(await s.getOwner(owner)).toMatchObject({ name: owner, disabledAt: null, disabledBy: null, managedBy: null, readOnlyAt: null, readOnlyBy: null, readOnlyReason: null });
    const gaii = `claude#${owner}@identity-create`;
    await s.createAgent({ name: 'claude', owner, gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: AT, lastSeen: AT, defaultScopes: ['memory:read'] });
    const back = (await s.getAgent(gaii))!;
    expect(back.defaultScopes).toEqual(['memory:read']);
    expect([back.dailySpendLimit ?? null, back.scheduleConstraintDefaults ?? null, back.identities ?? null, back.pqPublicKey ?? null, back.credentialsValidAfter ?? null]).toEqual([null, null, null, null, null]);
  });

  it('startAgentStoppedBy clears a stop only for the stopper it names', async () => {
    const s = storageOf(backend);
    const owner = `dave${randomUUID().slice(0, 8)}`;
    made.push(owner);
    await s.createOwner({ name: owner, publicKey: 'pk', roles: ['owner'], createdAt: AT });
    const gaii = `claude#${owner}@identity-create`;
    await s.createAgent({ name: 'claude', owner, gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: AT, lastSeen: AT });
    await s.updateAgent(gaii, { stoppedAt: AT, stoppedBy: 'watch' });
    expect(await s.startAgentStoppedBy(gaii, 'somebody-else')).toBe(false);
    expect((await s.getAgent(gaii))?.stoppedBy).toBe('watch');
    expect(await s.startAgentStoppedBy(gaii, 'watch')).toBe(true);
    const back = (await s.getAgent(gaii))!;
    expect([back.stoppedAt ?? null, back.stoppedBy ?? null]).toEqual([null, null]);
    expect(await s.startAgentStoppedBy(gaii, 'watch')).toBe(false);
  });
});
