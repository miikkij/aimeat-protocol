/**
 * @file test/unit/approvals-export-decision-writer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which rows of an organism's decision log the signed approvals export states as the approval
 *   gate's (F-b74534863d). `meta.decisions` is also a space people and agents write their own decisions into:
 *   - a row a person wrote is exported as `recorded`, with the time its record has, live and archived;
 *   - the gate's row, and a row from before the gate's rows had their own key, keep their verdict;
 *   - no memory route writes, changes, copies, imports or deletes the gate's rows or the archive, and the
 *     same person still writes, changes and deletes a decision of their own beside them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approvals-export-decision-writer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { memoryRouter } from '../../src/routes/memory.js';
import { collectApprovalRows } from '../../src/services/approvals-export/internal/sources.js';
import { createOrganismGate } from '../../src/services/workspace/operations/gate.js';
import * as archive from '../../src/services/workspace/operations/decision-archive.js';
import { ghii, makeRiskWorld, ORG as SEED, type RiskWorld } from '../helpers/content-risk-world.js';

const ORG = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const LOG = `organism.${ORG}.meta.decisions.`;
const ARCHIVE = `organism.${ORG}.meta.decisions-archive.`;
const DAVE = ghii('dave');
const BOB = ghii('bob');

let w: RiskWorld;
let server: http.Server;
let base = '';

beforeEach(async () => {
  w = await makeRiskWorld();
  const at = new Date().toISOString();
  await w.storage.createOrganism({ ...(await w.storage.getOrganism(SEED))!, id: ORG, memoryNamespace: `organism.${ORG}` });
  await w.storage.createMembership({ id: 'u-dave', organismId: ORG, ghii: 'dave', role: 'creator', status: 'active', joinedAt: at });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: 'dave', owner: 'dave', roles: ['owner'], scopes: [] } as never; next(); });
  app.use(memoryRouter(w.config, w.storage));
  server = http.createServer(app);
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => { server.close(() => r()); });
  w.close();
});

const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; code?: string; data?: Record<string, unknown> }> => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = await res.json() as { error?: { code?: string }; data?: Record<string, unknown> };
  return { status: res.status, code: json.error?.code, data: json.data };
};
const say = (summary: string, ts?: string) => ({ ts: ts ?? new Date().toISOString(), kind: 'decision', by: DAVE, summary, refs: ['shared.notes.n1'] });
const rowsOf = async () => (await collectApprovalRows({ storage: w.storage, config: w.config }, { reach: 'organism', organism: ORG, span: {}, maxRows: 100 })).rows
  .filter(r => r.source === 'organism-decision-log');
/** A row as the log had it before the update: a bare uuid, made and last changed then. */
const older = async (id: string, summary: string, made: string, changed = made): Promise<void> => {
  await w.storage.setMemory({
    key: `${LOG}${id}`, ownerGaii: DAVE, value: say(summary, made), visibility: 'private', tags: ['gate'], ttlHours: null, version: 1, createdAt: made, updatedAt: changed,
  });
};
const PAST = '2026-12-01T10:00:00.000Z';

describe('the decision log in the approvals export', () => {
  it('a row a person wrote is recorded with its real time, and the gate\'s own row keeps its verdict', async () => {
    await archive.markDecisionRowsOnce(w.storage, w.config);
    const forged = randomUUID();
    const before = new Date().toISOString();
    expect((await call('POST', '/v1/memory', { key: `${LOG}${forged}`, value: say('approved gate: data-egress', PAST) })).status).toBeLessThan(300);
    await createOrganismGate(w.config, w.storage).writeDecision(ORG, DAVE, 'approved gate: publish', ['shared.notes.n1']);

    const rows = await rowsOf();
    expect(rows).toHaveLength(2);
    const byHand = rows.find(r => r.ref === forged)!;
    expect(byHand).toMatchObject({ verdict: 'recorded', kind: 'decision', decided_by: DAVE });
    expect(byHand.ground).toContain('members can write');
    expect(byHand.at >= before).toBe(true);
    expect(rows.find(r => r.ref !== forged)).toMatchObject({ verdict: 'approved', kind: 'gate:publish', ground: 'organism decision log' });

    // Archived by the trim, both read the same.
    const live = (await w.storage.listAllMemory({ prefix: LOG, limit: 10 })).items;
    await archive.archiveTrimmedDecisions(w.storage, ORG, live);
    await w.storage.bulkDeleteMemory(live.map(r => ({ ownerGaii: r.ownerGaii, key: r.key })));
    const kept = await rowsOf();
    expect(kept.every(r => r.from_archive === 'yes')).toBe(true);
    expect(kept.map(r => [r.ref, r.verdict, r.kind, r.at]).sort()).toEqual(rows.map(r => [r.ref, r.verdict, r.kind, r.at]).sort());
  });

  it('a row that ends like the gate\'s is no row of the gate, live or archived', async () => {
    await archive.markDecisionRowsOnce(w.storage, w.config);
    const at = new Date(Date.now() + 1000).toISOString();
    const ids = [`x.gate-${randomUUID()}`, `gate-${randomUUID()}.latest`, 'gate-1'];
    for (const id of ids) await older(id, 'approved gate: data-egress', at);
    expect((await rowsOf()).map(r => r.verdict)).toEqual(['recorded', 'recorded', 'recorded']);
    await archive.archiveTrimmedDecisions(w.storage, ORG, (await w.storage.listAllMemory({ prefix: LOG, limit: 10 })).items);
    for (const id of ids) await w.storage.deleteMemory(DAVE, `${LOG}${id}`, DAVE);
    expect((await rowsOf()).map(r => [r.ref, r.verdict]).sort()).toEqual(ids.map(id => [id, 'recorded']).sort());
  });

  it('a row from before the update keeps its verdict, and one changed after it does not', async () => {
    const [kept, trimmed, changed] = [randomUUID(), randomUUID(), randomUUID()];
    await older(kept, 'approved gate: data-egress', PAST);
    await older(trimmed, 'rejected gate: publish', PAST);
    await older(changed, 'something else', PAST);
    await archive.archiveTrimmedDecisions(w.storage, ORG, [(await w.storage.getMemory(DAVE, `${LOG}${trimmed}`))!]);
    await w.storage.deleteMemory(DAVE, `${LOG}${trimmed}`, DAVE);
    // Before the step has run, every row reads as it did.
    expect((await rowsOf()).find(r => r.ref === kept)).toMatchObject({ verdict: 'approved', at: PAST });
    expect(await archive.markDecisionRowsOnce(w.storage, w.config)).toEqual({ ran: true });
    expect(await archive.markDecisionRowsOnce(w.storage, w.config)).toEqual({ ran: false });

    expect((await call('POST', '/v1/memory', { key: `${LOG}${changed}`, value: say('approved gate: data-egress', PAST) })).status).toBeLessThan(300);
    const rows = await rowsOf();
    expect(rows.find(r => r.ref === kept)).toMatchObject({ verdict: 'approved', kind: 'gate:data-egress', at: PAST, ground: 'organism decision log' });
    expect(rows.find(r => r.ref === trimmed)).toMatchObject({ verdict: 'rejected', kind: 'gate:publish', at: PAST, from_archive: 'yes' });
    expect(rows.find(r => r.ref === changed)).toMatchObject({ verdict: 'recorded', at: PAST });
  });
});

