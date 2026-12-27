/**
 * @file scim-closings.test.ts
 * @description The SCIM endpoint (routes/scim.ts, services/sso/scim-users.ts, services/sso/internal/scim-groups.ts)
 *   against real in-memory SQLite storage, for the security audit of 2026-12-15:
 *   - F-7d38c4ccf6: `active: true` from the directory lifts only a closing the directory made; the
 *     operator's and the home node's closings hold (PATCH, PUT and the adoption on create).
 *   - F-675b678e4c: a group push naming more member values than a group may hold is refused before
 *     any account is read.
 *   - F-616fefa995 (the developer's decision of 2026-12-15): a connection made again under an id
 *     whose earlier connection left accounts, sign-in links or managed agents is refused with
 *     RESTORE_REQUIRED, and made with `restore: true` it manages them again.
 *   And the designed uses: the directory creates, switches off and switches on its own accounts, and
 *   pushes a group of its own people; a connection under a new id is made as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/scim-closings.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-15 — F-616fefa995: the recreate test asserts the decided contract; a new id and an
 *     id with only a link or a managed agent left.
 *   v1.0.0 — 2026-12-15 — Initial (F-7d38c4ccf6, F-675b678e4c, F-616fefa995).
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { scimRouter } from '../../src/routes/scim.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deactivateOwner } from '../../src/services/owner/lifecycle.js';
import { deleteSsoConnectionAdmin, createSsoConnection } from '../../src/services/sso/connections.js';

const NODE_ID = 'aimeat-local-001-dev';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const emailHashOf = (email: string): string => createHash('sha256').update(email.toLowerCase().trim()).digest('hex');

describe('SCIM: whose closing the directory lifts, and the group member limit', () => {
  let storage: SqliteStorage;
  let server: http.Server;
  let base: string;
  let config: AimeatConfig;
  const CONN = 'northwind';
  let token = '';

  async function makeConnection(): Promise<string> {
    const now = new Date().toISOString();
    await storage.createSsoConnection({
      id: CONN, name: 'Northwind Oy', organismId: null, domains: ['northwind.com'], saml: null,
      allowIdpInitiated: false, loginVisibility: 'hidden', createdBy: 'op', createdAt: now, updatedAt: now,
    });
    return mintTokenFor(CONN);
  }

  async function mintTokenFor(id: string): Promise<string> {
    const raw = `aimeat_scim_${randomBytes(16).toString('hex')}`;
    await storage.updateSsoConnection(id, { scimTokenHash: createHash('sha256').update(raw).digest('hex'), scimTokenCreatedAt: new Date().toISOString() });
    return raw;
  }

  async function scim(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}/v1/scim/v2/${CONN}${path}`, {
      method, headers: { 'Content-Type': 'application/scim+json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  const createUser = (who: string, extra: Record<string, unknown> = {}) => scim('POST', '/Users', {
    schemas: [USER_SCHEMA], userName: `${who}@northwind.com`, displayName: who, active: true,
    emails: [{ value: `${who}@northwind.com`, primary: true }], ...extra,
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
    token = await makeConnection();
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    storage.close();
  });

  // ── The designed use ──

  it('use kept: the directory creates an account, switches it off and on again', async () => {
    const made = await createUser('aino');
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    const off = await setActive(id, false);
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    expect((await storage.getOwner(id))!.disabledBy).toBe(`sso:${CONN}`);
    const on = await setActive(id, true);
    expect(on.status).toBe(200);
    expect(on.body.active).toBe(true);
    expect((await storage.getOwner(id))!.disabledAt ?? null).toBeNull();
  });

  // ── F-7d38c4ccf6 ──

  it('the operator\'s closing holds against the directory\'s PATCH active:true, and the answer says so', async () => {
    const id = (await createUser('bertta')).body.id as string;
    await deactivateOwner(storage, id, 'operatorname');
    const r = await setActive(id, true);
    // SCIMMY answers 204 when the PATCH left the resource as it was, which is the case here.
    expect(r.status).toBe(204);
    const read = await scim('GET', `/Users/${id}`);
    expect(read.body.active).toBe(false);
    const owner = (await storage.getOwner(id))!;
    expect(owner.disabledAt).toBeTruthy();
    expect(owner.disabledBy).toBe('operatorname');
  });

  it('the home node\'s closing holds against a routine PUT with active:true; the other fields still change', async () => {
    const id = (await createUser('cilla')).body.id as string;
    await deactivateOwner(storage, id, 'federation:home.example');
    const r = await scim('PUT', `/Users/${id}`, {
      schemas: [USER_SCHEMA], userName: 'cilla@northwind.com', displayName: 'Cilla Renamed', active: true,
      emails: [{ value: 'cilla@northwind.com', primary: true }],
    });
    expect(r.status).toBe(200);
    expect(r.body.active).toBe(false);
    expect(r.body.displayName).toBe('Cilla Renamed');
    expect((await storage.getOwner(id))!.disabledBy).toBe('federation:home.example');
  });

  it('adopting an account the operator switched off, with active:true, does not switch it on', async () => {
    const now = new Date().toISOString();
    const kp = await generateKeyPair();
    await storage.createOwner({ name: 'doris', displayName: 'Doris', publicKey: kp.publicKey, roles: ['owner'], createdAt: now });
    await storage.createGHII({
      username: 'doris', nodeId: NODE_ID, ghii: `doris@${NODE_ID}`, displayName: 'Doris',
      emailHash: emailHashOf('doris@northwind.com'), emailVerifiedAt: now, verificationLevel: 1,
      verificationMethod: 'email', ownerName: 'doris', totpEnabled: false, createdAt: now, updatedAt: now,
    });
    await deactivateOwner(storage, 'doris', 'operatorname');
    const r = await createUser('doris');
    expect(r.status).toBe(201);
    expect(r.body.id).toBe('doris');                       // adopted, as before
    expect(r.body.active).toBe(false);
    expect((await storage.getOwner('doris'))!.disabledBy).toBe('operatorname');
  });

  // ── F-675b678e4c ──

  it('use kept: the directory pushes a group of its own people', async () => {
    const e = (await createUser('erin')).body.id as string;
    const r = await scim('POST', '/Groups', { schemas: [GROUP_SCHEMA], displayName: 'Myynti', members: [{ value: e }, { value: 'aino' }] });
    expect(r.status).toBe(201);
    expect(r.body.members.map((m: { value: string }) => m.value).sort()).toEqual(['aino', e].sort());
  });

  it('a group push naming more member values than a group may hold is refused before any account is read', async () => {
    const members = Array.from({ length: 5001 }, (_, i) => ({ value: `nobody${i}` }));
    const reads = vi.spyOn(storage, 'getOwner');
    try {
      const r = await scim('POST', '/Groups', { schemas: [GROUP_SCHEMA], displayName: 'Liian iso', members });
      expect(r.status).toBe(400);
      expect(r.body.scimType).toBe('invalidValue');
      expect(reads.mock.calls.filter(([name]) => String(name).startsWith('nobody')).length).toBe(0);
    } finally {
      reads.mockRestore();
    }
  });

  // ── F-616fefa995: the developer's decision of 2026-12-15 ──

  // Changed on the developer's decision of 2026-12-15 (F-616fefa995)
  it('a connection made again under an id whose accounts remain is refused, and with restore: true manages them again', async () => {
    const before = await scim('GET', '/Users');
    expect(before.body.totalResults).toBeGreaterThan(0);
    const del = await deleteSsoConnectionAdmin(config, storage, CONN);
    expect(del.ok).toBe(true);
    const input = { id: CONN, name: 'Northwind Oy', domains: ['northwind.com'], login_visibility: 'hidden' };
    const refused = await createSsoConnection(config, storage, input, 'op');
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.status).toBe(409);
    expect(refused.code).toBe('RESTORE_REQUIRED');
    expect(refused.message).toContain(`${before.body.totalResults} accounts`);
    expect(refused.message).toContain('"restore": true');
    expect(await storage.getSsoConnection(CONN)).toBeNull();          // nothing was made

    const restored = await createSsoConnection(config, storage, { ...input, restore: true }, 'op');
    expect(restored.ok).toBe(true);
    token = await mintTokenFor(CONN);
    const after = await scim('GET', '/Users');
    expect(after.status).toBe(200);
    expect(after.body.totalResults).toBe(before.body.totalResults);
    // ...and may switch one of them off.
    const off = await setActive('aino', false);
    expect(off.body.active).toBe(false);
  });

  it('use kept: a connection under a new id is made as before, with or without restore', async () => {
    const plain = await createSsoConnection(config, storage, { id: 'fabrikam', name: 'Fabrikam', domains: ['fabrikam.com'] }, 'op');
    expect(plain.ok).toBe(true);
    const flagged = await createSsoConnection(config, storage, { id: 'litware', name: 'Litware', domains: ['litware.com'], restore: true }, 'op');
    expect(flagged.ok).toBe(true);
    expect((await storage.getSsoConnection('fabrikam'))?.name).toBe('Fabrikam');
    expect((await storage.getSsoConnection('litware'))?.name).toBe('Litware');
  });

  it('an id whose earlier connection left only a sign-in link, or only a managed agent, is refused too', async () => {
    const now = new Date().toISOString();
    const kp = await generateKeyPair();
    await storage.createOwner({ name: 'greta', displayName: 'Greta', publicKey: kp.publicKey, roles: ['owner'], createdAt: now });
    await storage.createGHII({
      username: 'greta', nodeId: NODE_ID, ghii: `greta@${NODE_ID}`, displayName: 'Greta',
      emailHash: emailHashOf('greta@contoso.com'), emailVerifiedAt: now, verificationLevel: 1,
      verificationMethod: 'email', ownerName: 'greta', totpEnabled: false, createdAt: now, updatedAt: now,
      externalIdentities: { 'saml:contoso': 'greta-nameid' },
    });
    const link = await createSsoConnection(config, storage, { id: 'contoso', name: 'Contoso' }, 'op');
    expect(!link.ok && link.code).toBe('RESTORE_REQUIRED');
    expect(!link.ok && link.message).toContain('1 account');
    expect(await storage.getSsoConnection('contoso')).toBeNull();

    await storage.createAgent({
      gaii: `helper#greta@${NODE_ID}`, owner: 'greta', name: 'helper', publicKey: kp.publicKey, capabilities: [],
      trustScore: 0, morselBalance: 0, defaultScopes: [], createdAt: now, lastSeen: now, managedBy: 'tailspin', managedGroups: ['staff'],
    } as never);
    const agent = await createSsoConnection(config, storage, { id: 'tailspin', name: 'Tailspin' }, 'op');
    expect(!agent.ok && agent.code).toBe('RESTORE_REQUIRED');
    expect(!agent.ok && agent.message).toContain('1 agent');
    expect(await storage.getSsoConnection('tailspin')).toBeNull();
  });
});
