/**
 * @file test/unit/incident-more-refused.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The security notices of one account's refused uploads (security review portion 72, item 6).
 *   The first three of a day have a notice each. The rest of the day is one notice with a count. The usage
 *   cases: an upload whose file is kept always has its own notice, another account is not counted with it,
 *   and an incident without an upload is never counted. The edge cases: an operator deleted or resolved
 *   the counting notice, the account was erased and its name registered again, and two processes refuse
 *   uploads at the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-more-refused.test.ts
 *   PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/incident-more-refused.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 6).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { now, twoProviders } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import * as incidents from '../../src/services/security-incident.js';
import { forgetPersonInIncidents } from '../../src/services/incident/erasure.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('incident-more-refused');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
type Value = incidents.SecurityIncidentValue;

describe.each(names)('the notices of refused uploads on %s', (which) => {
  // A node of each test's own: the notices of the node are listed whole.
  let node: string;
  let config: AimeatConfig;
  let alice: string;
  const s = (): Storage => storageOf(which);

  beforeEach(() => {
    node = `more-${randomBytes(4).toString('hex')}`;
    config = { nodeId: node } as AimeatConfig;
    alice = `alice@${node}`;
    registerSessionAuth(s(), config);
  });
  afterEach(() => registerSessionAuth(null, null));

  const text = () => Buffer.from(`no archive ${randomBytes(4).toString('hex')}`);
  const zip = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(60)]);
  const refuse = (blob: Buffer, actorGhii = alice, code = 'ZIP_SLIP') =>
    incidents.recordSecurityIncident(s(), config, { type: 'zip_import', code, actorGhii, detail: 'refused', source: 'organism_import', blob });
  const list = async (): Promise<Value[]> => (await incidents.listSecurityIncidents(s(), config)).items;
  const counting = async (): Promise<Value[]> => (await list()).filter(i => i.code === 'MORE_REFUSED');

  it('three notices, and one that counts the rest of the day', async () => {
    const all = [];
    for (let i = 0; i < 8; i++) all.push(await refuse(text(), i % 2 ? `helper#${alice}` : alice, i === 7 ? 'NOT_A_ZIP' : 'ZIP_SLIP'));
    expect(all.every(r => r.recorded)).toBe(true);
    expect(await list()).toHaveLength(4);
    const [more, ...rest] = await counting();
    expect(rest).toHaveLength(0);
    expect(more).toMatchObject({ type: 'zip_import', actor: alice, status: 'open', quarantine_key: null, params: { count: '5', limit: '3' } });
    // The latest one is described: its reason, its size and its SHA-256.
    expect(more!.detail).toContain('5 more');
    expect(more!.detail).toContain('NOT_A_ZIP');
    expect(more!.detail).toContain(more!.sha256!);
    expect(all.slice(3).map(r => r.id)).toEqual(Array(5).fill(more!.id));
    // The first ones stay as they are.
    expect((await list()).filter(i => i.code === 'ZIP_SLIP').map(i => i.detail)).toEqual(['refused', 'refused', 'refused']);
  });

  it('usage: another account, and an incident without an upload, have a notice each', async () => {
    for (let i = 0; i < 5; i++) await refuse(text());
    await refuse(text(), `bob@${node}`);
    for (let i = 0; i < 4; i++) await incidents.recordSecurityIncident(s(), config, { type: 'federation_peer', code: 'PEER_ID_HELD', actorGhii: alice, detail: 'held' });
    const items = await list();
    expect(items.filter(i => i.actor === `bob@${node}`).map(i => i.code)).toEqual(['ZIP_SLIP']);
    expect(items.filter(i => i.type === 'federation_peer')).toHaveLength(4);
    expect((await counting()).map(i => i.params?.count)).toEqual(['2']);
  });

  it('usage: an upload whose file is kept has its own notice after three others', async () => {
    for (let i = 0; i < 3; i++) await refuse(text());
    const kept = await refuse(zip());
    expect(kept).toMatchObject({ quarantined: true, recorded: true });
    expect(await counting()).toHaveLength(0);
    expect((await list()).find(i => i.id === kept.id)?.quarantine_key).toBeTruthy();
  });

  it('a counting notice the operator deleted is made again, and one resolved opens again as the count doubles', async () => {
    for (let i = 0; i < 4; i++) await refuse(text());
    expect(await incidents.deleteSecurityIncident(s(), config, (await counting())[0]!.id)).toEqual({ ok: true });
    await refuse(text());
    const again = (await counting())[0]!;
    expect(again.params?.count).toBe('1');
    expect(await incidents.resolveSecurityIncident(s(), config, again.id)).toMatchObject({ ok: true });
    await refuse(text());
    expect((await counting()).map(i => [i.status, i.params?.count, i.resolvedAt])).toEqual([['open', '2', undefined]]);
    await incidents.resolveSecurityIncident(s(), config, again.id);
    await refuse(text());
    expect((await counting()).map(i => [i.status, i.params?.count])).toEqual([['resolved', '3']]);
  });

  it('an erased account: its counting notice names nobody, and the next holder of the name has their own', async () => {
    const register = (createdAt: string) => s().createOwner({ name: 'alice', publicKey: 'pk', email: `${randomBytes(4).toString('hex')}@test.invalid`, createdAt, roles: ['owner'] } as never);
    if (which !== 'sqlite') await s().deleteOwner('alice');
    await register('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 5; i++) await refuse(text());
    await s().deleteOwner('alice');
    await forgetPersonInIncidents(s(), { nodeId: node }, { name: 'alice', ghii: alice }, 'erased:abc');
    expect(JSON.stringify(await list())).not.toContain(alice);
    await register(now());
    await refuse(text());
    expect((await counting()).map(i => [i.actor, i.params?.count]).sort()).toEqual([[alice, '1'], ['erased:abc', '2']].sort());
    await s().deleteOwner('alice');
  });

  it('two processes at the same moment make one counting notice, and count every upload', async () => {
    // Each load of the module has its own queue, as each process of a node has.
    const load = async () => {
      vi.resetModules();
      const auth = await import('../../src/auth/node-auth.js');
      auth.registerSessionAuth(s(), config);
      return import('../../src/services/security-incident.js');
    };
    const one = await load();
    const two = await load();
    expect(one).not.toBe(two);
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? one : two).recordSecurityIncident(s(), config, {
      type: 'zip_import', code: 'ZIP_SLIP', actorGhii: alice, detail: 'refused', blob: text(),
    })));
    expect(all.every(r => r.recorded)).toBe(true);
    expect(await list()).toHaveLength(4);
    expect((await counting()).map(i => i.params?.count)).toEqual(['9']);
  }, 60_000);
});
