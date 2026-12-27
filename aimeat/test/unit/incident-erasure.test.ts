/**
 * @file test/unit/incident-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account takes the person out of the Security page's incidents, their
 *   kept upload and the record of the operator's notices (security review portion 45, F-d3eeebaa40,
 *   F-e1226b940b; services/incident/erasure.ts, services/operator/notify-owner.ts), on each provider:
 *   the incident, its decision and the notice's code stay, under one pseudonym. The usage cases:
 *   another person's incident, file and open case stay as they were, the next holder of the name is not
 *   touched, and the operator can still free a name an erasure keeps reserved.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { readPendingErasure, ERASURE_NAME_INCIDENT_TYPE } from '../../src/services/owner/erasure-pending.js';
import {
  recordSecurityIncident, findSecurityIncident, deleteSecurityIncident, securityIncidentsOfType, securityOwner, type SecurityIncidentValue,
} from '../../src/services/security-incident.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { decideIncidentEntry } from '../../src/services/incident/incident-entries.js';
import * as notices from '../../src/services/operator/notify-owner.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('incident-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;
const OWNER = securityOwner(NODE);
const archive = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(100)]);
const valueOf = async (s: Storage, id: string) => (await findSecurityIncident(s, config, id))?.value as SecurityIncidentValue;
/** Everything the node keeps in its incidents, the bin included. */
const everything = async (s: Storage) => JSON.stringify([
  (await s.listAllMemory({ prefix: 'security.incident.', limit: 1000 })).items.map(r => r.value),
  (await s.listAllDeletedMemory({ prefix: 'security.incident.', limit: 1000 })).items.map(r => r.value),
]);

