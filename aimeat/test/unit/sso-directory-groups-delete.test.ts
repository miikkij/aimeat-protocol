/**
 * @file test/unit/sso-directory-groups-delete.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Deleting an SSO connection deletes the directory groups it pushed: they are kept under
 *   the node's own principal (services/sso-record/directory-groups.ts), nothing reads them once the
 *   connection is gone, and without this they stayed in storage for good. Another connection's
 *   groups stay.
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, SsoConnectionRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { deleteSsoConnectionAdmin } from '../../src/services/sso/connections.js';
import { updateDirectoryGroups, directoryKey } from '../../src/services/sso-record/directory-groups.js';

const NODE = 'node-test';
const config = { nodeId: NODE, ssoConnectionsLocked: false } as unknown as AimeatConfig;
let storage: Storage;

async function connection(id: string): Promise<SsoConnectionRecord> {
  const now = new Date().toISOString();
  await storage.createSsoConnection({
    id, name: id, organismId: null, domains: [`${id}.example`],
    saml: { idpEntityId: `https://${id}.example`, ssoUrl: `https://${id}.example/sso`, idpCerts: [] },
    allowIdpInitiated: false, loginVisibility: 'hidden', createdBy: 'op', createdAt: now, updatedAt: now,
  } as unknown as SsoConnectionRecord);
  const conn = (await storage.getSsoConnection(id))!;
  await updateDirectoryGroups(storage, NODE, conn, () => ({
    g1: { id: 'g1', displayName: 'Finance', members: ['alice'], createdAt: now, updatedAt: now },
  }));
  return conn;
}

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('deleting an SSO connection', () => {
  it('deletes its directory groups and leaves another connection\'s', async () => {
    await connection('conn-a');
    await connection('conn-b');
    expect(await storage.getMemory(`system@${NODE}`, directoryKey('conn-a'))).not.toBeNull();

    const out = await deleteSsoConnectionAdmin(config, storage, 'conn-a');
    expect(out).toEqual({ ok: true });
    expect(await storage.getMemory(`system@${NODE}`, directoryKey('conn-a'))).toBeNull();
    expect(await storage.getMemory(`system@${NODE}`, directoryKey('conn-b'))).not.toBeNull();
  });

  it('a connection that does not exist deletes nothing', async () => {
    await connection('conn-b');
    const out = await deleteSsoConnectionAdmin(config, storage, 'conn-gone');
    expect(out).toMatchObject({ ok: false, status: 404 });
    expect(await storage.getMemory(`system@${NODE}`, directoryKey('conn-b'))).not.toBeNull();
  });
});
