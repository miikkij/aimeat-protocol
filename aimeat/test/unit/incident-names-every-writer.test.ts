/**
 * @file test/unit/incident-names-every-writer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bare name of an erased account in the incidents the node's own writers record, one test
 *   per writer, and a held name decided a second time after its account was erased.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-every-writer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 2).
 */
import { describe, it, expect } from 'vitest';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig } from '../../src/config.js';
import {
  recordSecurityIncident, securityIncidentsOfType, findSecurityIncident, type SecurityIncidentValue,
} from '../../src/services/security-incident.js';
import { OFFERING_SOURCE_INCIDENT_TYPE, reportForgedOfferingsAtStart } from '../../src/services/exchange/offering-source-check.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { seedBuiltinExtensions } from '../../src/services/extension/builtin-extension-seeder.js';
import { BUILTIN_EXTENSIONS } from '../../src/data/builtin-extensions/index.js';
import { seedBundledCortexes } from '../../src/services/cortex/seeder.js';
import { bundledCortexNames } from '../../src/services/component-address/bundled-cortex-names.js';
import { HELD_NAMES_INCIDENT_CODE, HELD_NAMES_INCIDENT_TYPE, openHeldNamesIncident } from '../../src/services/account-name/held-account-names.js';
import { HELD_NAMES_RECORD_KEY } from '../../src/storage/repositories/held-names.repository.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { ERASED_LOCK_HOLDERS_KEY, ERASED_LOCK_INCIDENT_TYPE, moveErasedLockHoldersOnce } from '../../src/services/csm/erased-lock-holders.js';
import { APP_ID_MIGRATION_KEY, assignAppIdsOnce, EMPTY_APP_GRANTS_INCIDENT_TYPE } from '../../src/services/app-space/id-migration.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('incident-names-every-writer');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE };
const by = { principal: `carol@${NODE}`, kind: 'human' as const };

/** The incidents of `type` that hold `name` in any text, as stored. */
const naming = async (s: Storage, type: string, name: string): Promise<string[]> =>
  (await securityIncidentsOfType(s, config, type)).map(r => JSON.stringify(r.value)).filter(v => v.includes(name));
/** What stands around the name in the texts left. */
const around = (texts: string[], name: string): string[] => texts.flatMap(t => [...t.matchAll(new RegExp(`.{0,40}${name}.{0,20}`, 'g'))].map(m => m[0]));

async function erased(s: Storage, name: string): Promise<void> {
  const r = await eraseOwner(s, NODE, name, config);
  expect(r.nameReservedFor).toBeUndefined();
}

