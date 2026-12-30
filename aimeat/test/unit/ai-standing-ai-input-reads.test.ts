/**
 * @file test/unit/ai-standing-ai-input-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's feed line when an agent hands a private record or file of the owner to a
 *   model on the permission memory:read-as-owner (services/ai-inputs/inputs.ts), on the real SQLite store.
 *   RECORDED: a record and a file that only that permission opened, one line per word and day.
 *   KEPT: the content still reaches the model. The owner in person and an app grant leave no line; nor
 *   does an agent that reads its own record or file, or one the owner already shows to their agents.
 * @usage pnpm exec vitest run test/unit/ai-standing-ai-input-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestContext } from '../../src/utils/request-context.js';
import { initStandingUse, shutdownStandingUse, STANDING_USED_KIND } from '../../src/services/ai-standing/use.js';
import { aiReadViewerOf } from '../../src/services/ai/read-viewer.js';
import { readAiFile, readAiRecords } from '../../src/services/ai-inputs/inputs.js';
import { systemReader } from '../../src/services/classification/reader.js';

const NODE = 'node-test';
const ALICE = `alice@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const WORD = 'memory:read-as-owner';
const AT = '2026-12-30T08:00:00.000Z';

let storage: Storage;
let config: AimeatConfig;

const agent = aiReadViewerOf({ principal: SCOUT, owner: 'alice', roles: ['agent'], scopes: ['ai:use', 'memory:read', 'storage:read', WORD] })!;
const person = aiReadViewerOf({ principal: ALICE, owner: 'alice', roles: ['owner'], scopes: ['*'] })!;
const app = aiReadViewerOf({ principal: ALICE, owner: 'alice', roles: ['app'], scopes: ['ai:use', 'memory:read', 'storage:read'] })!;

async function lines(): Promise<Array<{ word: string; call: string }>> {
  await shutdownStandingUse();
  const events = await storage.listAccountEvents({ ownerGhii: ALICE, limit: 100 });
  return events.filter(e => e.kind === STANDING_USED_KIND).map(e => ({ word: String(e.data?.word), call: String(e.data?.call) }));
}

const inRequest = <T>(run: () => Promise<T>) => requestContext.run({ requestId: 'r1', route: 'POST /v1/ai/jobs' }, run);
const readRecord = (key: string, viewer: typeof agent) => inRequest(async () =>
  (await readAiRecords({ storage, config }, systemReader({ storage, config }, ALICE), ALICE, [{ key }], { capability: 'text' }, viewer))[0].value);
const readFile = (owner: string, key: string, viewer: typeof agent) => inRequest(async () =>
  (await readAiFile({ storage, config }, systemReader({ storage, config }, ALICE), owner, key, { capability: 'text' }, { config, viewer }))?.data.toString());

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: AT } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  await storage.createAgent({ gaii: SCOUT, name: 'scout', owner: 'alice', publicKey: 'pk-scout', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: AT, lastSeen: AT } as never);
  const rec = (ownerGaii: string, key: string, value: string, visibility: string) =>
    storage.setMemory({ ownerGaii, key, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as never);
  await rec(ALICE, 'diary', 'private words', 'private');
  await rec(ALICE, 'plan', 'shared words', 'owner');
  await rec(SCOUT, 'own', 'agent words', 'private');
  const file = (ownerGaii: string, key: string, text: string, visibility: string) => storage.createStorageFile({
    ownerGaii, key, data: Buffer.from(text), size: text.length, mimeType: 'text/plain', visibility, tags: [], createdAt: AT,
  } as never);
  await file(ALICE, 'letter.txt', 'private letter', 'private');
  await file(ALICE, 'poster.txt', 'public poster', 'public');
  await file(SCOUT, 'draft.txt', 'agent draft', 'private');
  initStandingUse(storage, config);
});
afterEach(async () => { await shutdownStandingUse(); });

describe('an agent hands the owner\'s private content to a model', () => {
  it('RECORDED: a private record leaves one line, with the call that read it', async () => {
    expect(await readRecord('diary', agent)).toBe('private words');
    expect(await readRecord('diary', agent)).toBe('private words');
    expect(await lines()).toEqual([{ word: WORD, call: 'POST /v1/ai/jobs' }]);
  });

  it('RECORDED: a private file leaves one line', async () => {
    expect(await readFile(ALICE, 'letter.txt', agent)).toBe('private letter');
    expect(await lines()).toEqual([{ word: WORD, call: 'POST /v1/ai/jobs' }]);
  });
});

describe('a read that did not need the permission', () => {
  it('KEPT: the agent\'s own content and what the owner shows to their agents leave no line', async () => {
    expect(await readRecord('own', agent)).toBe('agent words');
    expect(await readRecord('plan', agent)).toBe('shared words');
    expect(await readFile(SCOUT, 'draft.txt', agent)).toBe('agent draft');
    expect(await readFile(ALICE, 'poster.txt', agent)).toBe('public poster');
    expect(await lines()).toEqual([]);
  });

  it('KEPT: the owner in person and an app of theirs read as before and leave no line', async () => {
    for (const viewer of [person, app]) {
      expect(await readRecord('diary', viewer)).toBe('private words');
      expect(await readFile(ALICE, 'letter.txt', viewer)).toBe('private letter');
    }
    expect(await lines()).toEqual([]);
  });

  it('KEPT: a record that does not exist leaves no line', async () => {
    expect(await readRecord('missing', agent)).toBeUndefined();
    expect(await lines()).toEqual([]);
  });
});
