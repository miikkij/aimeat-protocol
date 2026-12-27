/**
 * @file test/unit/onboarding-rescue-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rescue mail job reads its accounts when the pass begins, and each mail takes time.
 *   An account erased in that time keeps no rescue marker under its name, and an account made anew
 *   under the same name is another account: the job neither marks it nor mails the former address.
 *   On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/onboarding-rescue-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (change-prover).
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setActiveEmailService } from '../../src/services/email.js';
import { runMcpOnboardingRescueJob } from '../../src/services/home/onboarding-rescue.js';
import { MCP_RESCUE_SENT_KEY } from '../../src/services/onboarding/markers.js';

requirePostgresWhenAsked('onboarding-rescue-account-gone');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32) } as unknown as AimeatConfig;
const HOUR = 3600_000;
const runJob = (s: TestStorage) => runMcpOnboardingRescueJob(config, s, { now: Date.now() + 30 * HOUR, epoch: Date.now() - HOUR });

/** Alice with a proven address, which the job mails. */
async function reachable(s: TestStorage): Promise<Awaited<ReturnType<typeof people>> & { address: string }> {
  const p = await people(s);
  const address = `${p.alice}@example.com`;
  const g = (await s.getGHII(p.aliceGhii))!;
  await s.updateGHII(p.aliceGhii, {
    ...g, notificationEmail: address, verificationLevel: 1, emailVerifiedAt: g.createdAt,
    emailHash: createHash('sha256').update(address).digest('hex'),
  });
  return { ...p, address };
}

/** A mail service that records its mails, and runs `during` while the mail to `to` is on its way. */
function mailer(during?: { to: string; run: () => Promise<void> }): string[] {
  const sent: string[] = [];
  setActiveEmailService({
    enabled: true,
    sendRaw: async (to: string) => { sent.push(to); if (to === during?.to) await during.run(); return true; },
  } as never);
  return sent;
}

beforeEach(() => { setThisNodeId(NODE); });
afterEach(() => { setActiveEmailService(null as never); });

describe.each(names)('the rescue mail and an account erased while the job runs: %s', which => {
  it('use kept: a standing account is mailed once and marked delivered', async () => {
    const s = storageOf(which); const p = await reachable(s);
    const sent = mailer();
    await runJob(s);
    await runJob(s);
    expect(sent.filter(to => to === p.address)).toHaveLength(1);
    expect((await s.getMemory(p.aliceGhii, MCP_RESCUE_SENT_KEY))?.value).toMatchObject({ delivered: true });
  }, 60_000);

  it('erased while its mail is on its way: no marker stays under the name', async () => {
    const s = storageOf(which); const p = await reachable(s);
    const sent = mailer({ to: p.address, run: async () => { await eraseOwner(s, NODE, p.alice, config); } });
    await runJob(s);
    expect(sent).toContain(p.address);
    expect(await s.getGHII(p.aliceGhii)).toBeNull();
    expect(await s.getMemory(p.aliceGhii, MCP_RESCUE_SENT_KEY)).toBeNull();
  }, 60_000);

  it('erased and made anew after the list was read: the new account is not marked and the former address is not mailed', async () => {
    const s = storageOf(which); const p = await reachable(s);
    const sent = mailer();
    const held = holdFirst(s, 'listGHIIs', 'after');
    try {
      const work = runJob(s);
      await held.began;
      await eraseOwner(s, NODE, p.alice, config);
      const at = new Date(Date.now() + 5).toISOString();
      await s.createOwner({ name: p.alice, displayName: 'New', publicKey: 'pk2', roles: ['owner'], createdAt: at });
      await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'New',
        verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
      held.release();
      await work;
      expect({ mailed: sent.includes(p.address), marker: await s.getMemory(p.aliceGhii, MCP_RESCUE_SENT_KEY) })
        .toEqual({ mailed: false, marker: null });
    } finally { held.release(); held.restore(); }
  }, 60_000);
});
