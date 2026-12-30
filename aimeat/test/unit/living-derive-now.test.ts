/**
 * @file living-derive-now.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/living/derive: one section of a living document written now from its stored sources,
 *   as the page's "Pulse now" asks for it. A source out of a regulated workspace meets that domain's mode as
 *   in the scheduled pulse, a refusal answers its reason, and a document of another account is not found
 *   (security review portion 98).
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { Router } from 'express';
import { aiUnitNode, chatAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { livingRouter } from '../../src/routes/living.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';

const PATIENT = 'organism.o9.w.health.patients.p1';
const RECORD = { name: { first: 'Aino', last: 'Esimerkki' }, phone: '040 123 4567', note: 'control visit' };
const SNIPPET = 'Aino Esimerkki 040 123 4567 control visit';
const ROOT = 'organism.org1.w.ws1';
const AT = { organism_id: 'org1', workspace_id: 'ws1', doc_id: 'doc1' };
const provider = (id: string, type: string, url: string) => ({
  id, type, title: id, baseUrl: `${url}/v1`, auth: { type: 'none' }, capabilities: { text: { enabled: true, model: 'house/model' } },
});

let node: AiUnitNode;
let n = 0;
let mode: RegulatedFact['mode'];
/** Whose request it is; alice in person unless a test names another. */
let auth: Record<string, unknown> | null;

async function start(place: 'here' | 'outside' = 'outside'): Promise<void> {
  node = await aiUnitNode({
    nodeId: `aimeat-derive-now-${n++}`, settings: null,
    config: {
      aiProviders: JSON.stringify([place === 'here' ? provider('here', 'local', 'http://127.0.0.1:11434') : provider('outside', 'openai-compatible', 'https://out.test')]),
      contentRiskMode: 'off', classificationMode: 'off',
    } as never,
    routers: (config, storage) => [
      Router().use((req, _res, next) => { if (auth) req.auth = auth as never; next(); }),
      livingRouter(config, storage),
    ],
  });
  await loadCatalog(node.storage, node.config);
  await node.record(`${ROOT}.living.doc1.latest`, {
    type: 'living-config', title: 'Doc', charter: { scope: 'the clinic' }, status: {},
    template: [{ slot: 's1', section: 'Summary', desc: 'What happened' }, { slot: 's2', section: 'Other' }],
  });
  await node.record(PATIENT, RECORD);
}
const source = (id: string, over: Record<string, unknown>, owner?: string) =>
  node.record(`${ROOT}.living-src.doc1__${id}.latest`, { id, slot: 's1', active: true, producer: 'manual', origin: '', ...over }, owner);
const patientSource = (over: Record<string, unknown> = {}) => source('s-p', { text: SNIPPET, origin: PATIENT, producer: node.owner, ...over });

interface Answer { status: number; data?: Record<string, unknown>; error?: { code: string; message: string } }
async function derive(body: Record<string, unknown> = {}): Promise<Answer> {
  const r = await fetch(`${node.base}/v1/living/derive`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...AT, slot: 's1', ...body }),
  });
  return { status: r.status, ...(await r.json() as object) };
}
/** Everything that was sent to a model. */
const sent = () => JSON.stringify(providerNet.sent.map(c => c.body));

beforeEach(() => {
  providerNet.reset();
  resetClassificationAudit();
  providerNet.answer = () => chatAnswer(' the text \n', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, cost: 0.25 });
  for (const id of ['here', 'outside']) clearHealth('node', id);
  auth = null;
  mode = 'protect';
  // The register names workspace `health` of organism o9; the document lies in ws1 of org1.
  setRegulatedSource(async (_d, targets) => targets.map(t => (t?.scope === 'organism:o9' && t.key.includes('.w.health.')
    ? { domains: ['health'], mode, registers: ['r1'], container: 'workspace\u0000organism:o9\u0000health' } : null)));
});
afterEach(async () => { setRegulatedSource(null); resetClassificationAudit(); await node.close(); });

