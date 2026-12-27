/**
 * @file test/unit/erasure-name-release.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the next holder of an erased account's name can inherit (services/owner/erasure.ts),
 *   on each provider:
 *   - a memory write of the account's own live credentials that commits during the erasure is gone
 *     after it (F-1d2631d8c2); the next holder's own records, written after the erasure, stay;
 *   - the sole owner's organism goes to the first admin or member with an active account here, never to
 *     a name the lists kept after its account went, nor to a deactivated account (open item
 *     erasure.ts:328);
 *   - F-2eeac82ed3, the developer's decision of 2026-12-15: a name-bound clean-up step that fails does not
 *     stop the erasure (the designed use, kept), and the name stays reserved until the step runs again
 *     and succeeds; the operator sees an incident on the Security page whose "retry" runs it again. An
 *     erasure with every step done releases the name at once;
 *   - the draft of an app that was never published is gone, and another person's draft of the same file
 *     name stays (security review portion 60).
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-name-release.test.ts
 * @version-history
 *   2026-12-25 — The draft of an app that was never published (security review portion 60).
 *   2026-12-15 — F-2eeac82ed3 decided: the `fails` mark is off, one assertion of the designed-use test
 *     changed (marked in place), and the release, the incident, the retry and its refusal are tested.
 *   2026-12-15 — Initial (F-1d2631d8c2, F-2eeac82ed3, the successor open item).
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { readPendingErasure, ERASURE_NAME_INCIDENT_TYPE } from '../../src/services/owner/erasure-pending.js';
import { isErasureReservation } from '../../src/services/account/erasure-reservation.js';
import { retryReservedName } from '../../src/services/owner/erasure-retry.js';
import { securityIncidentsOfType, type SecurityIncidentValue } from '../../src/services/security-incident.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';

requirePostgresWhenAsked('erasure-name-release');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;

const put = (s: Storage, ownerGaii: string, key: string, value: unknown) => s.setMemory({
  key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
} as never);

/** The storage with one call replaced for the length of `run`. */
async function withCall<T>(s: Storage, method: keyof Storage & string, impl: (real: (...a: unknown[]) => Promise<unknown>, ...a: unknown[]) => Promise<unknown>, run: () => Promise<T>): Promise<T> {
  const real = (s[method] as unknown as (...a: unknown[]) => Promise<unknown>).bind(s);
  (s as unknown as Record<string, unknown>)[method] = (...a: unknown[]) => impl(real, ...a);
  try { return await run(); } finally { delete (s as unknown as Record<string, unknown>)[method]; }
}

async function account(s: Storage, name: string, disabled = false): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
  if (disabled) await s.updateOwner(name, { disabledAt: now(), disabledBy: 'operator-x' });
}

