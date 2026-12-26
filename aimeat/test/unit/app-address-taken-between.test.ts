/**
 * @file test/unit/app-address-taken-between.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A held app address (a deleted app's label) that is released and taken by another app while
 *   its first app is published again is the other app's: the first app gets the next free label.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-address-taken-between.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/app-address-taken-between.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 60). Red on the old code: the first app was
 *     answered the other app's address.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, holdFirst } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';

requirePostgresWhenAsked('app-address-taken-between');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('a held address: %s', which => {
  it('released and taken by another app meanwhile, it is not the first app\'s address', async () => {
    const s = storageOf(which);
    const config = { ...loadConfig().config, nodeId: 'node-label', baseUrl: 'https://node.label.test', appHost: 'apps.node.label.test' } as AimeatConfig;
    const tag = randomUUID().slice(0, 8);
    const [alice, bob, file] = [`alice${tag}`, `bob${tag}`, `notes-${tag}.html`];
    const label = `notes-${tag}`;
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
    await s.createSubdomainSite({ subdomain: label, kind: 'app', target: `${alice}/${file}`, enabled: true, createdBy: `${alice}@node-label`, createdAt: old, updatedAt: old, origin: 'publisher', heldSince: old });
    const held = holdFirst(s, 'updateSubdomainSite', 'before', a => a[0] === label);
    const back = ensureAppSubdomain(s, config, alice, file);
    await held.began;
    expect(await s.deleteSubdomainSite(label, old)).toBe(true);           // the daily sweep
    expect(await ensureAppSubdomain(s, config, bob, file)).toBe(label);     // bob publishes an app of that file name
    held.release();
    const answered = await back; held.restore();
    const serves = answered ? (await s.getSubdomainSite(answered))?.target : null;
    await s.deleteSubdomainSite(label); if (answered) await s.deleteSubdomainSite(answered);
    expect(serves).toBe(`${alice}/${file}`);
  });
});