describe('a source out of a regulated workspace', () => {
  it('protect: the model gets the text with the details and the names replaced', async () => {
    await start();
    await patientSource();
    expect(await derive()).toMatchObject({ status: 200, data: { content: 'the text', derived_from: ['s-p'], left_out: 0 } });
    expect(sent()).toContain('control visit');
    expect(sent()).not.toMatch(/Aino|Esimerkki|040 123 4567/);
  });

  it('drop: they are removed', async () => {
    mode = 'drop';
    await start();
    await patientSource();
    expect((await derive()).status).toBe(200);
    expect(sent()).toContain('[removed name] [removed name] [removed phone] control visit');
  });

  it('block: nothing is sent, and the answer says why', async () => {
    mode = 'block';
    await start();
    await patientSource();
    expect(await derive()).toMatchObject({ status: 403, error: { code: 'CLASSIFIED', message: expect.stringContaining('health') } });
    expect(providerNet.sent).toEqual([]);
  });

  it('local: an outside model does not get it, and the answer says why', async () => {
    mode = 'local';
    await start();
    await patientSource();
    const r = await derive();
    expect(r).toMatchObject({ status: 403, error: { code: 'CLASSIFIED' } });
    expect(r.error!.message).toMatch(/local/i);
    expect(providerNet.sent).toEqual([]);
  });

  it('local: a model on this server writes the section from the whole text', async () => {
    mode = 'local';
    await start('here');
    await patientSource();
    expect(await derive()).toMatchObject({ status: 200, data: { content: 'the text' } });
    expect(providerNet.sent.map(c => new URL(c.url).hostname)).toEqual(['127.0.0.1']);
    expect(sent()).toContain('Aino Esimerkki');
  });

  it('a source whose record is gone is left out, and the reason is answered when none is left', async () => {
    await start();
    await patientSource();
    await source('s-own', { text: 'plain note', origin: 'notes.a', producer: node.owner });
    await node.storage.deleteMemory(node.owner, PATIENT);
    expect(await derive()).toMatchObject({ status: 200, data: { derived_from: ['s-own'], left_out: 1 } });
    expect(sent()).not.toContain('Aino');
    await source('s-own', { text: 'plain note', active: false });
    expect(await derive()).toMatchObject({ status: 403, error: { code: 'CLASSIFIED', message: expect.stringContaining('regulated data domain') } });
  });

  it('an agent\'s result is asked about by the key it was read from', async () => {
    mode = 'block';
    await start();
    await patientSource({ origin: 'task:t1', sourceKey: PATIENT });
    expect((await derive()).status).toBe(403);
    expect(providerNet.sent).toEqual([]);
  });
});

describe('who may ask', () => {
  it('a document of another account is not found, and its sources are not read', async () => {
    await start();
    await source('s-a', { text: 'the note of alice' });
    auth = { sub: 'mallory', owner: 'mallory', roles: ['owner'], scopes: [] };
    expect(await derive()).toMatchObject({ status: 404, error: { code: 'NOT_FOUND' } });
    // Her own document of the same address reads her own sources only.
    const mallory = `mallory@${node.config.nodeId}`;
    await node.record(`${ROOT}.living.doc1.latest`, { type: 'living-config', title: 'M', template: [{ slot: 's1', section: 'Summary' }] }, mallory);
    expect(await derive()).toMatchObject({ status: 409, error: { code: 'NO_SOURCES' } });
    expect(providerNet.sent).toEqual([]);
  });

  it('a body without a section, a section the document has not, and an address with no document are refused', async () => {
    await start();
    await source('s-a', { text: 'x' });
    expect((await derive({ slot: undefined })).status).toBe(400);
    expect((await derive({ slot: { a: 1 } })).status).toBe(400);
    expect((await derive({ slot: 's9' })).status).toBe(404);
    expect((await derive({ doc_id: 'doc9' })).status).toBe(404);
    expect(providerNet.sent).toEqual([]);
  });
});

describe('use kept', () => {
  it('ordinary sources go whole, with the words of the section and of the document, and nothing is stored', async () => {
    await start();
    await source('s-a', { text: 'call 040 555 1234', origin: 'notes.a', producer: node.owner });
    await source('s-off', { text: 'switched off', active: false });
    await source('s-other', { text: 'of the other section', slot: 's2' });
    const before = (await node.storage.listMemory(node.owner, { prefix: ROOT })).length;
    expect(await derive()).toMatchObject({ status: 200, data: { slot: 's1', content: 'the text', derived_from: ['s-a'], left_out: 0, cost_usd: 0.25 } });
    const words = sent();
    expect(words).toContain('Section: Summary');
    expect(words).toContain('Scope: What happened');
    expect(words).toContain('Document scope: the clinic');
    expect(words).toContain('- call 040 555 1234 〔notes.a〕');
    expect(words).not.toMatch(/switched off|of the other section/);
    expect((await node.storage.listMemory(node.owner, { prefix: ROOT })).length).toBe(before);
  });

  it('a source one of the owner\'s agents holds is in, as the page lists it', async () => {
    await start();
    const bot = `bot#${node.owner}`;
    const at = new Date().toISOString();
    await node.storage.createAgent({ gaii: bot, name: 'bot', owner: 'alice', publicKey: 'pk', scopes: [], roles: ['agent'], capabilities: [], status: 'active', trustScore: 0, morselBalance: 0, lastSeen: at, createdAt: at, updatedAt: at } as never);
    await source('s-bot', { text: 'found by the agent' }, bot);
    expect(await derive()).toMatchObject({ status: 200, data: { derived_from: ['s-bot'] } });
    expect(sent()).toContain('found by the agent');
  });
});
