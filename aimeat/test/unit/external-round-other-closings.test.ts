/**
 * @file test/unit/external-round-other-closings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hourly round that closes an outsider's account on its last day
 *   (services/account/external-round.ts), for an account that somebody else closed before that day (the
 *   person's home node or an organisation's directory): the closing becomes this node's, so the other
 *   party does not open the account after its last day. An account the operator closed stays the
 *   operator's, an account the operator opens again stays open, and a mark behind more marks than one
 *   page holds is read too.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/external-round-other-closings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-b9ec1b34de and F-24c036aba8).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { EXTERNAL_GAII, externalMarkOf } from '../../src/services/account/external.js';
import { closeEndedExternals } from '../../src/services/account/external-round.js';
import { deactivateOwner, reactivateOwner, reactivateOwnerByOperator } from '../../src/services/owner/lifecycle.js';
import { applyAccountNotice } from '../../src/services/federation/member-account/apply-notice.js';
import { FEDERATION_PROVIDER, memberAccountName } from '../../src/services/federation/member-account/lookup.js';

const NODE = 'here.example', HOME = 'home.example', HOME_GHII = `alice@${HOME}`;
const PAST = new Date(Date.now() - 86_400_000).toISOString();
const config = { nodeId: NODE } as AimeatConfig;
let s: Storage;

const mark = (name: string, value: Record<string, unknown>) => s.setMemory({
  key: `external.${name}`, ownerGaii: EXTERNAL_GAII, value: { organisms: ['org-1'], at: PAST, ...value }, visibility: 'private',
  tags: ['external-account'], ttlHours: null, version: 1, createdAt: PAST, updatedAt: PAST,
});

async function account(name: string, managedBy: string | null = null, externalIdentities: Record<string, string> = {}): Promise<string> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: PAST });
  if (managedBy) await s.updateOwner(name, { managedBy });
  await s.createGHII({
    ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0,
    totpEnabled: false, createdAt: PAST, updatedAt: PAST, externalIdentities,
  });
  return name;
}

beforeEach(() => { s = new SqliteStorage(':memory:') as unknown as Storage; });

describe('an outsider\'s last day comes while another party keeps the account closed', () => {
  it('the home node that closed the account does not open it after the last day', async () => {
    const name = await account(memberAccountName(HOME_GHII), `federation:${HOME}`, { [FEDERATION_PROVIDER]: HOME_GHII });
    const notice = (action: 'deactivated' | 'reactivated') => applyAccountNotice(s, config, { ghii: HOME_GHII, action, homeNode: HOME });
    await notice('deactivated');
    const closedAt = (await s.getOwner(name))!.disabledAt;
    await mark(name, { until: PAST });

    await closeEndedExternals(s);
    expect((await s.getOwner(name))!.disabledBy).toBe('external-ended');
    expect((await s.getOwner(name))!.disabledAt).toBe(closedAt);
    await notice('reactivated');
    expect((await s.getOwner(name))!.disabledAt).toBeTruthy();
    expect((await externalMarkOf(s, name))!.closedAt).toBeTruthy();
  });

  it('the directory that closed the account does not open it after the last day', async () => {
    const name = await account('dora', 'sso:conn-1');
    await deactivateOwner(s, name, 'sso:conn-1');
    await mark(name, { until: PAST });
    await closeEndedExternals(s);
    expect(await reactivateOwner(s, name, { onlyClosedBy: 'sso:conn-1' })).toBe(false);
    expect((await s.getOwner(name))!.disabledAt).toBeTruthy();
  });

  it('before the last day the other party opens its own closing, as before', async () => {
    const name = await account('dora', 'sso:conn-1');
    await deactivateOwner(s, name, 'sso:conn-1');
    await mark(name, { until: new Date(Date.now() + 86_400_000).toISOString() });
    expect(await closeEndedExternals(s)).toBe(0);
    expect(await reactivateOwner(s, name, { onlyClosedBy: 'sso:conn-1' })).toBe(true);
    expect((await s.getOwner(name))!.disabledAt).toBeFalsy();
  });

  it('a closing by the operator stays the operator\'s, and an account the operator opens stays open', async () => {
    const name = await account('erin');
    await deactivateOwner(s, name, 'carol');
    await mark(name, { until: PAST });
    expect(await closeEndedExternals(s)).toBe(0);
    expect((await s.getOwner(name))!.disabledBy).toBe('carol');
    expect((await reactivateOwnerByOperator(s, name)).ok).toBe(true);
    expect(await closeEndedExternals(s)).toBe(0);
    expect((await s.getOwner(name))!.disabledAt).toBeFalsy();
  });
});

it('an ended mark behind 5000 marks of closed accounts is read, and its account is closed', async () => {
  // 5000 is the most the round read at one time.
  await s.transaction(async () => {
    for (let i = 0; i < 5000; i++) await mark(`a${String(i).padStart(5, '0')}`, { until: PAST, closedAt: PAST });
  });
  await account('zoe');
  await mark('zoe', { until: PAST });
  expect(await closeEndedExternals(s)).toBe(1);
  expect((await s.getOwner('zoe'))!.disabledAt).toBeTruthy();
}, 60_000);
