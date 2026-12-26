/**
 * @file test/unit/app-transfer-sweeps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scheduled and money sides of moving apps, over a real SQLite storage
 *   (services/app/transfer/sweeps.ts, steps.ts): the legal hold forgets a record past its retention and
 *   keeps one within it; the custody reminder names each app in custody with its days to every
 *   operator, and tells nobody when there is none; the move ends the paid contract made on the app's
 *   tools with the former owner and leaves a contract on another app's tools alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-transfer-sweeps.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The custody reminders are read back in each recipient's language.
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { sweepLegalHold, remindAppsInCustody } from '../../src/services/app/transfer/sweeps.js';
import { TRANSFER_STEPS, type MoveCtx } from '../../src/services/app/transfer/internal/steps.js';
import { persistEntitlement, readContractForCall, type MeteredEntitlement } from '../../src/services/metered/entitlements.js';

const SQLITE_PATH = `./test/.app-transfer-sweeps-${process.pid}.db`;
const NODE = 'sweep-node';
const RUN = randomUUID().slice(0, 8);
const config = { nodeId: NODE } as AimeatConfig;
let storage: Storage;
const now = Date.parse('2026-12-08T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }); }, 60_000);
afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* the test's own scratch file */ } }
});

const hold = (key: string, retainUntil: string) => storage.setMemory({
  key, ownerGaii: `system@${NODE}`, value: { holder: 'node', retainUntil, value: {} }, visibility: 'private', tags: ['legal-hold'],
  ttlHours: null, version: 1, createdAt: iso(now), updatedAt: iso(now),
});

describe('the legal hold', () => {
  it('forgets a record past its retention and keeps one within it', async () => {
    await hold(`legalhold.p${RUN}.old`, iso(now - 1000));
    await hold(`legalhold.p${RUN}.new`, iso(now + 86_400_000));
    expect(await sweepLegalHold(storage, config, now)).toBe(1);
    expect(await storage.getMemory(`system@${NODE}`, `legalhold.p${RUN}.old`)).toBeNull();
    expect(await storage.getMemory(`system@${NODE}`, `legalhold.p${RUN}.new`)).not.toBeNull();
  });
});

