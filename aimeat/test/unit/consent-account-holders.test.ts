/**
 * @file test/unit/consent-account-holders.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The identities an account's consents are filed under (services/consent/write.ts
 *   accountConsentHolders), on a real storage. A consent is filed under the identity that gave it:
 *   the person, an agent, a scoped personal access token (its own `apptester-…#owner@node` identity)
 *   or an ecosystem app (`eco:<app>#owner@node`). The person's consent list, the Data Wallet and the
 *   audit trail read every holder accountConsentHolders names, so a holder it leaves out is a grant
 *   the person cannot see on the page that answers who may read their data.
 *
 *   FAIL FIRST, 2026-12-13: the token's and the ecosystem app's sections were red before the account's
 *   tokens and ecosystem apps were holders (security review F-61ff514be6). The sections on the
 *   person's own consent, the agent's, another account's and the revoke were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/consent-account-holders.test.ts
 * @version-history
 *   2026-12-26 — Another person's revoke is answered as for a consent that does not exist (services/consent/known-to.ts).
 *   2026-12-13 — Initial (security review F-61ff514be6).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { accountConsentHolders, listAccountConsents, revokeConsent } from '../../src/services/consent/write.js';
import { consentAuditOf } from '../../src/services/consent/consent-read.js';

const NODE = 'holders-node';
const now = (): string => new Date().toISOString();
let s: Storage & { close(): void | Promise<void> };

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof s;
});
afterAll(async () => { await s.close(); });

interface Account { name: string; ghii: string; agent: string; pat: string; eco: string }

/** One account with an agent, a scoped access token and an ecosystem app. */
async function account(prefix: string): Promise<Account> {
  const name = `${prefix}${randomUUID().slice(0, 8)}`;
  const ghii = `${name}@${NODE}`;
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  const agent = `helper#${ghii}`;
  await s.createAgent({
    name: 'helper', owner: name, gaii: agent, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
    defaultScopes: ['consent:manage'], createdAt: at, lastSeen: at,
  } as never);
  const patId = randomUUID();
  const pat = `apptester-${patId.slice(0, 8)}#${ghii}`;
  await s.createPat({
    id: patId, tokenHash: randomUUID(), label: 'probe', owner: name, scopes: ['consent:manage', 'memory:write'],
    grantOwner: false, grantOperator: false, readOwnerData: false, gaii: pat,
    createdAt: at, expiresAt: null, lastUsedAt: null, revoked: false,
  });
  const eco = `eco:notes#${ghii}`;
  await s.createEcosystemApp({
    app: 'notes', owner: name, geai: eco, publicKey: 'pk', scopes: ['consent:manage'], status: 'active', morselBalance: 0,
    createdAt: at, updatedAt: at, lastSeen: at,
  } as never);
  return { name, ghii, agent, pat, eco };
}

/** A consent filed under `holder`, with its grant row in the trail, as grantConsent files them. */
async function consentOf(holder: string, pattern: string): Promise<string> {
  const id = randomUUID();
  await s.createConsent({
    id, ownerGaii: holder, dataPattern: `${pattern}.*`, recipient: 'reader@other-node', purpose: 'probe',
    scope: 'local', expires: null, status: 'active', grantedAt: now(), revokedAt: null,
  });
  await s.addConsentAuditEntry({
    id: randomUUID(), consentId: id, ownerGaii: holder, accessorGaii: 'reader@other-node',
    memoryKey: `${pattern}.*`, action: 'grant', timestamp: now(), allowed: true,
  });
  return id;
}

const deps = (): { storage: Storage; config: AimeatConfig } => ({ storage: s, config: { nodeId: NODE } as AimeatConfig });

describe('the consents an account holds, whichever of its identities gave them', () => {
  let alice!: Account, bob!: Account;
  const ids: Record<string, string> = {};
  beforeAll(async () => {
    alice = await account('alice');
    bob = await account('bob');
    ids.own = await consentOf(alice.ghii, 'own');
    ids.agent = await consentOf(alice.agent, 'agentnotes');
    ids.pat = await consentOf(alice.pat, 'patnotes');
    ids.eco = await consentOf(alice.eco, 'econotes');
    ids.bobPat = await consentOf(bob.pat, 'bobnotes');
  });

  it('a consent given by a scoped access token is in the account\'s list and its trail', async () => {
    const holders = await accountConsentHolders(s, alice.ghii);
    expect(holders).toContain(alice.pat);
    expect((await listAccountConsents(s, alice.ghii)).map(c => c.id)).toContain(ids.pat);
    expect((await consentAuditOf(s, holders, { days: 1 })).map(e => e.consentId)).toContain(ids.pat);
  });

  it('a consent given by an ecosystem app is in the account\'s list and its trail', async () => {
    const holders = await accountConsentHolders(s, alice.ghii);
    expect(holders).toContain(alice.eco);
    expect((await listAccountConsents(s, alice.ghii)).map(c => c.id)).toContain(ids.eco);
    expect((await consentAuditOf(s, holders, { days: 1 })).map(e => e.consentId)).toContain(ids.eco);
  });

  it('USE KEPT: the person\'s own consent and the agent\'s are listed, the person\'s own first', async () => {
    const holders = await accountConsentHolders(s, alice.ghii);
    expect(holders[0]).toBe(alice.ghii);
    expect(holders).toContain(alice.agent);
    const listed = (await listAccountConsents(s, alice.ghii)).map(c => c.id);
    expect(listed).toContain(ids.own);
    expect(listed).toContain(ids.agent);
    expect(listed[0]).toBe(ids.own);
  });

  it('FAILURE: another account\'s token consent is not in the list, and an agent\'s holders are itself only', async () => {
    const listed = (await listAccountConsents(s, alice.ghii)).map(c => c.id);
    expect(listed).not.toContain(ids.bobPat);
    expect(await accountConsentHolders(s, alice.agent)).toEqual([alice.agent]);
    expect(await accountConsentHolders(s, alice.pat)).toEqual([alice.pat]);
  });

  it('the person in person revokes the token\'s consent; another person is refused', async () => {
    const refused = await revokeConsent(deps(), { ownerGaii: bob.ghii, scopes: [], roles: ['owner'] }, ids.pat);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe('NOT_FOUND');
    const done = await revokeConsent(deps(), { ownerGaii: alice.ghii, scopes: [], roles: ['owner'] }, ids.pat);
    expect(done.ok).toBe(true);
    expect((await s.getConsent(ids.pat))?.status).toBe('revoked');
  });
});