describe.each(names)('%s', (backend) => {
  it('the incident and the decision stay, the person and their upload do not', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const upload = await recordSecurityIncident(s, config, {
      type: 'zip_import', code: 'ZIP_SLIP', actorGhii: p.star, actorName: p.alice, detail: `an entry of "${p.alice}" was refused`, source: 'organism_import', blob: archive(),
    });
    const listed = await recordSecurityIncident(s, config, {
      type: 'schedules_left', code: 'LEFT', actorGhii: `system@${NODE}`, detail: `kept for ${p.aliceGhii} and ${p.bobGhii}`,
      params: { owner: p.aliceGhii },
      entries: [
        { id: 'job-1', kind: 'schedule', where: `${p.aliceGhii}/job-1`, what: `made by ${p.star}`, params: { owner: p.alice, maker: p.star }, action: 'delete', status: 'open' },
        { id: 'job-2', kind: 'schedule', where: `${p.bobGhii}/job-2`, what: `made by ${p.bobGhii}`, params: { owner: p.bob }, action: 'delete', status: 'open' },
      ],
    });
    await decideIncidentEntry(config, s, { incidentId: listed.id, name: 'job-1', resolution: 'keep', by: { principal: p.scout } }, async () => '');
    const binned = await recordSecurityIncident(s, config, { type: 'federation', code: 'PEER_KEY', actorGhii: p.aliceGhii, detail: 'one' });
    await deleteSecurityIncident(s, config, binned.id);
    const bobs = await recordSecurityIncident(s, config, { type: 'zip_import', code: 'ZIP_SLIP', actorGhii: p.bobGhii, actorName: p.bob, detail: 'refused', blob: archive() });
    const before = await valueOf(s, bobs.id);
    // An account whose name ends the same way is somebody else.
    const longer = `x-${p.aliceGhii}`;
    const other = await recordSecurityIncident(s, config, { type: 'federation', code: 'PEER_KEY', actorGhii: longer, actorName: `x-${p.alice}`, detail: 'two' });

    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor).toBeUndefined();

    const kept = await valueOf(s, upload.id);
    expect(kept).toMatchObject({ type: 'zip_import', code: 'ZIP_SLIP', quarantine_key: null, file_not_kept: 'erased' });
    expect(kept.actor).toMatch(/^erased:/);
    expect(kept.actor_name).toBe(kept.actor);
    expect(await s.getStorageFile(OWNER, `security.quarantine.${upload.id}`)).toBeNull();
    const list = await valueOf(s, listed.id);
    expect(list.entries![0]).toMatchObject({ id: 'job-1', status: 'kept', decidedBy: kept.actor, params: { owner: kept.actor, maker: kept.actor } });
    expect(list.entries![1]).toMatchObject({ id: 'job-2', status: 'open', where: `${p.bobGhii}/job-2`, params: { owner: p.bob } });
    expect(list.status).toBe('open');

    expect(await valueOf(s, bobs.id)).toEqual(before);
    expect(await s.getStorageFile(OWNER, before.quarantine_key!)).not.toBeNull();
    expect((await valueOf(s, other.id)).actor).toBe(longer);
    expect((await everything(s)).replaceAll(`x-${p.alice}`, '')).not.toContain(p.alice);
  });

  it('usage: the next holder of the name keeps their own incidents', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await eraseOwner(s, NODE, p.alice, config);
    const next = await recordSecurityIncident(s, config, { type: 'federation', code: 'PEER_KEY', actorGhii: p.aliceGhii, detail: 'the new holder' });
    await eraseOwner(s, NODE, p.bob, config);
    expect((await valueOf(s, next.id)).actor).toBe(p.aliceGhii);
  });

  it('an incident recorded while the erasure runs loses the person after the commit', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const real = s.deleteOwner.bind(s);
    let id = '';
    (s as unknown as Record<string, unknown>).deleteOwner = async (name: string) => {
      await real(name);
      id = (await recordSecurityIncident(s, config, { type: 'federation', code: 'PEER_KEY', actorGhii: p.star, detail: `from ${p.star}` })).id;
    };
    try { await eraseOwner(s, NODE, p.alice, config); } finally { delete (s as unknown as Record<string, unknown>).deleteOwner; }
    expect(JSON.stringify(await valueOf(s, id))).not.toContain(p.alice);
  });

  it('the incident of a reserved name keeps it until the retry frees the name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    (s as unknown as Record<string, unknown>).deletePasskeysByOwner = async () => { throw new Error('passkey store down'); };
    try { await eraseOwner(s, NODE, p.alice, config); } finally { delete (s as unknown as Record<string, unknown>).deletePasskeysByOwner; }
    const waiting = (await securityIncidentsOfType(s, config, ERASURE_NAME_INCIDENT_TYPE)).map(r => r.value as SecurityIncidentValue)
      .find(v => v.entries?.[0]?.id === p.alice)!;
    expect(waiting.entries![0]).toMatchObject({ status: 'open', params: { name: p.alice } });
    const r = await decideIncidentCase(config, s, { incidentId: waiting.id, name: p.alice, resolution: 'retry', by: { principal: `carol@${NODE}`, kind: 'human' } });
    expect(r).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await readPendingErasure(s, NODE, p.alice)).toBeNull();
    expect(await valueOf(s, waiting.id)).toMatchObject({ status: 'resolved', entries: [{ status: 'done', decidedBy: `carol@${NODE}` }] });
    expect(await everything(s)).not.toContain(p.alice);
  });

  it('the record of sent notices keeps the code and not the person', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const deps = { storage: s, config: { ...config, accountEventWindow: 100 } as unknown as AimeatConfig };
    const sender = { operatorGhii: `carol@${NODE}`, principal: `helper#carol@${NODE}` };
    const code = `gift.${p.alice.slice(5)}`;
    await notices.notifyOwnerOnce(deps, { code, title: 'Hello', owner: p.alice }, sender);
    await notices.notifyOwnerOnce(deps, { code: `${code}.bob`, title: 'Hello', owner: p.bob }, sender);
    await eraseOwner(s, NODE, p.alice, config);
    const sent = (await s.getMemory(`system@${NODE}`, 'operator.notify-owner.sent'))!.value as Record<string, { told: string[] }>;
    expect(sent[code]!.told[0]).toMatch(/^erased:/);
    expect(sent[`${code}.bob`]!.told).toEqual([p.bob]);
    // Usage: the same code still tells nobody a second time.
    expect(await notices.notifyOwnerOnce(deps, { code, title: 'Hello', owner: p.bob }, sender)).toMatchObject({ already: true });
  });

  it('a sent notice says who sent it, to the person and to the operator', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const deps = { storage: s, config: { ...config, accountEventWindow: 100 } as unknown as AimeatConfig };
    const code = `plan.${p.alice.slice(5)}`;
    await notices.notifyOwnerOnce(deps, { code, title: 'Hello', owner: p.alice }, { operatorGhii: `carol@${NODE}`, principal: `helper#carol@${NODE}` });
    const events = await s.listAccountEvents({ ownerGhii: p.aliceGhii, kind: 'operator_acted', limit: 10 });
    expect(events).toMatchObject([
      { actorGaii: `helper#carol@${NODE}`, subject: code, data: { area: 'notice', action: 'send', operator: `carol@${NODE}`, title: 'Hello' } },
    ]);
  });
});
