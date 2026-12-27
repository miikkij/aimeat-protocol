/**
 * @file test/unit/publish-ask-from-meta-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate's answer that a presigned upload carries keeps which publisher's app asked, so the
 *   request filed after the upload is seen by that app and by no app of the same file name (security
 *   review portion 76, F-22f28f9f61).
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-ask-from-meta-app.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { fileAppPublishAsk, publishAskFromMeta } from '../../src/services/app/publish-gate.js';
import { listPublishRequestsFor } from '../../src/services/publish-decisions/decide.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const NODE = 'unit-node';
const ALICE = `alice@${NODE}`;
const REQUESTER = { principal: `eco:helper-html#${ALICE}`, kind: 'app', sub: ALICE, app: 'alice/helper.html' };
let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://unit.test', publishGate: 'agents-and-apps' } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ ghii: ALICE, nodeId: NODE, ownerName: 'alice', username: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
});

/** The answer as the upload token gives it back: written to JSON and read again. */
const carried = (requester: object) => publishAskFromMeta(JSON.parse(JSON.stringify({ kind: 'ask', requester })));

describe('the app of a carried publish answer', () => {
  it('ATTACK: is kept, so an app of another publisher with the same file name does not see the request', async () => {
    const ask = carried(REQUESTER);
    if (ask?.kind !== 'ask') throw new Error('no ask');
    expect(ask.requester).toEqual(REQUESTER);
    await fileAppPublishAsk({ storage, config }, { ownerName: 'alice', filename: 'site.html', versionNumber: 1 }, { requester: ask.requester, change: { field: 'listing', from: 'unlisted', to: 'listed' } });
    const seen = async (app: string) => {
      const caller = callerFromAuth({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['memory:write'], app }, NODE, storage);
      const r = await listPublishRequestsFor({ storage, config }, { caller, app });
      return r.ok ? r.requests.length : -1;
    };
    expect([await seen('alice/helper.html'), await seen('bob/helper.html')]).toEqual([1, 0]);
  });

  it('USE KEPT: an answer signed before the app was recorded, and an agent\'s, are read as before', () => {
    const { app, ...before } = REQUESTER;
    expect(carried(REQUESTER)).toEqual({ kind: 'ask', requester: { ...before, app } });
    expect(carried(before)).toEqual({ kind: 'ask', requester: before });
    const agent = { principal: `claude#${ALICE}`, kind: 'agent', sub: `claude#${ALICE}` };
    expect(carried(agent)).toEqual({ kind: 'ask', requester: agent });
    expect(carried({ ...before, app: { x: 1 } })).toEqual({ kind: 'ask', requester: before });
    expect(publishAskFromMeta({ kind: 'allowed' })).toEqual({ kind: 'allowed' });
  });
});
