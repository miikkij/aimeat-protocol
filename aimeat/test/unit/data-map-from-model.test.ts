/**
 * @file test/unit/data-map-from-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map a publish writes from the app's data model: a map the node's own check
 *   accepts, with nothing guessed, and never over a map somebody wrote.
 * @version-history
 *   v1.2.0 — 2026-12-28 — An Atelier 2 app has a row for the time of the last visit.
 *   v1.1.0 — 2026-12-28 — An app drawn with modelApp() says in its map that it invites, when it may.
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { readAppDataMap } from '../../src/services/data-map/data-map-store.js';
import { mapFromModel, modelAppHandsOut, modelAppInvites, modelAppVisits, followsModel } from '../../src/services/data-map/data-map-from-model.js';
import { checkMap } from '../../src/services/data-map/data-map-check.js';
import type { AppModel } from '../../src/services/app-model/data-model.js';
import type { DataMap } from '../../src/services/data-map-record/data-map-types.js';

const kind = (store: string, more = {}) => ({ label: { en: 'Loan', fi: 'Laina' }, store, why: 'Each person keeps their own.', title: 'thing', personal: true, domains: [], fields: { thing: { type: 'text', label: 'Thing' }, due: { type: 'date', label: 'Due' } }, ...more });
const model = (kinds: Record<string, unknown>) => ({ app: 'lent-items', what: 'Lent things', usedFor: 'Getting them back', kinds }) as unknown as AppModel;
const AT = '2026-12-24T12:00:00.000Z';

describe('the data map made from the model', () => {
  it('has a row per kind that says where it is kept and what it holds', () => {
    const map = mapFromModel(model({ loan: kind('mine') }), AT);
    expect(map).toMatchObject({ what: 'Lent things', usedFor: 'Getting them back', form: 'private', source: 'declared', fromModel: true, at: AT });
    expect(map.held).toEqual([expect.objectContaining({ what: 'lent-items.loan', holds: 'Loan: Thing, Due', where: 'owner-memory-private', readers: 'owner-only', personalData: 'yes', why: 'Each person keeps their own.' })]);
  });
  it('has no finding of the node\'s check for the four stores', () => {
    const map = mapFromModel(model({ mine: kind('mine'), shared: kind('team'), open: kind('public'), kept: kind('app') }), AT);
    expect(map.machinery).toEqual(['extensions']);
    expect(checkMap(map, AT).findings.map((f) => f.code).filter((c) => c !== 'DATAMAP_FORM_UNSTATED')).toEqual([]);
  });
  it('says what leaves only when the model says it, an empty list too', () => {
    const leaves = [{ what: 'The text of a question', to: 'The AI model of the person', recallable: false }];
    expect(mapFromModel({ ...model({ loan: kind('mine') }), leaves }, AT)).toMatchObject({ leaves, leavesTold: true });
    expect(mapFromModel({ ...model({ loan: kind('mine') }), leaves: [] }, AT)).toMatchObject({ leaves: [], leavesTold: true });
    expect(mapFromModel(model({ loan: kind('mine') }), AT)).not.toHaveProperty('leavesTold');
  });
  it('leaves what the model does not say unstated', () => {
    const map = mapFromModel(model({ kept: kind('app', { personal: undefined }) }), AT);
    expect([map.form, map.held[0]!.personalData]).toEqual(['unstated', 'unstated']);
  });
  it('says that the app invites when its people page may, and only then', () => {
    const shared = model({ loan: kind('team') });
    const page = '<script>AIMEAT.atelier.modelApp({ title: "Lent" });</script>';
    expect(modelAppInvites(page, shared, ['organism:read', 'organism:invite'])).toBe(true);
    expect(modelAppInvites(page, shared, ['organism:read'])).toBe(false);
    expect(modelAppInvites(page, model({ loan: kind('mine') }), ['organism:invite'])).toBe(false);
    expect(modelAppInvites('<script>own()</script>', shared, ['organism:invite'])).toBe(false);
    expect(mapFromModel(shared, AT, { invites: true }).machinery).toEqual(['invites-people']);
    expect(mapFromModel(shared, AT).machinery).toEqual([]);
  });
  it('has a row for the time of the last visit where an Atelier 2 app keeps one, and only there', () => {
    const shared = model({ loan: kind('team', { writers: ['person', 'ai'] }) });
    const v2 = '<script src="/v1/libs/aimeat-atelier-2.js"></script>';
    const call = '<script>AIMEAT.atelier.modelApp({ title: "Lent" });</script>';
    expect(modelAppVisits(v2 + call, shared)).toBe(true);
    expect(modelAppVisits(v2 + call.replace('{ title', '{ pages: { overview: { activity: false } }, title'), shared)).toBe(false);
    expect(modelAppVisits('<script src="/v1/libs/aimeat-atelier.js"></script>' + call, shared)).toBe(false);
    expect(modelAppVisits(v2 + call, model({ loan: kind('mine') }))).toBe(false);
    const map = mapFromModel(shared, AT, { visits: true });
    expect(map.held.at(-1)).toMatchObject({ what: 'lent-items.__visits', readers: 'owner-only', personalData: 'yes' });
    expect(checkMap(map, AT).findings.map((f) => f.code).filter((c) => c !== 'DATAMAP_FORM_UNSTATED')).toEqual([]);
    expect(mapFromModel(shared, AT).held).toHaveLength(1);
  });
  it('keeps the row of the last visit when only other words say activity: false', () => {
    const shared = model({ loan: kind('team', { writers: ['person', 'ai'] }) });
    const v2 = (code: string) => '<script src="/v1/libs/aimeat-atelier-2.js"></script><script>' + code + ' AIMEAT.atelier.modelApp({ title: "Lent" });</script>';
    expect(modelAppVisits(v2('// pages: { overview: { activity: false } }'), shared)).toBe(true);
    expect(modelAppVisits(v2('const chart = { activity: false };'), shared)).toBe(true);
    expect(modelAppVisits(v2('const pages = { overview: { above: draw, activity: false } };'), shared)).toBe(false);
  });
  it('says that a person hands records to an AI of their choice, where the page offers it', () => {
    const take = { id: 'take', label: 'Take', from: 'open', to: 'doing', set: ['holder'] };
    const task = (over = {}) => kind('team', { tools: ['list', 'move'], fields: { thing: { type: 'text', label: 'Thing' }, holder: { type: 'person', label: 'Holder' }, state: { type: 'choice', label: 'State', moves: [{ ...take, ...over }] } } });
    const v2 = (code: string) => '<script src="/v1/libs/aimeat-atelier-2.js"></script><script>' + code + '</script>';
    const call = 'AIMEAT.atelier.modelApp({ title: "Lent" });';
    expect(modelAppHandsOut(v2(call), model({ task: task() }))).toBe(true);
    expect(modelAppHandsOut(v2(call.replace('{ title', '{ pages: { ai: false }, title')), model({ task: task() }))).toBe(false);
    expect(modelAppHandsOut(v2(call), model({ task: task({ by: 'person' }) }))).toBe(false);
    expect(modelAppHandsOut(v2(call), model({ loan: kind('team') }))).toBe(false);
    expect(modelAppHandsOut(v2(call).replace('atelier-2', 'atelier'), model({ task: task() }))).toBe(false);
    const own = [{ what: 'A reminder', to: 'Mail', recallable: false }];
    const map = mapFromModel({ ...model({ task: task() }), leaves: own }, AT, { handsOut: true });
    expect(map.leaves).toMatchObject([own[0], { to: 'The service the person copies it to', recallable: false }]);
    expect(mapFromModel({ ...model({ task: task() }), leaves: own }, AT).leaves).toEqual(own);
  });
  it('is written when there is no map or the last one was made so, never over one somebody wrote', () => {
    const made = mapFromModel(model({ loan: kind('mine') }), AT);
    const { fromModel: _m, ...written } = made;
    void _m;
    expect([followsModel(null), followsModel(made), followsModel(written as DataMap), followsModel({ ...written, source: 'none' } as DataMap)]).toEqual([true, true, false, true]);
  });
});

describe('a publish of a page with a data model', () => {
  const stores: SqliteStorage[] = [];
  afterEach(() => { for (const s of stores.splice(0)) s.close(); });
  const config = { nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319, aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false } as unknown as AimeatConfig;
  const publish = (storage: SqliteStorage, callerGaii: string) => publishApp(storage, config, {
    ownerName: 'alice', ownerGhii: 'alice@node-test', callerGaii, filename: 'lent.html', mimeType: 'text/html',
    data: Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Lent</title>'
      + '<script type="application/json" id="aimeat-model">' + JSON.stringify(model({ loan: kind('mine') })) + '</script></head><body><main>x</main></body></html>', 'utf8'),
    requested: { name: 'Lent', description: 'Things lent to others.' }, source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  });
  it('stores the map for the person and for their agent, and the stamp names it', async () => {
    for (const caller of ['alice@node-test', 'claude#alice@node-test']) {
      const storage = new SqliteStorage(':memory:');
      stores.push(storage);
      await standingAccount(storage, 'alice');
      const out = await publish(storage, caller);
      if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
      const map = await readAppDataMap(storage, 'alice@node-test', 'lent');
      expect(map).toMatchObject({ fromModel: true, what: 'Lent things' });
      expect(out.dataMap?.missing).toBe(false);
    }
  });
  it('says the app has no map when it could not be stored', async () => {
    const storage = new SqliteStorage(':memory:');
    stores.push(storage);
    await standingAccount(storage, 'alice');
    const real = storage.setMemory.bind(storage);
    storage.setMemory = (async (...a: Parameters<typeof real>) => { if (JSON.stringify(a[0]).includes('.datamap')) throw new Error('no room'); return real(...a); }) as typeof storage.setMemory;
    const real3 = storage.createMemoryIfAbsent.bind(storage);
    storage.createMemoryIfAbsent = (async (...a: Parameters<typeof real3>) => { if (JSON.stringify(a[0]).includes('.datamap')) throw new Error('no room'); return real3(...a); }) as typeof storage.createMemoryIfAbsent;
    const real2 = storage.setMemoryIfVersion.bind(storage);
    storage.setMemoryIfVersion = (async (...a: Parameters<typeof real2>) => { if (JSON.stringify(a[0]).includes('.datamap')) throw new Error('no room'); return real2(...a); }) as typeof storage.setMemoryIfVersion;
    const out = await publish(storage, 'claude#alice@node-test');
    const live = await storage.getApp('alice@node-test', 'lent.html');
    const there = await readAppDataMap(storage, 'alice@node-test', 'lent');
    expect(['refusal' in out, !!there, (live?.manifest as { dataMap?: { missing: boolean } })?.dataMap?.missing]).toEqual([false, false, true]);
  });
});
