/**
 * @file test/unit/public-update-app-mark.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app mark of a public record after the owner approves new content for it (finding
 *   F-e3bb6cd709). A record carries the stable id of the app whose grant wrote its value
 *   (MemoryRecord.writtenByApp), so a person can see, export and delete what one app wrote. New content
 *   for a public record by an app the publish gate asks about is held and written on approval as the
 *   owner (apply-public-update.ts), and that write kept the mark of the value it replaced: the writing
 *   app's content was marked as the earlier app's, and an agent's content kept an app's mark. Now the
 *   held change records its writer's app and the approval marks the record with it (or with none).
 *   Through writeMemoryRecord as the app grant and decidePublishRequest as the owner, on real SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/public-update-app-mark.test.ts
 * @version-history
 *   2026-12-14 — Initial (F-e3bb6cd709): red on the code before the held change recorded the app
 *     (the approved record kept the mark app_x).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const KEY = 'site.text';

let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });
const owner = () => ({ caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, NODE, storage) });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test', publishGate: 'agents-and-apps' } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createAgent({ name: 'claude', owner: 'alice', gaii: `claude#${ALICE}`, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: at, lastSeen: at } as never);
  for (const [filename, appId] of [['x.html', 'app_x'], ['y.html', 'app_y']]) {
    await storage.ensureAppIdentity({ ownerGhii: ALICE, ownerName: 'alice', filename, appId, createdAt: at });
  }
  // The public record app x wrote.
  await storage.setMemory({ key: KEY, ownerGaii: ALICE, value: { text: 'by x' }, writtenByApp: 'app_x', visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
});

/** Write new content for the public record as `who`, which the gate asks about, and answer the request id. */
async function heldWrite(who: { principal: string; roles: string[]; app?: string }, text: string): Promise<string> {
  const out = await writeMemoryRecord(ctx(), {
    principal: who.principal, targetGaii: ALICE, scopes: ['memory:write'], roles: who.roles, ...(who.app ? { app: who.app } : {}),
  }, { key: KEY, value: { text }, visibility: 'public', gatePublic: true, pipeline: 'test' } as never);
  if (!out.ok || !('held' in out) || !out.held || !out.publishRequest) throw new Error(`not held: ${JSON.stringify(out).slice(0, 300)}`);
  return out.publishRequest.request_id;
}

describe('the app mark of an approved public update', () => {
  it('names the app that wrote the new content, not the app that wrote the value it replaced', async () => {
    const id = await heldWrite({ principal: ALICE, roles: ['app'], app: 'alice/y.html' }, 'by y');
    // Until the owner answers, the record is as app x wrote it.
    expect((await storage.getMemory(ALICE, KEY))?.writtenByApp).toBe('app_x');
    expect(await decidePublishRequest(ctx(), owner(), id, 'approve')).toMatchObject({ ok: true });
    const r = await storage.getMemory(ALICE, KEY);
    // Kept: the approved content is public.
    expect([r?.visibility, r?.value]).toEqual(['public', { text: 'by y' }]);
    expect(r?.writtenByApp).toBe('app_y');
  });

  it('carries no app mark when an agent wrote the new content', async () => {
    const id = await heldWrite({ principal: `claude#${ALICE}`, roles: ['agent'] }, 'by the agent');
    expect(await decidePublishRequest(ctx(), owner(), id, 'approve')).toMatchObject({ ok: true });
    const r = await storage.getMemory(ALICE, KEY);
    expect(r?.value).toEqual({ text: 'by the agent' });
    expect(r?.writtenByApp ?? null).toBeNull();
  });
});