describe.each(names)('%s: the erased person\'s bare name', (backend) => {
  it('exchange/offering-source-check.ts: the provider of a listing', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = `off-${p.alice.slice(5)}`;
    await s.setMemory({
      key: `exchange.offering.${id}`, ownerGaii: p.aliceGhii, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
      value: {
        offeringId: id, providerGhii: p.aliceGhii, providerOwner: p.alice, kind: 'app-tool', ext: `apptool:${p.bob}/shop.html`, action: 'search',
        surface: { kind: 'app-tool', ownerName: p.bob, appId: 'shop.html', tool: 'search', ifaceVersion: 1 },
        title: 'Weather', description: 'x', unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null, usageTerms: null, tags: [], state: 'listed', createdAt: now(), updatedAt: now(),
      },
    });
    await reportForgedOfferingsAtStart(s, config);
    expect(await naming(s, OFFERING_SOURCE_INCIDENT_TYPE, p.alice)).toHaveLength(1);
    await erased(s, p.alice);
    expect(around(await naming(s, OFFERING_SOURCE_INCIDENT_TYPE, p.alice), p.alice)).toEqual([]);
  });

  it('builtin-extension-seeder.ts: the installer of an extension under a shipped name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const name = BUILTIN_EXTENSIONS[0]!.name;
    await s.deleteExtension(name);
    await s.createExtension({
      name, version: '0.0.1', description: 'claimed early', author: p.alice, status: 'active', requiredApis: [],
      actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async()=>1' }],
      config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] }, installedBy: p.alice, installedAt: now(),
    } as never);
    await seedBuiltinExtensions(s, config);
    expect(await naming(s, 'extension_name', p.alice)).toHaveLength(1);
    await erased(s, p.alice);
    expect(around(await naming(s, 'extension_name', p.alice), p.alice)).toEqual([]);
  });

  it('cortex/seeder.ts: the installer of a cortex under a shipped name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const name = [...bundledCortexNames()][0]!;
    await s.deleteCortexExtension(name);
    await s.createCortexExtension({
      name, namespace: p.alice, shortName: name, apiVersion: 'v1', version: '0.0.1', description: 'x', author: p.alice, tags: [], labels: {}, status: 'active', visibility: 'private',
      activatedAt: now(), installedAt: now(), installedBy: p.alice, manifest: '', components: [], activationArtifacts: { schemaKeys: [], promptKeys: [], actionIds: [], boardIds: [], seedDataKeys: [], ontologyKeys: [], libFiles: [] },
    } as never);
    await seedBundledCortexes(s, `system@${NODE}`, { nodeId: NODE });
    expect(await naming(s, 'cortex_name', p.alice)).toHaveLength(1);
    await erased(s, p.alice);
    expect(around(await naming(s, 'cortex_name', p.alice), p.alice)).toEqual([]);
  }, 60_000);

  it('csm/erased-lock-holders.ts: a lock stored under the bare name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const setAt = '2026-02-01T00:00:00.000Z';
    await s.setSchema({ keyPattern: `lock.${p.alice.slice(5)}.`, applyTo: 'prefix', schemaJson: { type: 'object' }, schemaMode: 'open', lockedBy: p.alice, setAt, updatedAt: setAt } as never);
    await s.deleteMemory(`system@${NODE}`, ERASED_LOCK_HOLDERS_KEY);
    await moveErasedLockHoldersOnce(s, config);
    expect(await naming(s, ERASED_LOCK_INCIDENT_TYPE, p.alice)).toHaveLength(1);
    await erased(s, p.alice);
    expect(around(await naming(s, ERASED_LOCK_INCIDENT_TYPE, p.alice), p.alice)).toEqual([]);
  });

  it('app-space/id-migration.ts: a grant whose target names an account and no file', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await s.createAppGrant({ grantId: `appgrant-${p.alice.slice(5)}`, app: `${p.alice}/`, appName: 'x', appOrigin: 'https://x.example', owner: p.bob, gaii: p.bobGhii, scopes: ['memory:read'], createdAt: now(), revoked: false } as never);
    await s.deleteMemory(`system@${NODE}`, APP_ID_MIGRATION_KEY);
    await assignAppIdsOnce(s, config);
    expect(await naming(s, EMPTY_APP_GRANTS_INCIDENT_TYPE, p.alice)).toHaveLength(1);
    await erased(s, p.alice);
    expect(around(await naming(s, EMPTY_APP_GRANTS_INCIDENT_TYPE, p.alice), p.alice)).toEqual([]);
  });

  it('held-account-names.ts: the hook bindings that name an action by the bare name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const held = { name: p.alice, holder_since: now(), actions: 1, work: 0, own_lines: 0, naming_lines: 0 };
    await s.saveHeldNamesRecord({ at: now(), held: [held], untied: [] } as never, HELD_NAMES_RECORD_KEY);
    const hooks = { ...config.extensionHooks, pre_owner_registration: [`check#${p.alice}`], post_owner_registration: [`tell#${p.bob}`] };
    const { id } = await openHeldNamesIncident({ ...config, extensionHooks: hooks }, s);
    const read = async () => (await findSecurityIncident(s, config, id!))!.value as SecurityIncidentValue;
    expect((await read()).names![0]!.bindings.concat((await read()).bindings_left ?? []).map(b => b.ref).sort()).toEqual([`check#${p.alice}`, `tell#${p.bob}`]);
    await erased(s, p.alice);
    await erased(s, p.bob);
    const r = await decideIncidentCase(config, s, { incidentId: id!, name: p.alice, resolution: 'previous', by });
    expect(r).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    const text = JSON.stringify(await read());
    expect([...around([text], p.alice), ...around([text], p.bob)]).toEqual([]);
  });
});

describe.each(names)('%s: a held name decided again', (backend) => {
  it('the same way answers what that decision did, also when its account is erased', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const held = { name: p.alice, holder_since: now(), actions: 0, work: 0, own_lines: 0, naming_lines: 0, bindings: [], status: 'open' } as never;
    const { id } = await recordSecurityIncident(s, config, { type: HELD_NAMES_INCIDENT_TYPE, code: HELD_NAMES_INCIDENT_CODE, actorGhii: `system@${NODE}`, detail: 'held', names: [held] });
    await erased(s, p.alice);
    const decide = () => decideIncidentCase(config, s, { incidentId: id, name: p.alice, resolution: 'previous', by });
    const first = await decide();
    expect(first).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    expect(await decide()).toEqual(first);
  });
});

describe.each(names)('%s: an account named like an ordinary word', (backend) => {
  it('usage: its erasure does not change another account\'s product in a sentence', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const word = `weather${p.alice.slice(5)}`;
    await s.createOwner({ name: word, displayName: word, publicKey: 'pk', roles: ['owner'], createdAt: now() });
    await s.createGHII({ ghii: `${word}@${NODE}`, username: word, nodeId: NODE, ownerName: word, displayName: word, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
    await s.createExtension({
      name: word, version: '1.0.0', description: 'Weather', author: p.bob, requiredApis: [], config: {}, limits: {}, federation: {}, installedBy: p.bob, installedAt: '2026-11-01T00:00:00.000Z',
      status: 'active', visibility: 'public', actions: [{ id: 'forecast', description: 'f', script: 'return {}' }],
    } as never);
    await createEntitlement(s, {
      consumerGaii: `carol@${NODE}`, providerGhii: p.aliceGhii, ext: word, action: 'forecast', unit: 'morsels', pricePerCall: 1, contractRef: 'offering:off-1', surface: null, createdBy: 'carol',
    } as never);
    await reportForgedOfferingsAtStart(s, config);
    const rec = (await securityIncidentsOfType(s, config, OFFERING_SOURCE_INCIDENT_TYPE)).find(r => JSON.stringify(r.value).includes(`${word}/forecast`))!;
    const { id, detail } = rec.value as SecurityIncidentValue;
    await erased(s, word);
    expect(((await findSecurityIncident(s, config, id))!.value as SecurityIncidentValue).detail).toBe(detail);
  });
});
