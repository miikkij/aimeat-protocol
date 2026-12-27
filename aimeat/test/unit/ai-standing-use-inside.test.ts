/**
 * @file test/unit/ai-standing-use-inside.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's feed line of an act done without asking (services/ai-standing/use.ts) for a
 *   permission that is asked inside the work, on the real SQLite store (security review portion 38,
 *   F-910faa33af).
 *   ATTACK: an agent that reads its owner's memory, consents, connected accounts, mailbox or groups on a
 *   word given by name, or passes a route that takes one of several words on such a word, leaves one
 *   line per word and day.
 *   KEPT: the owner in person, an app grant and an ecosystem app leave none; nor does an agent refused,
 *   an agent admitted on an ordinary word, or a check that names no principal.
 * @usage pnpm exec vitest run test/unit/ai-standing-use-inside.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 38, F-910faa33af).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestContext, noteCurrentTool } from '../../src/utils/request-context.js';
import { requireAnyScope, requireRoleOrScope } from '../../src/auth/middleware.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { initStandingUse, shutdownStandingUse, STANDING_USED_KIND } from '../../src/services/ai-standing/use.js';
import { readsAsOwner } from '../../src/services/owner-scope/scope-read.js';
import { listConsentsFor } from '../../src/services/consent/consent-read.js';
import { connectionHoldersOf } from '../../src/services/connections/access.js';
import { mailboxReaderOf, readOwnerInbox } from '../../src/services/owner/mailbox-reads.js';
import { sharingGroupsFor } from '../../src/services/sharing-groups/reach.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const SCOUT = `scout#${ALICE}`;

let storage: Storage;
let config: AimeatConfig;

const agent = (...scopes: string[]) => ({ sub: SCOUT, owner: 'alice', roles: ['agent'], scopes });
const person = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] };
const app = (...scopes: string[]) => ({ sub: 'alice', owner: 'alice', roles: ['app'], scopes });
const eco = (...scopes: string[]) => ({ sub: `eco:drum-news#${ALICE}`, owner: 'alice', roles: ['ecosystem'], scopes });
const caller = (auth: { sub: string; owner: string; roles: string[]; scopes: string[] }): CallerContext => callerFromAuth(auth, NODE, storage);

/** The lines on alice's feed after the buffer is written: the word and the call of each. */
async function lines(): Promise<Array<{ word: string; call: string }>> {
  await shutdownStandingUse();
  const events = await storage.listAccountEvents({ ownerGhii: ALICE, limit: 100 });
  return events.filter(e => e.kind === STANDING_USED_KIND).map(e => ({ word: String(e.data?.word), call: String(e.data?.call) }));
}

/** Run a guard as Express would; true when it called next(). */
function passes(guard: (req: Request, res: Response, next: () => void) => void, auth: unknown): boolean {
  let through = false;
  const res = { headersSent: false, status() { return res; }, json() { return res; }, setHeader() { return res; }, getHeader() { return undefined; } } as unknown as Response;
  guard({ auth, method: 'GET', baseUrl: '', path: '/v1/thing', headers: {} } as unknown as Request, res, () => { through = true; });
  return through;
}

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  initStandingUse(storage, config);
});
afterEach(async () => { await shutdownStandingUse(); });

describe('F-910faa33af: a permission asked inside the work', () => {
  it('ATTACK: a read of the owner\'s private memory leaves one line, with the tool that made it', async () => {
    requestContext.run({ requestId: 'r1', route: 'POST /v1/mcp' }, () => {
      noteCurrentTool('aimeat_memory_list');
      for (let i = 0; i < 3; i++) expect(readsAsOwner(caller(agent('memory:read', 'memory:read-as-owner')))).toBe(true);
    });
    expect(await lines()).toEqual([{ word: 'memory:read-as-owner', call: 'tool aimeat_memory_list' }]);
  });

  it('ATTACK: a second read the same day leaves no second line', async () => {
    readsAsOwner(caller(agent('memory:read-as-owner')));
    expect(await lines()).toHaveLength(1);
    initStandingUse(storage, config);
    readsAsOwner(caller(agent('memory:read-as-owner')));
    expect(await lines()).toHaveLength(1);
  });

  it('ATTACK: the owner\'s consents, connected accounts, mailbox and groups each leave their line', async () => {
    await requestContext.run({ requestId: 'r1', route: 'GET /v1/consent' }, async () => {
      await listConsentsFor(storage, caller(agent('consent:read-as-owner')));
      expect(connectionHoldersOf(SCOUT, ALICE, ['connections:read-as-owner'], 'read')).toEqual([SCOUT, ALICE]);
      await readOwnerInbox({ storage, config }, mailboxReaderOf(agent('messages:read-as-owner'), NODE)!, { page: 1, perPage: 10 });
      await sharingGroupsFor(storage, caller(agent('consent:groups')));
    });
    const got = await lines();
    expect(got.map(l => l.word).sort()).toEqual(['connections:read-as-owner', 'consent:groups', 'consent:read-as-owner', 'messages:read-as-owner']);
    expect(new Set(got.map(l => l.call))).toEqual(new Set(['GET /v1/consent']));
  });

  it('ATTACK: a route that takes one of several words notes the word given by name that admitted', async () => {
    expect(passes(requireAnyScope('app:write', 'social:members'), agent('social:members'))).toBe(true);
    expect(passes(requireRoleOrScope('owner', 'memory:read-as-owner'), agent('memory:read-as-owner'))).toBe(true);
    expect((await lines()).map(l => l.word).sort()).toEqual(['memory:read-as-owner', 'social:members']);
  });

  it('KEPT: the owner in person, an app and an ecosystem app read as before and leave no line', async () => {
    expect(readsAsOwner(caller(person))).toBe(true);
    expect(readsAsOwner(caller(app('memory:read')))).toBe(true);
    expect(readsAsOwner(caller(eco('memory:read-as-owner')))).toBe(true);
    await listConsentsFor(storage, caller(person));
    await readOwnerInbox({ storage, config }, mailboxReaderOf(person, NODE)!, { page: 1, perPage: 10 });
    expect(passes(requireAnyScope('social:members'), person)).toBe(true);
    expect(await lines()).toEqual([]);
  });

  it('KEPT: a refusal, an ordinary word and a check that names no principal leave no line', async () => {
    expect(readsAsOwner(caller(agent('*')))).toBe(false);
    expect(passes(requireAnyScope('social:members'), agent('memory:read'))).toBe(false);
    // The ordinary word admits: the word given by name was not needed.
    expect(passes(requireAnyScope('app:write', 'social:members'), agent('app:write', 'social:members'))).toBe(true);
    expect(connectionHoldersOf(SCOUT, ALICE, ['connections:use', 'connections:read-as-owner'], 'name')).toEqual([SCOUT, ALICE]);
    expect(readsAsOwner({ kind: 'agent', has: () => true })).toBe(true);
    expect(await lines()).toEqual([]);
  });
});
