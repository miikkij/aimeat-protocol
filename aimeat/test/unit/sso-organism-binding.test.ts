/**
 * @file test/unit/sso-organism-binding.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description F-dd4309bf83, the developer's decision of 2026-12-15, against real in-memory SQLite
 *   storage. An operator (or the operator's agent) binds an SSO connection to any organism at once,
 *   as before. When the binder neither owns nor administers the organism, the organism's owners get a
 *   notification naming the connection and who bound it, and an owner removes the binding with
 *   detach_connection (services/organism-groups/groups.ts setGroupsDirectorySettings). Use kept: binding the
 *   binder's own organism tells nobody; an admin who is not an owner and a plain member cannot detach.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sso-organism-binding.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (F-dd4309bf83).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createSsoConnection, updateSsoConnectionAdmin } from '../../src/services/sso/connections.js';
import { setGroupsDirectorySettings } from '../../src/services/organism-groups/groups.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';

const NODE = 'aimeat-local-001-dev';
const TYPE = 'sso_connection_bound_organism';

describe('binding an SSO connection to an organism (F-dd4309bf83)', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;

  async function organism(id: string, owner: string, admins: string[] = [], members: string[] = []): Promise<void> {
    const stamp = new Date().toISOString();
    await storage.createOrganism({
      id, name: `Org ${id}`, description: 'x', type: 'team', interests: [], creatorGhii: owner, createdBy: owner, owners: [owner],
      admins: [owner, ...admins], members: [owner, ...admins, ...members], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only',
      maxMembers: 50, visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: stamp, updatedAt: stamp,
    } as OrganismRecord);
    const rows: Array<[string, string]> = [[owner, 'creator'], ...admins.map((a): [string, string] => [a, 'admin']), ...members.map((m): [string, string] => [m, 'member'])];
    for (const [name, role] of rows) {
      await storage.createMembership({ id: `m-${id}-${name}`, organismId: id, ghii: name, role, status: 'active', joinedAt: stamp } as OrganismMembershipRecord);
    }
  }

  const notices = async (name: string) => (await storage.listMemory(`${name}@${NODE}`, { prefix: NOTIF_PREFIX }))
    .map(r => r.value as { type?: string; title?: string; body?: string; link?: string; i18n?: { key?: string; vars?: Record<string, string> } })
    .filter(v => v.type === TYPE);
  const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
  const agentOf = (name: string) => callerFromAuth({ sub: `claude#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['organism:write'] }, NODE, storage);

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: NODE, ssoConnectionsLocked: false, baseUrl: 'http://127.0.0.1:1' } as AimeatConfig;
    await organism('alices', 'alice', ['dave'], ['bob']);
    await organism('ops', 'op');
  });
  afterEach(() => storage.close());

  it('an operator binds another account\'s organism at once, and its owner is told who bound which connection', async () => {
    const made = await createSsoConnection(config, storage, { id: 'contoso', name: 'Contoso Oy', organism_id: 'alices' }, 'op',
      { owner: 'op', principal: `claude#op@${NODE}` });
    expect(made.ok).toBe(true);
    expect((await storage.getSsoConnection('contoso'))?.organismId).toBe('alices');      // live, nothing waits
    const told = await notices('alice');
    expect(told).toHaveLength(1);
    expect(told[0]!.i18n?.key).toBe(TYPE);
    expect(told[0]!.i18n?.vars).toMatchObject({ connection: 'Contoso Oy', by: `claude#op@${NODE}` });
    expect(told[0]!.link).toContain('org=alices');
    expect(await notices('dave')).toHaveLength(0);                                      // an admin is not an owner
    expect(await notices('op')).toHaveLength(0);
  });

  it('a binding changed on an existing connection tells the new organism\'s owner', async () => {
    expect((await createSsoConnection(config, storage, { id: 'fabrikam', name: 'Fabrikam' }, 'op')).ok).toBe(true);
    expect(await notices('alice')).toHaveLength(0);
    const r = await updateSsoConnectionAdmin(config, storage, 'fabrikam', { organism_id: 'alices' }, { owner: 'op', principal: 'op' });
    expect(r.ok).toBe(true);
    expect((await storage.getSsoConnection('fabrikam'))?.organismId).toBe('alices');
    expect(await notices('alice')).toHaveLength(1);
    // The same binding again is no new binding.
    await updateSsoConnectionAdmin(config, storage, 'fabrikam', { organism_id: 'alices', name: 'Fabrikam Oy' }, { owner: 'op', principal: 'op' });
    expect(await notices('alice')).toHaveLength(1);
  });

  it('use kept: binding the binder\'s own organism, or one the binder administers, tells nobody', async () => {
    expect((await createSsoConnection(config, storage, { id: 'litware', name: 'Litware', organism_id: 'ops' }, 'op')).ok).toBe(true);
    expect(await notices('op')).toHaveLength(0);
    expect((await createSsoConnection(config, storage, { id: 'tailspin', name: 'Tailspin', organism_id: 'alices' }, 'dave')).ok).toBe(true);
    expect(await notices('alice')).toHaveLength(0);
    expect((await storage.getSsoConnection('tailspin'))?.organismId).toBe('alices');
  });

  it('the organism\'s owner, or the owner\'s agent, removes the binding; an admin and a plain member cannot', async () => {
    await createSsoConnection(config, storage, { id: 'contoso', name: 'Contoso Oy', organism_id: 'alices' }, 'op');
    await createSsoConnection(config, storage, { id: 'northwind', name: 'Northwind', organism_id: 'alices' }, 'op');
    const deps = { storage, config };

    const admin = await setGroupsDirectorySettings(deps, person('dave'), 'alices', { detach_connection: 'contoso' });
    expect(!admin.ok && admin.code).toBe('ACCESS_DENIED');
    const member = await setGroupsDirectorySettings(deps, person('bob'), 'alices', { detach_connection: 'contoso' });
    expect(!member.ok && member.code).toBe('ACCESS_DENIED');
    const mixed = await setGroupsDirectorySettings(deps, person('alice'), 'alices', { detach_connection: 'contoso', directory_mode: 'auto' });
    expect(!mixed.ok && mixed.code).toBe('INVALID_INPUT');
    expect((await storage.getSsoConnection('contoso'))?.organismId).toBe('alices');    // nothing changed

    const byOwner = await setGroupsDirectorySettings(deps, person('alice'), 'alices', { detach_connection: 'contoso' });
    expect(byOwner.ok).toBe(true);
    expect(byOwner.ok && byOwner.data.detached).toEqual({ id: 'contoso', name: 'Contoso Oy' });
    expect((await storage.getSsoConnection('contoso'))?.organismId ?? null).toBeNull();
    expect(byOwner.ok && byOwner.data.directory.connections).toEqual([{ id: 'northwind', name: 'Northwind' }]);

    const byAgent = await setGroupsDirectorySettings(deps, agentOf('alice'), 'alices', { detach_connection: 'northwind' });
    expect(byAgent.ok).toBe(true);
    expect((await storage.getSsoConnection('northwind'))?.organismId ?? null).toBeNull();

    const again = await setGroupsDirectorySettings(deps, person('alice'), 'alices', { detach_connection: 'northwind' });
    expect(!again.ok && again.code).toBe('NOT_FOUND');
  });

  it('a connection bound to another organism is not removed through this one', async () => {
    await createSsoConnection(config, storage, { id: 'litware', name: 'Litware', organism_id: 'ops' }, 'op');
    const r = await setGroupsDirectorySettings({ storage, config }, person('alice'), 'alices', { detach_connection: 'litware' });
    expect(!r.ok && r.code).toBe('NOT_FOUND');
    expect((await storage.getSsoConnection('litware'))?.organismId).toBe('ops');
  });
});