describe('the custody reminder', () => {
  it('tells nobody when no app is in custody, and names each app with its days to every operator', async () => {
    expect(await remindAppsInCustody(storage, config, now)).toBe(0);
    const appId = `app_01a1${RUN.slice(0, 4)}-0000-7000-8000-${RUN.padEnd(12, '0').slice(0, 12)}`;
    await storage.ensureAppIdentity({ appId, ownerGhii: `op${RUN}@${NODE}`, ownerName: `op${RUN}`, filename: 'held.html', createdAt: iso(now) });
    await storage.addAppFormerName({ appId, ownerGhii: `gone@${NODE}`, ownerName: 'gone', filename: 'held.html', movedAt: iso(now - 3 * 86_400_000) });
    await storage.setAppCustody(appId, 'operator');
    // Two operators, one reading Finnish and one with no language of their own.
    const at = iso(now);
    for (const [name, locale] of [[`fiop${RUN}`, 'fi'], [`enop${RUN}`, null]] as const) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at } as never);
      await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
        verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at, ...(locale ? { locale } : {}) } as never);
    }
    expect(await remindAppsInCustody(storage, config, now)).toBe(1);
    const told = async (name: string) => (await storage.listMemory(`${name}@${NODE}`, { prefix: 'notif.' }))
      .map(r => r.value as { type: string; title: string; body: string }).filter(v => v.type === 'app_custody');
    const [en] = await told(`enop${RUN}`);
    expect(en?.title).toBe('1 app is waiting in operator custody');
    expect(en?.body).toContain(`held.html (held by op${RUN}, 3 days)`);
    const [fi] = await told(`fiop${RUN}`);
    expect(fi?.title).toBe('1 sovellus odottaa operaattorin hallussa');
    expect(fi?.body).toContain(`held.html (haltija op${RUN}, 3 päivää)`);
  });

  it('tells the owners and admins of an organism in their own language which of its apps wait', async () => {
    const at = iso(now);
    const orgId = `org-${RUN}`;
    await storage.createGHII({ ghii: `eva${RUN}@${NODE}`, username: `eva${RUN}`, nodeId: NODE, ownerName: `eva${RUN}`, displayName: 'Eva',
      verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at, locale: 'es' } as never);
    await storage.createOrganism({
      id: orgId, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: `eva${RUN}`, createdBy: `eva${RUN}`, owners: [`eva${RUN}`],
      admins: [], members: [`eva${RUN}`], agentGaiis: [], boardId: `b${RUN}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${orgId}`, createdAt: at, updatedAt: at,
    } as never);
    for (const n of [1, 2]) {
      const appId = `app_01a${n + 1}${RUN.slice(0, 4)}-0000-7000-8000-${RUN.padEnd(12, String(n)).slice(0, 12)}`;
      await storage.ensureAppIdentity({ appId, ownerGhii: `eva${RUN}@${NODE}`, ownerName: `eva${RUN}`, filename: `tool${n}.html`, createdAt: at });
      await storage.addAppFormerName({ appId, ownerGhii: `gone@${NODE}`, ownerName: 'gone', filename: `tool${n}.html`, movedAt: iso(now - n * 86_400_000) });
      await storage.setAppOrganism(appId, orgId);
      await storage.setAppCustody(appId, 'organism');
    }
    await remindAppsInCustody(storage, config, now);
    const [es] = (await storage.listMemory(`eva${RUN}@${NODE}`, { prefix: 'notif.' })).map(r => r.value as { title: string; body: string; link?: string });
    expect(es?.title).toBe('2 aplicaciones de Works esperan a una persona responsable');
    expect(es?.body).toContain(`tool1.html (la tiene eva${RUN}, 1 día)`);
    expect(es?.body).toContain(`tool2.html (la tiene eva${RUN}, 2 días)`);
    expect(es?.link).toBe('/v1/profile#organisms');
  });
});

describe('the move ends the paid contracts on the app\'s tools', () => {
  it('revokes the contract on the moved app and leaves another app\'s alone', async () => {
    const step = TRANSFER_STEPS.find(s => s.name === 'paid tool contracts')!;
    const base = (ext: string): MeteredEntitlement => ({
      entitlementId: randomUUID(), consumerGaii: `carol${RUN}@${NODE}`, appId: null, providerGhii: `alice${RUN}@${NODE}`,
      ext, action: 'brief', capabilityLabel: 'brief', unit: 'call' as never, pricePerCall: 1, currency: 'EUR', pricing: {} as never,
      budget: { capUnits: null, spentUnits: 0, calls: 0 }, rakePercent: null, contractRef: 'c', escrowParty: null, state: 'active',
      createdAt: iso(now), createdBy: `carol${RUN}@${NODE}`, updatedAt: iso(now),
    });
    await persistEntitlement(storage, base(`apptool:alice${RUN}/shop.html`));
    await persistEntitlement(storage, base(`apptool:alice${RUN}/other.html`));
    const ctx = {
      storage, config, from: { ownerGhii: `alice${RUN}@${NODE}`, ownerName: `alice${RUN}` }, to: { ownerGhii: `bob${RUN}@${NODE}`, ownerName: `bob${RUN}` },
      filename: 'shop.html', stableId: 'app_x', choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, by: 'x', nodeId: NODE,
      fromRef: `alice${RUN}/shop.html`, toRef: `bob${RUN}/shop.html`, remaining: [],
    } as MoveCtx;
    expect(await step.run(ctx)).toBe(1);
    expect((await readContractForCall(storage, `carol${RUN}@${NODE}`, `apptool:alice${RUN}/shop.html`, 'brief'))?.state).toBe('revoked');
    expect((await readContractForCall(storage, `carol${RUN}@${NODE}`, `apptool:alice${RUN}/other.html`, 'brief'))?.state).toBe('active');
  });
});