describe.each(names)('%s', (backend) => {
  it('a memory write that commits during the erasure does not stay under the released name (F-1d2631d8c2)', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await put(s, p.aliceGhii, 'notes.before', { text: 'erased with the account' });
    // The write lands after the cascade deleted the account's memory and before the commit, as a
    // request of the account's own session on another PostgreSQL connection can.
    await withCall(s, 'deleteOwner', async (real, ...a) => {
      const out = await real(...a);
      await put(s, p.aliceGhii, 'notes.late', { text: 'written during the erasure' });
      await put(s, p.star, 'notes.late', { text: 'an agent wrote during the erasure' });
      return out;
    }, () => eraseOwner(s, NODE, p.alice, config));
    expect(await s.getMemory(p.aliceGhii, 'notes.late')).toBeNull();
    expect(await s.getMemory(p.star, 'notes.late')).toBeNull();
    expect(await s.getMemory(p.aliceGhii, 'notes.before')).toBeNull();
  });

  it('ATTACK: the next holder of the name does not get a draft that was never published', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const draft = (name: string, filename: string) => s.saveAppDraft({
      ownerGaii: `${name}@${NODE}`, ownerName: name, filename, manifest: { name: filename, tags: [] }, mimeType: 'text/html', size: 4, data: Buffer.from('<p/>'), updatedAt: now(),
    } as never);
    for (const [name, filename] of [[p.alice, 'one.html'], [p.alice, 'two.html'], [p.bob, 'one.html']]) await draft(name, filename);
    const { deletionLog } = await eraseOwner(s, NODE, p.alice, config);
    expect(await s.listAppDraftFilenames(p.aliceGhii)).toEqual([]);
    expect(await s.getAppDraft(p.aliceGhii, 'one.html')).toBeNull();
    expect(await s.getAppIdentityByApp(p.aliceGhii, 'one.html')).toBeNull();
    expect(deletionLog.some(l => l.startsWith('app_drafts:2'))).toBe(true);
    // USE KEPT: somebody else's draft of the same file name.
    expect((await s.getAppDraft(p.bobGhii, 'one.html'))?.ownerName).toBe(p.bob);
  });

  it('the next holder of the name keeps what they write after the erasure', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await eraseOwner(s, NODE, p.alice, config);
    await account(s, p.alice);
    await put(s, p.aliceGhii, 'notes.mine', { text: 'the new holder' });
    // Bob's records are untouched by alice's erasure.
    await put(s, p.bobGhii, 'notes.bob', { text: 'bob' });
    expect((await s.getMemory(p.aliceGhii, 'notes.mine'))?.value).toEqual({ text: 'the new holder' });
    expect((await s.getMemory(p.bobGhii, 'notes.bob'))?.value).toEqual({ text: 'bob' });
  });

  it('the sole owner\'s organism goes to the first admin or member with an active account here', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const tag = p.alice.slice(5);
    const ghost = `ghost${tag}`, left = `left${tag}`;
    await account(s, left, true);
    const id = `org-${tag}`;
    await s.createOrganism({
      id, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice],
      // `ghost` has no account (an older erasure left the name), `left` is deactivated, an agent and
      // another node's identity are no accounts here: bob is the first person who can hold it.
      admins: [p.alice, ghost, left, `star#${p.aliceGhii}`, `${p.bob}@other-node`], members: [p.alice, ghost, left, p.bob],
      agentGaiis: [], boardId: `b-${tag}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'member']] as const) {
      await s.createMembership({ id: `m-${name}`, organismId: id, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
    }
    await eraseOwner(s, NODE, p.alice, config);
    const org = await s.getOrganism(id);
    expect(org?.owners).toEqual([p.bob]);
    expect((await s.getMembership(id, p.bob))?.role).toBe('creator');
  });

  it('an organism whose other names are no active account here is held by nobody', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const tag = p.alice.slice(5);
    const id = `org2-${tag}`;
    await s.createOrganism({
      id, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice],
      admins: [p.alice, `ghost${tag}`], members: [p.alice, `ghost${tag}`],
      agentGaiis: [], boardId: `b2-${tag}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    await eraseOwner(s, NODE, p.alice, config);
    const owners = (await s.getOrganism(id))?.owners ?? [];
    expect(owners).toHaveLength(1);
    expect(owners[0]).not.toBe(`ghost${tag}`);
  });

  it('a failing name-bound step does not stop the erasure (the designed use)', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const out = await withCall(s, 'deletePasskeysByOwner', async () => { throw new Error('passkey store down'); },
      () => eraseOwner(s, NODE, p.alice, config));
    expect(out.deletionLog.some(l => l.startsWith('passkeys'))).toBe(false);
    // Assertion changed on the developer's decision of 2026-12-15 (F-2eeac82ed3): the owner record stays
    // as the name's reservation, with no roles and no key, while the person's account and agents are gone.
    expect(isErasureReservation(await s.getOwner(p.alice))).toBe(true);
    expect(await s.getGHII(p.aliceGhii)).toBeNull();
    expect(await s.getAgentsByOwner(p.alice)).toHaveLength(0);
  });

  // Was `fails` until the developer's decision of 2026-12-15 (F-2eeac82ed3): the name stays reserved
  // until the failed step runs again and succeeds.
  it('a failing name-bound step keeps the name from being registered again', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await withCall(s, 'deletePasskeysByOwner', async () => { throw new Error('passkey store down'); },
      () => eraseOwner(s, NODE, p.alice, config));
    expect(await s.getOwner(p.alice)).not.toBeNull();
  });

  it('an erasure with every step done releases the name at once (the designed use)', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor).toBeUndefined();
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await readPendingErasure(s, NODE, p.alice)).toBeNull();
  });

  it('the operator sees the reserved name on the Security page, and "retry" frees it once the step succeeds', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const out = await withCall(s, 'deletePasskeysByOwner', async () => { throw new Error('passkey store down'); },
      () => eraseOwner(s, NODE, p.alice, config));
    expect(out.nameReservedFor).toEqual(['passkeys']);
    expect(await readPendingErasure(s, NODE, p.alice)).toMatchObject({ steps: ['passkeys'], agents: expect.arrayContaining([p.star, p.scout]) });
    const incident = (await securityIncidentsOfType(s, config, ERASURE_NAME_INCIDENT_TYPE))
      .map(r => r.value as SecurityIncidentValue).find(v => v.entries?.[0]?.id === p.alice);
    expect(incident?.entries?.[0]).toMatchObject({ action: 'retry', status: 'open', params: { name: p.alice, steps: 'passkeys' } });
    const r = await decideIncidentCase(config, s, { incidentId: incident!.id, name: p.alice, resolution: 'retry', by: { principal: `op@${NODE}`, kind: 'human' } });
    expect(r.ok).toBe(true);
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await readPendingErasure(s, NODE, p.alice)).toBeNull();
    // The name is free again: the next person registers it.
    await account(s, p.alice);
    expect((await s.getOwner(p.alice))?.roles).toEqual(['owner']);
  });

  it('a retry whose step fails again keeps the name reserved, and the retry never erases an account', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const fail = async () => { throw new Error('passkey store down'); };
    await withCall(s, 'deletePasskeysByOwner', fail, () => eraseOwner(s, NODE, p.alice, config));
    const entry = { id: p.alice, kind: 'erasure_reserved_name', where: '', what: '', action: 'retry' as const, status: 'open' as const };
    const again = await withCall(s, 'deletePasskeysByOwner', fail, () => retryReservedName(s, config, entry));
    expect(again).toContain('failed again');
    expect(isErasureReservation(await s.getOwner(p.alice))).toBe(true);
    // Bob is an account, not a reservation: the retry runs nothing.
    expect(await retryReservedName(s, config, { ...entry, id: p.bob })).toContain('nothing was run');
    expect((await s.getOwner(p.bob))?.roles).toEqual(['owner']);
  });
});
