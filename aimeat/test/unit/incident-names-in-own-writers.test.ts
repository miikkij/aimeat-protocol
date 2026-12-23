/**
 * @file test/unit/incident-names-in-own-writers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Incidents after portion 45: the name of an erased account in the incidents the node's own
 *   writers record, the name of a held-name case after its decision, and the node's limit on kept files
 *   when several accounts are refused at the same moment.
 *   The usage cases: an account named like an ordinary word changes no other sentence, and a case of
 *   another account keeps its name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-in-own-writers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45).
 */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, until, now, NODE } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import {
  recordSecurityIncident, findSecurityIncident, securityIncidentsOfType, securityOwner, type SecurityIncidentValue,
} from '../../src/services/security-incident.js';
import { decideIncidentCase } from '../../src/services/incident-decisions.js';
import { HELD_NAMES_INCIDENT_TYPE, HELD_NAMES_INCIDENT_CODE } from '../../src/services/held-account-names.js';
import { stopReach } from '../../src/services/agent/stop-all.js';
import { verifyReceiverRequest, WRONG_KEY_INCIDENT_AT } from '../../src/services/receivers/verify.js';
import { createReceiverRecord } from '../../src/services/receivers/store.js';
import { FILES_NODE_BYTES } from '../../src/services/incident/files.js';
import { renamer } from '../../src/services/incident/person-names.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('incident-names-in-own-writers');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;
const OWNER = securityOwner(NODE);
const valueOf = async (s: Storage, id: string) => (await findSecurityIncident(s, config, id))?.value as SecurityIncidentValue;

describe('where an incident names a person', () => {
  const value = (more: Partial<SecurityIncidentValue>) => ({
    id: 'i-1', type: 't', code: 'C', actor: `system@${NODE}`, actor_name: 'node', detail: '', source: 'boot', quarantine_key: null, size_bytes: 0, status: 'open', createdAt: now(), ...more,
  }) as SecurityIncidentValue;
  const forget = (name: string, v: SecurityIncidentValue) => renamer({ name, ghii: `${name}@${NODE}` }, 'erased:x').incident(v);

  it('the sentences and the values the node writes a bare name in', () => {
    const v = forget('alice', value({
      detail: '1. g-1 (target "a.html", granted by alice); 2. alice/notes.html; the account alice that holds the name now; bob/alice.html',
      params: { app: 'alice/notes.html, bob/alice.html' },
      entries: [
        { id: 'thread-1/alice', kind: 'group_member', where: 'group thread-1', what: 'w', params: { thread: 'thread-1', account: 'alice' }, action: 'delete', status: 'open' },
        { id: 'thread-1/bob', kind: 'group_member', where: 'group thread-1', what: 'w', params: { thread: 'thread-1', account: 'bob' }, action: 'delete', status: 'open' },
      ],
    }));
    expect(v.detail).toBe('1. g-1 (target "a.html", granted by erased:x); 2. erased:x/notes.html; the account erased:x that holds the name now; bob/alice.html');
    expect(v.params).toEqual({ app: 'erased:x/notes.html, bob/alice.html' });
    expect(v.entries!.map(e => [e.id, e.params!.account])).toEqual([['thread-1/erased:x', 'erased:x'], ['thread-1/bob', 'bob']]);
  });

  it('usage: an account named like an ordinary word changes no other sentence', () => {
    for (const name of ['that', 'admin', 'agents', 'resolve', 'sensor']) {
      const before = value({
        detail: 'every agent of bob that runs; the account that holds the name now; POST /v1/admin/security/incidents/{id}/resolve; agents of bob/sensor',
        report: { reach: 'place', organism: { id: 'o-1', name }, stopped: [{ name, owner: 'bob' }] }, params: { name },
        entries: [{ id: `o-1/${name}`, kind: 'lost_workspace', where: name, what: 'w', params: { space: name }, action: 'rebuild', status: 'open' }],
      });
      expect(forget(name, before), name).toEqual(before);
    }
  });
});

