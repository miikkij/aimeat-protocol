/**
 * @file test/unit/extension-applier-stale-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator-approved extension appliers write only on the record they checked
 *   (finding F-a25c412b6e). apply-extension-email-policy.ts checked the version and the action code,
 *   then merged the grant into a config read before the check: a PUT that replaced the code in between
 *   (and dropped the grant, routes/extensions/crud.ts) got the operator's grant to email any address on
 *   code nobody reviewed. apply-extension-code.ts had the same shape: a package update that wrote new
 *   code and a new hold in between lost its hold and its code was switched on. Both now write through
 *   storage updateExtensionIf, which writes only while the version, actions and config are the ones
 *   read, and answer outdated otherwise. Kept: the operator approves and the grant lands on, and the
 *   switch-on reaches, the reviewed code. On SQLite and, with DATABASE_URL, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-applier-stale-write.test.ts
 *   (with PostgreSQL: pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run …)
 * @version-history
 *   2026-12-14 — Initial (F-a25c412b6e): both race cases were red on SQLite and PostgreSQL with the
 *     appliers before updateExtensionIf (the grant landed on the replacing code; the newer hold was
 *     cleared and the replacing code switched on).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PublishRequest } from '../../src/services/publish-requests/store.js';
import { applyExtensionEmailPolicy } from '../../src/services/publish-decisions/internal/apply-extension-email-policy.js';
import { applyExtensionCode } from '../../src/services/publish-decisions/internal/apply-extension-code.js';
import { actionCodeDigest, EMAIL_POLICY_KEY } from '../../src/services/extension/email-policy-ask.js';
import { EXTENSION_CODE_HOLD_KEY } from '../../src/services/extension/code-hold.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('extension-applier-stale-write');
const PG_URL = process.env.DATABASE_URL ?? '';
const SQLITE_PATH = `./test/.ext-applier-race-${process.pid}.db`;
const NODE = 'n';
const config = { nodeId: NODE, baseUrl: 'https://n.test' } as unknown as AimeatConfig;
const rigs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  rigs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) rigs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of rigs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
  }
});

const action = (script: string) => ({ id: 'send', method: 'POST', path: '/send', inputSchema: {}, outputSchema: {}, scriptContent: script });
const REVIEWED = [action('return send(input.to)')];
const UNREVIEWED = [action('return sendAnywhere(secrets)')];

async function install(s: Storage, name: string, config: Record<string, unknown>, status: 'active' | 'inactive'): Promise<void> {
  await s.createExtension({
    name, version: '1.0.0', description: 'd', author: 'alice', status, requiredApis: [], actions: REVIEWED, config,
    limits: { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 100 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(),
  } as ExtensionRecord);
}

function request(kind: string, name: string, id = randomUUID()): PublishRequest {
  return {
    id, kind, target: { extension: name, installer: 'alice', version: '1.0.0', digest: actionCodeDigest(REVIEWED) },
    change: { field: 'x', from: null, to: 'y' }, requested_by: { principal: `alice@${NODE}`, kind: 'person', sub: 'alice' },
  } as unknown as PublishRequest;
}

/** The storage, with `before` run once just before the applier's first extension write lands. */
function racing(base: Storage, before: () => Promise<void>): Storage {
  let ran = false;
  return new Proxy(base, {
    get(t, p) {
      if (p === 'updateExtension' || p === 'updateExtensionIf') {
        const fn = Reflect.get(t, p) as (...a: unknown[]) => Promise<unknown>;
        return async (...args: unknown[]) => { if (!ran) { ran = true; await before(); } return fn.apply(t, args); };
      }
      const v = Reflect.get(t, p);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  }) as Storage;
}

describe.each(['sqlite', 'postgres-kysely'])('the operator-approved extension appliers on %s', (backend) => {
  const baseOf = () => rigs.find(r => r.name === backend)?.storage;

  it('the email grant is not written onto code that replaced the reviewed code while the approval ran', async (c) => {
    const base = baseOf();
    if (!base) return c.skip();
    const name = `mailer-${randomUUID().slice(0, 8)}`;
    await install(base, name, {}, 'active');
    // The PUT that replaces the code under the same version lands just before the applier's write.
    const storage = racing(base, async () => { await base.updateExtension(name, { actions: UNREVIEWED }); });
    const out = await applyExtensionEmailPolicy({ storage, config }, `alice@${NODE}`, request('extension-email-policy', name));
    const now = await base.getExtension(name);
    expect(out.ok).toBe(false);
    expect([actionCodeDigest(now!.actions) === actionCodeDigest(UNREVIEWED), now!.config?.[EMAIL_POLICY_KEY] ?? null]).toEqual([true, null]);
    await base.deleteExtension(name);
  });

  it('kept: the operator approves and the grant lands on the reviewed code', async (c) => {
    const base = baseOf();
    if (!base) return c.skip();
    const name = `mailer-${randomUUID().slice(0, 8)}`;
    await install(base, name, { other: 1 }, 'active');
    expect(await applyExtensionEmailPolicy({ storage: base, config }, `alice@${NODE}`, request('extension-email-policy', name))).toEqual({ ok: true });
    const now = await base.getExtension(name);
    expect([actionCodeDigest(now!.actions) === actionCodeDigest(REVIEWED), now!.config]).toEqual([true, { other: 1, [EMAIL_POLICY_KEY]: 'unrestricted' }]);
    await base.deleteExtension(name);
  });

  it('a held extension whose code and hold were replaced while the approval ran stays held and switched off', async (c) => {
    const base = baseOf();
    if (!base) return c.skip();
    const name = `held-${randomUUID().slice(0, 8)}`;
    const req = request('extension-code', name);
    await install(base, name, { [EXTENSION_CODE_HOLD_KEY]: req.id }, 'inactive');
    // A package update brings new code and files a new hold for it.
    const storage = racing(base, async () => {
      await base.updateExtension(name, { actions: UNREVIEWED, config: { [EXTENSION_CODE_HOLD_KEY]: 'newer-request' } });
    });
    const out = await applyExtensionCode({ storage, config }, `alice@${NODE}`, req);
    const now = await base.getExtension(name);
    expect(out.ok).toBe(false);
    expect([now!.status, now!.config?.[EXTENSION_CODE_HOLD_KEY]]).toEqual(['inactive', 'newer-request']);
    await base.deleteExtension(name);
  });

  it('code written between the approval\'s write and the switch-on is not switched on', async (c) => {
    const base = baseOf();
    if (!base) return c.skip();
    const name = `held-${randomUUID().slice(0, 8)}`;
    const req = request('extension-code', name);
    await install(base, name, { [EXTENSION_CODE_HOLD_KEY]: req.id }, 'inactive');
    // The package update lands after the applier's write and before activateExtension writes the status.
    let writes = 0;
    const storage = new Proxy(base, {
      get(t, p) {
        if (p === 'updateExtension' || p === 'updateExtensionIf') {
          const fn = Reflect.get(t, p) as (...a: unknown[]) => Promise<unknown>;
          return async (...args: unknown[]) => {
            if (++writes === 2) await t.updateExtension(name, { actions: UNREVIEWED, status: 'inactive', config: { [EXTENSION_CODE_HOLD_KEY]: 'newer-request' } });
            return fn.apply(t, args);
          };
        }
        const v = Reflect.get(t, p);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }) as Storage;
    const out = await applyExtensionCode({ storage, config }, `alice@${NODE}`, req);
    const now = await base.getExtension(name);
    expect(writes).toBeGreaterThanOrEqual(2);
    expect(out.ok).toBe(false);
    expect([now!.status, now!.config?.[EXTENSION_CODE_HOLD_KEY], actionCodeDigest(now!.actions) === actionCodeDigest(UNREVIEWED)]).toEqual(['inactive', 'newer-request', true]);
    await base.deleteExtension(name);
  });

  it('kept: the operator allows the held code and the reviewed extension is switched on without the hold', async (c) => {
    const base = baseOf();
    if (!base) return c.skip();
    const name = `held-${randomUUID().slice(0, 8)}`;
    const req = request('extension-code', name);
    await install(base, name, { [EXTENSION_CODE_HOLD_KEY]: req.id, keep: 'me' }, 'inactive');
    expect(await applyExtensionCode({ storage: base, config }, `alice@${NODE}`, req)).toEqual({ ok: true });
    const now = await base.getExtension(name);
    expect([now!.status, now!.config, actionCodeDigest(now!.actions) === actionCodeDigest(REVIEWED)]).toEqual(['active', { keep: 'me' }, true]);
    await base.deleteExtension(name);
  });
});
