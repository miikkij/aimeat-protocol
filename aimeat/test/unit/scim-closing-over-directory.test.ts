/**
 * @file scim-closing-over-directory.test.ts
 * @description change-prover run of 2026-12-15 (F-7d38c4ccf6): an account the directory switched off,
 *   which the operator then closes as well, stays closed when the directory later sends active:true.
 *   Real in-memory SQLite storage and the real SCIM router.
 * @usage cd aimeat && pnpm exec vitest run test/unit/scim-closing-over-directory.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (change-prover).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { scimRouter } from '../../src/routes/scim.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { deactivateOwnerByOperator } from '../../src/services/owner/lifecycle.js';

const NODE_ID = 'aimeat-local-001-dev';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

describe('SCIM: a closing made over the directory\'s own closing', () => {
  let storage: SqliteStorage;
  let server: http.Server;
  let base: string;
  let config: AimeatConfig;
  const CONN = 'northwind';
  let token = '';

  async function scim(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}/v1/scim/v2/${CONN}${path}`, {
      method, headers: { 'Content-Type': 'application/scim+json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  const createUser = (who: string) => scim('POST', '/Users', {
    schemas: [USER_SCHEMA], userName: `${who}@northwind.com`, displayName: who, active: true,
    emails: [{ value: `${who}@northwind.com`, primary: true }],
  });
  const setActive = (id: string, value: boolean) =>
    scim('PATCH', `/Users/${id}`, { schemas: [PATCH_SCHEMA], Operations: [{ op: 'replace', path: 'active', value }] });

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE_ID, ssoEnabled: true, registrationMode: 'open' } as AimeatConfig;
    const app = express();
    app.use(scimRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    config.baseUrl = base;
    const now = new Date().toISOString();
    await storage.createSsoConnection({
      id: CONN, name: 'Northwind Oy', organismId: null, domains: ['northwind.com'], saml: null,
      allowIdpInitiated: false, loginVisibility: 'hidden', createdBy: 'op', createdAt: now, updatedAt: now,
    });
    token = `aimeat_scim_${randomBytes(16).toString('hex')}`;
    await storage.updateSsoConnection(CONN, { scimTokenHash: createHash('sha256').update(token).digest('hex'), scimTokenCreatedAt: now });
    await storage.createOwner({ name: 'opal', displayName: 'Opal', publicKey: 'x', roles: ['owner', 'operator'], createdAt: now });
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    storage.close();
  });

  it('the operator closes an account the directory had closed; the directory\'s active:true does not reopen it', async () => {
    const id = (await createUser('erkki')).body.id as string;
    expect((await setActive(id, false)).status).toBe(200);
    // The operator's own disable (POST /v1/admin/owners/:name/disable and the MCP tool call this).
    const op = await deactivateOwnerByOperator(storage, id, 'opal');
    expect(op.ok).toBe(true);
    await setActive(id, true);
    expect((await storage.getOwner(id))!.disabledAt ?? null).not.toBeNull();
  });
});
