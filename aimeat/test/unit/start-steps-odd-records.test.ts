/**
 * @file test/unit/start-steps-odd-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three steps the node runs once at its start read records an account can write itself. A
 *   record of another shape than the step expects is passed over, and the step does its work for every
 *   other account: the grants of removed agents, the plain hashes of identity checks and the audience of
 *   data packages.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/start-steps-odd-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V5-9 to V5-11).
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';
import { NO_STOPS, bindStopState } from '../../src/services/agent-record/stop-rules.js';
import { CONNECTORS_KEY } from '../../src/services/connector/registry.js';
import { clearRemovedAgentGrantsOnce } from '../../src/services/agent/clear-removed-agent-grants-once.js';
import { listMcpGrants, putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { rekeyIdentityHashesOnce } from '../../src/services/account/identity-proof.js';
import { readVerificationHistory, recordVerification } from '../../src/services/account/verification-history.js';
import { audienceRecordKey, recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

const NODE = 'node-start';
const ALICE = `alice@${NODE}`;
const MALLORY = `mallory@${NODE}`;
/** An object that turns into no text: String() of it throws. */
const NO_TEXT = { toString: 1, valueOf: 1 };
const at = '2026-10-01T00:00:00.000Z';

let db: SqliteStorage;
let storage: Storage;
let config: AimeatConfig;

const put = (ownerGaii: string, key: string, value: unknown) =>
  storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);

beforeEach(async () => {
  setThisNodeId(NODE);
  bindStopState(NO_STOPS);
  db = new SqliteStorage(':memory:');
  storage = db as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'a'.repeat(64) } as AimeatConfig;
  for (const name of ['alice', 'mallory']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
});
afterEach(() => { db.close(); });

describe('the grants of removed agents', () => {
  it('a connector list with something else than names stops nobody\'s grants from being cleared', async () => {
    await put(MALLORY, CONNECTORS_KEY, { connectors: [null, { agents: [NO_TEXT, null, 7, ['x']] }, { agents: 'scout' }] });
    // USE KEPT: the names in a list still say which agents there were.
    await put(ALICE, CONNECTORS_KEY, { connectors: [{ id: 'c1', agents: ['scout'] }] });
    await putMcpGrant(storage, { type: 'aimeat:McpGrant', ownerGhii: ALICE, server: 'tickets', serverId: 's1', grantee: `scout#${ALICE}`, tools: '*', expires: null, grantedBy: ALICE, grantedAt: at });
    expect(await clearRemovedAgentGrantsOnce(storage, config)).toEqual({ cleared: [`scout#${ALICE}`] });
    expect(await listMcpGrants(storage, ALICE)).toEqual([]);
  });
});

describe('the plain hashes of identity checks', () => {
  const plain = createHash('sha256').update('an-identity-code').digest('hex');

  it('a history with something else than entries stops nobody\'s hash from being keyed', async () => {
    await recordVerification(storage, ALICE, { level: 3, method: 'ftn', credentialHash: plain });
    await recordVerification(storage, ALICE, { level: 1, method: 'email' });
    const own = { entries: [null, 'x', { credentialHash: 7 }, { credentialHash: NO_TEXT }, { credentialHash: plain }] };
    await put(MALLORY, 'identity-verifications.history', own);
    await put(serviceNamespaceOf(MALLORY), 'identity-verifications.log', { entries: [null, { credentialHash: NO_TEXT }, { credentialHash: plain }] });

    expect(await rekeyIdentityHashesOnce(storage, config)).toBe(2);
    // USE KEPT: the history the node wrote is whole, with the hash keyed.
    const [ftn, email] = await readVerificationHistory(storage, ALICE);
    expect([ftn.method, email.method]).toEqual(['ftn', 'email']);
    expect(ftn.credentialHash).toBeTruthy();
    expect(ftn.credentialHash).not.toBe(plain);
    // A record of the same name in an account's own memory is that account's, and stays as it is.
    expect((await storage.getMemory(MALLORY, 'identity-verifications.history'))?.value).toEqual(own);
    expect(await rekeyIdentityHashesOnce(storage, config)).toBeNull();
  });
});

describe('the audience of data packages', () => {
  const H = (c: string) => c.repeat(64);
  const file = (ownerGaii: string, key: string, value: unknown) => {
    const data = Buffer.from(JSON.stringify(value));
    return storage.createStorageFile({ key, ownerGaii, visibility: 'public', mimeType: 'application/json', size: data.length, data, tags: [], createdAt: at });
  };

  it('a pointer whose hash is no text stops nobody\'s package from getting its audience', async () => {
    for (const [name, contentHash] of [['a', 7], ['b', NO_TEXT], ['c', ['x']], ['d', null]] as const) {
      await file(MALLORY, `datapkg/${name}/latest.json`, { packageId: `pkg:mallory/${name}`, name, contentHash });
    }
    await file(MALLORY, 'datapkg/e/latest.json', [null]);
    // USE KEPT: a pointer with no visibility is a public package.
    await file(ALICE, 'datapkg/plants/latest.json', { packageId: 'pkg:alice/plants', name: 'plants', contentHash: `sha256:${H('1')}`, descriptorUrl: '', updatedAt: at });
    await file(ALICE, `datapkg/plants/${H('1')}/datapackage.json`, { name: 'plants', resources: [] });
    expect(await recordDatapackageAudiencesOnce(storage, config)).toEqual({ ran: true, recorded: 1 });
    const { items } = await storage.listAllMemory({ prefix: audienceRecordKey('plants') });
    expect(items).toHaveLength(1);
    expect(items[0]!.value).toMatchObject({ visibility: 'public' });
  });
});