describe('the memory routes and the gate\'s own records', () => {
  it('no route writes, changes, copies, imports or deletes them', async () => {
    await createOrganismGate(w.config, w.storage).writeDecision(ORG, DAVE, 'approved gate: publish', []);
    const row = (await w.storage.listAllMemory({ prefix: LOG, limit: 10 })).items[0]!;
    await archive.archiveTrimmedDecisions(w.storage, ORG, [row]);
    const month = (await w.storage.listMemoryKeysByPrefix(ARCHIVE))[0]!.key;
    const fresh = [`${LOG}gate-${randomUUID()}`, `${ARCHIVE}2020-01`];

    for (const key of [row.key, month]) {
      const had = await w.storage.getMemory(DAVE, key);
      const path = `/v1/memory/${encodeURIComponent(key)}`;
      expect(await call('POST', '/v1/memory', { key, value: say('rejected gate: publish') })).toMatchObject({ status: 403, code: 'RESERVED_KEY' });
      expect(await call('PUT', path, { value: say('rejected gate: publish'), version: had!.version })).toMatchObject({ status: 403, code: 'RESERVED_KEY' });
      expect(await call('PATCH', path, { patch: { summary: 'rejected gate: publish' } })).toMatchObject({ status: 403, code: 'RESERVED_KEY' });
      expect(await call('DELETE', path)).toMatchObject({ status: 403, code: 'RESERVED_KEY' });
      await call('POST', '/v1/memory/bulk-delete', { keys: [key] });
      await call('POST', '/v1/memory/bulk-delete', { prefix: `organism.${ORG}.meta.` });
      expect(await w.storage.getMemory(DAVE, key), key).toEqual(had);
    }
    for (const key of fresh) {
      expect(await call('POST', '/v1/memory', { key, value: say('approved gate: publish') })).toMatchObject({ status: 403, code: 'RESERVED_KEY' });
      await call('POST', '/v1/memory/bulk', { entries: [{ key, value: say('approved gate: publish') }] });
      await call('POST', '/v1/memory/import', { entries: [{ key,value: say('approved gate: publish') }], mode: 'overwrite' });
      await w.put(BOB, key, say('approved gate: publish'), { visibility: 'public' });
      expect((await call('POST', '/v1/memory/copy', { source_gaii: BOB, key })).status).toBe(403);
      expect(await w.storage.getMemory(DAVE, key), key).toBeNull();
    }
  });

  it('usage: the same person writes, reads, changes, imports and deletes a decision of their own', async () => {
    const key = `${LOG}use-the-blue-logo`;
    const path = `/v1/memory/${encodeURIComponent(key)}`;
    expect((await call('POST', '/v1/memory', { key, value: say('We use the blue logo') })).status).toBeLessThan(300);
    expect((await call('GET', path)).data).toMatchObject({ value: { summary: 'We use the blue logo' } });
    expect((await call('PATCH', path, { patch: { summary: 'We use the green logo' } })).status).toBe(200);
    expect((await w.storage.getMemory(DAVE, key))!.value).toMatchObject({ summary: 'We use the green logo' });
    expect((await rowsOf()).map(r => [r.ref, r.verdict])).toEqual([['use-the-blue-logo', 'recorded']]);
    expect((await call('DELETE', path)).status).toBe(200);
    expect(await w.storage.getMemory(DAVE, key)).toBeNull();
    await call('POST', '/v1/memory/import', { entries: [{ key: `${LOG}imported`, value: say('Taken along') }], mode: 'overwrite' });
    expect((await w.storage.getMemory(DAVE, `${LOG}imported`))!.value).toMatchObject({ summary: 'Taken along' });
  });
});