describe.each(names)('%s', (backend) => {
  it('the report of a stop of the person\'s own agents does not name them after the erasure', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const out = await stopReach({ storage: s, config }, { principal: p.aliceGhii, owner: p.alice, inPerson: true, operator: false }, { reach: 'own', mode: 'dry_run' });
    if (!out.ok || !out.incident_id) throw new Error(`no report: ${JSON.stringify(out)}`);
    const erased = await eraseOwner(s, NODE, p.alice, config);
    expect(erased.nameReservedFor).toBeUndefined();
    const v = await valueOf(s, out.incident_id);
    expect({ name: v.params?.name, detail: v.detail }).toEqual({ name: expect.not.stringContaining(p.alice), detail: expect.not.stringContaining(p.alice) });
  });

  it('the wrong-key incident of the person\'s incoming webhook does not name them after the erasure', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const deps = { storage: s, config };
    await createReceiverRecord(s, p.aliceGhii, { uid: `rcv_${p.alice}`, name: 'sensor', displayName: 'sensor', state: 'active', target: { kind: 'records' }, verbs: ['post'], limits: {}, keyHash: null, previousKey: null, createdAt: now(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() } as never);
    for (let i = 0; i < WRONG_KEY_INCIDENT_AT; i++) {
      const r = await verifyReceiverRequest(deps, { authorization: 'Bearer aimeat_rcv_wrong', owner: p.alice, name: 'sensor', keyInAddress: false });
      expect(r).toMatchObject({ ok: false, status: 401 });
    }
    const mine = async () => (await securityIncidentsOfType(s, config, 'receiver_key')).map(r => r.value as SecurityIncidentValue).find(v => v.actor.includes(p.alice));
    await until(async () => !!(await mine()), 'the incident');
    const id = (await mine())!.id;
    const erased = await eraseOwner(s, NODE, p.alice, config);
    expect(erased.nameReservedFor).toBeUndefined();
    const v = await valueOf(s, id);
    expect({ actor: v.actor, actor_name: v.actor_name, detail: v.detail.slice(0, 80) }).toEqual({
      actor: expect.not.stringContaining(p.alice), actor_name: expect.not.stringContaining(p.alice), detail: expect.not.stringContaining(p.alice),
    });
  });

  it('a held name decided after the erasure does not stay in the incident', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const held = (name: string) => ({
      name, holder_since: now(), holder_ghii: `${name}@${NODE}`, actions: 0, work: 0, own_lines: 0, naming_lines: 0, bindings: [], status: 'open',
    }) as never;
    const { id } = await recordSecurityIncident(s, config, { type: HELD_NAMES_INCIDENT_TYPE, code: HELD_NAMES_INCIDENT_CODE, actorGhii: `system@${NODE}`, detail: 'held', names: [held(p.alice)] });
    const erased = await eraseOwner(s, NODE, p.alice, config);
    expect(erased.nameReservedFor).toBeUndefined();
    // Designed: while the case is open it keeps the name.
    expect((await valueOf(s, id)).names![0]!.name).toBe(p.alice);
    const r = await decideIncidentCase(config, s, { incidentId: id, name: p.alice, resolution: 'previous', by: { principal: `carol@${NODE}`, kind: 'human' } });
    expect(r).toMatchObject({ ok: true, data: { incident_status: 'resolved' } });
    expect((await valueOf(s, id)).names).toEqual([expect.objectContaining({ status: 'previous', name: expect.not.stringContaining(p.alice) })]);
  });

  it('the node keeps its total when several accounts are refused at the same moment', async () => {
    const s = storageOf(backend);
    for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    const big = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(9 * 1024 * 1024)]);
    const tag = randomBytes(4).toString('hex');
    const refused = (who: string) => recordSecurityIncident(s, config, { type: 'zip_import', code: 'ZIP_SLIP', actorGhii: `${who}${tag}@${NODE}`, detail: 'refused', blob: big });
    try {
      for (let i = 0; i < 10; i++) expect((await refused(`first${i}`)).quarantined).toBe(true);
      const all = await Promise.all(Array.from({ length: 6 }, (_, i) => refused(`later${i}`)));
      const bytes = (await s.sumStorageBytesForOwners([OWNER])).bytes;
      expect({ keptAtOnce: all.filter(r => r.quarantined).length, over: bytes > FILES_NODE_BYTES }).toEqual({ keptAtOnce: 1, over: false });
    } finally {
      for (const f of await s.listStorageFiles(OWNER)) await s.deleteStorageFile(OWNER, f.key);
    }
  }, 120_000);
});
