/**
 * @file test/unit/person-log-copy-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing a member account forgets this node's copy of its person's log
 *   (services/identity-record/person-store.ts keepRemoteLog, services/owner/erasure.ts). The visited node
 *   keeps a copy of the log of each person who has a member account here; the erasure of that
 *   account removes the account and must not leave the copy, which names the person's address and
 *   identifier, behind under the system identity.
 * @usage cd aimeat && pnpm exec vitest run test/unit/person-log-copy-erasure.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-14 — Refuses a missing DATABASE_URL when the run asks for PostgreSQL (postgres-unit-files.test.ts).
 *   v1.0.1 — 2026-12-14 — Green with the fix: the erasure forgets the copy (forgetRemoteLog); the home holds
 *     a real account, since a home makes a log only for an account it has.
 *   v1.0.0 — 2026-12-14 — Initial (change-prover, federation phase 4, 4.1).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { homeLogOf, remoteLogOf } from '../../src/services/identity-record/person-store.js';
import { vouchedPerson } from '../../src/services/identity-record/person-vouch.js';
import { ensureMemberAccount } from '../../src/services/federation-accounts/account.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('person-log-copy-erasure');

type S = Storage & { close(): void | Promise<void> };
const HOME = 'aimeat-copy-home';
const VISITED = 'aimeat-copy-visited';
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const open = new Map<string, S>();
let home: S;
let homeKey: { publicKey: string; privateKey: string };

beforeAll(async () => {
  home = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as S;
  homeKey = await generateKeyPair();
  await home.setNodeKey(homeKey.publicKey, homeKey.privateKey);
  for (const n of names) {
    open.set(n, await createStorage({ provider: n === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as S);
  }
}, 60_000);

afterAll(async () => {
  await home.close();
  for (const s of open.values()) await s.close();
});

describe.each(names)('a member account erased on %s', (name) => {
  it('leaves no copy of its person log behind', async () => {
    const visited = open.get(name)!;
    const username = `alice${name.length}${Date.now() % 100000}`;
    const ghii = `${username}@${HOME}`;
    // The home holds the account: a home makes a log only for an account it has.
    await provisionOwner(home, { ...loadConfig().config, nodeId: HOME }, { via: 'provisioning', username, displayName: username, noWelcomeBonus: true });
    const log = await homeLogOf(home, { nodeId: HOME, baseUrl: 'https://home.invalid' }, ghii);
    const config: AimeatConfig = { ...loadConfig().config, nodeId: VISITED, federationTimeoutMs: 500 };
    const vouched = await vouchedPerson({ storage: visited, config }, {
      peer: { nodeId: HOME, url: 'https://home.invalid', publicKey: homeKey.publicKey }, personId: log.id, ghii, log,
    });
    expect(vouched.ok).toBe(true);
    const account = await ensureMemberAccount(visited, config, { nodeId: HOME }, { ghii, personId: log.id });
    expect(account.created).toBe(true);
    expect(await remoteLogOf(visited, log.id)).not.toBeNull();

    await eraseOwner(visited, VISITED, account.owner.name, config);

    expect(await visited.getOwner(account.owner.name)).toBeNull();
    // The copy names the erased person's address and identifier.
    expect(await remoteLogOf(visited, log.id)).toBeNull();
  }, 60_000);
});
