/**
 * @file test/unit/stored-list-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Limits on what one stored row may hold: an action's schemas, an organism's interests,
 *   an agent card, a v2 task, a classic task and an interactive message payload; and the addresses of
 *   an ODPS descriptor are web addresses. Each limit is well above real use, and a record stored before
 *   it stays readable and can be changed in its other fields.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stored-list-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8: F-39ec6cb11f, F-882020c832, F-8c0e93be04, F-a89cdfeceb,
 *     F-aa1c58539e, F-d3fd5f4cb7, F-c7c6753d94).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { ActionPublishSchema, ActionUpdateSchema } from '../../src/models/schemas.js';
import { OrganismCreateBody } from '../../src/models/write-body-schemas.js';
import { AgentTaskCreateSchema, AgentTaskUpdateSchema, AgentTaskEventSchema } from '../../src/models/agent-task-schemas.js';
import { BroadcastSendSchema, MessageSendSchema } from '../../src/models/message-schemas.js';
import { OdpsExtrasSchema } from '../../src/models/odps-schemas.js';
import { odpsWriteRefusal } from '../../src/services/exchange/odps-write.js';
import { offeringToOdps } from '../../src/services/exchange/odps.js';
import { validateTaskInput, validateStatusInput } from '../../src/models/agent-v2-task.js';
import { readCardJws } from '../../src/services/agent/card.js';
import { createOrganismRecord, updateOrganismRecord } from '../../src/services/organism/lifecycle.js';
import { restoreOrganismFromFiles } from '../../src/services/organism/import.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'n1';
const said = (schema: z.ZodType<unknown>, body: unknown): string => {
  const r = schema.safeParse(body);
  return r.success ? '' : r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('\n');
};
const many = <T,>(n: number, v: T): T[] => Array.from({ length: n }, () => v);
const BIG = { properties: { a: { description: 'x'.repeat(70_000) } } };

describe('a published action', () => {
  const action = { id: 'my-action', display_name: 'A', description: 'd', input_schema: {}, output_schema: {} };
  it.each(['input_schema', 'output_schema', 'semantic'])('%s of more than 64 000 characters is refused, on publish and update', field => {
    expect(said(ActionPublishSchema, { ...action, [field]: BIG })).toMatch(new RegExp(`${field}.*64.?000`));
    expect(said(ActionUpdateSchema, { [field]: BIG })).toMatch(new RegExp(`${field}.*64.?000`));
  });
  it('an ordinary schema is accepted', () => {
    const schema = { type: 'object', properties: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, { type: 'string', description: 'a field of the form' }])) };
    expect(said(ActionPublishSchema, { ...action, input_schema: schema, output_schema: schema, semantic: { '@type': 'Action' } })).toBe('');
  });
});

describe('an organism\'s interests', () => {
  const open: SqliteStorage[] = [];
  afterEach(() => { while (open.length) open.pop()!.close(); });
  const config = { nodeId: NODE, baseUrl: 'http://localhost:1' } as AimeatConfig;
  const store = async () => { const s = new SqliteStorage(':memory:'); open.push(s); await standingAccount(s, 'alice'); return s; };
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word ${i}`);

  it('more than 50 are refused by the body schema and by the service both surfaces call', async () => {
    expect(said(OrganismCreateBody, { name: 'Club', interests: words(51) })).toMatch(/interests/);
    const deps = { storage: await store(), config };
    const refused = await createOrganismRecord(deps, 'alice', { name: 'Club', interests: words(51) });
    expect(refused).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/interests.*50/) });
    const made = await createOrganismRecord(deps, 'alice', { name: 'Club', interests: words(50) });
    if (!made.ok) throw new Error(made.message);
    expect(made.organism.interests).toHaveLength(50);
    expect(await updateOrganismRecord(deps, made.organism, { interests: words(51) })).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/interests.*50/) });
    expect(await updateOrganismRecord(deps, made.organism, { interests: ['x'.repeat(5000)] })).toMatchObject({ ok: false, status: 400 });
  });

  it('a longer list stored before can be sent back unchanged with another field', async () => {
    const deps = { storage: await store(), config };
    const made = await createOrganismRecord(deps, 'alice', { name: 'Club' });
    if (!made.ok) throw new Error(made.message);
    const old = { ...made.organism, interests: words(80) };
    expect(await updateOrganismRecord(deps, old, { description: 'new', interests: words(80) })).toMatchObject({ ok: true });
  });

  it('an import keeps the first 50, and does not fail', async () => {
    const s = await store();
    const oj = { aimeatOrganismExport: '1.0', organism: { name: 'Club', interests: [...words(80), 7] }, workspaces: [] };
    const r = await restoreOrganismFromFiles(s, config, {
      importerGaii: `alice@${NODE}`, importerOwner: 'alice', caller: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never,
      files: new Map([['organism.json', Buffer.from(JSON.stringify(oj))]]),
    });
    expect((await s.getOrganism(r.organism_id))!.interests).toEqual(words(50));
  });
});

describe('an agent card', () => {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const card = {
    spec: 'aimeat.agent-card/v1', gaii: `claude#alice@${NODE}`, name: 'claude', owner: 'alice', node: NODE,
    cardUri: 'https://n.example/c', jwksUri: 'https://n.example/j', issuedAt: '2026-12-01T00:00:00Z',
    runtime: { platform: 'claude-code' }, runMode: 'spawn', skills: ['a'], modalities: ['text'], requestedScopes: [],
    publicKey: { kty: 'OKP', crv: 'Ed25519', x: Buffer.alloc(32, 1).toString('base64url'), kid: 'k' },
  };
  const jws = (over: object) => `${b64({ alg: 'EdDSA' })}.${b64({ ...card, ...over })}.c2ln`;
  const arriving = (over: object) => readCardJws(jws(over), { arriving: true });

  it.each([
    ['skills', { skills: many(1000, 'skill') }], ['skills', { skills: ['s'.repeat(5000)] }],
    ['requestedScopes', { requestedScopes: many(1000, 'memory:read') }], ['modalities', { modalities: many(1000, 'text') }],
    ['description', { description: 'd'.repeat(20_000) }], ['displayName', { displayName: { a: 1 } }],
    ['card', { extra: 'x'.repeat(200_000) }],
  ])('a new card with an oversized %s is refused with the field and the limit', (field, over) => {
    const r = arriving(over as object);
    expect(r.ok).toBe(false);
    expect(r.defects.map(d => d.field)).toContain(field);
  });

  it('an ordinary card is accepted, and a stored one is still read whatever its size', () => {
    expect(arriving({ skills: Array.from({ length: 150 }, (_, i) => `skill-${i}`), description: 'What it does.', displayName: 'Claude' })).toMatchObject({ ok: true, defects: [] });
    expect(readCardJws(jws({ extra: 'x'.repeat(200_000), skills: many(1000, 'skill') })).ok).toBe(true);
  });
});

describe('a v2 task', () => {
  const task = { assignedTo: `claude#alice@${NODE}`, input: [{ kind: 'text', text: 'hello' }] };
  const fields = (r: { defects: { field: string }[] }) => r.defects.map(d => d.field);
  it('metadata, contextId, assignedTo and the error text have a limit', () => {
    expect(fields(validateTaskInput({ ...task, metadata: { a: 'x'.repeat(70_000) } }))).toEqual(['metadata']);
    expect(fields(validateTaskInput({ ...task, contextId: 'c'.repeat(513) }))).toEqual(['contextId']);
    expect(fields(validateTaskInput({ ...task, assignedTo: 'c'.repeat(5000) }))).toEqual(['assignedTo']);
    expect(fields(validateStatusInput({ status: 'failed', error: { code: 'E', message: 'x'.repeat(100_000) } }))).toEqual(['error.message']);
    expect(fields(validateStatusInput({ status: 'failed', error: { code: 'E'.repeat(5000), message: 'x' } }))).toEqual(['error.code']);
  });
  it('an ordinary task and an error with a stack trace are accepted', () => {
    expect(validateTaskInput({ ...task, metadata: { a: 'x'.repeat(10_000) }, contextId: 'c'.repeat(128) }).ok).toBe(true);
    expect(validateStatusInput({ status: 'failed', error: { code: 'E_TIMEOUT', message: 'at x\n'.repeat(1500) } }).ok).toBe(true);
  });
});

describe('a classic task', () => {
  const todo = { id: 't', order: 1, title: 'x', environment: 'agent' };
  const lists: Array<[string, (n: number) => object]> = [
    ['scope', n => ({ scope: many(n, { name: 'a', value: 'b', type: 'text' }) })], ['rules', n => ({ rules: many(n, 'r') })],
    ['technical_checks', n => ({ verification: { user_expects: '', technical_checks: many(n, 'c') } })],
    ['knowledge_packages', n => ({ resources: { knowledge_packages: many(n, 'k') } })],
    ['memory_keys', n => ({ resources: { memory_keys: many(n, 'k') } })],
    ['memory_prefixes', n => ({ resources: { memory_prefixes: many(n, 'k') } })], ['todos', n => ({ todos: many(n, todo) })],
  ];
  it.each(lists)('%s takes 200 and refuses more, on create and update', (name, body) => {
    expect(said(AgentTaskCreateSchema, { title: 'T', ...body(200) })).toBe('');
    expect(said(AgentTaskUpdateSchema, body(200))).toBe('');
    expect(said(AgentTaskCreateSchema, { title: 'T', ...body(201) })).toMatch(new RegExp(name));
    expect(said(AgentTaskUpdateSchema, body(201))).toMatch(new RegExp(name));
  });
  it('the details of an event are limited in size', () => {
    expect(said(AgentTaskEventSchema, { type: 'progress', message: 'm', details: { a: 'x'.repeat(70_000) } })).toMatch(/details.*64.?000/);
    expect(said(AgentTaskEventSchema, { type: 'progress', message: 'm', details: { a: 'x'.repeat(30_000) } })).toBe('');
  });
});

describe('an interactive payload', () => {
  const answers = (n: number) => ({ role: 'answers', answersFor: 'm1', answers: Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, { selected: ['a'] }])) });
  const questions = { role: 'questions', questions: [{ id: 'q', header: 'H', prompt: 'P', options: [{ id: 'a', label: 'A' }] }] };
  it('answers at most the 20 questions a set may hold', () => {
    expect(said(MessageSendSchema, { to: 'bob@n1', interactive: answers(21) })).toMatch(/interactive.*20/);
    expect(said(MessageSendSchema, { to: 'bob@n1', interactive: answers(20) })).toBe('');
  });
  it('a broadcast asks and never answers', () => {
    expect(said(BroadcastSendSchema, { to: ['bob@n1'], interactive: answers(1) })).toMatch(/interactive/);
    expect(said(BroadcastSendSchema, { to: ['bob@n1'], interactive: questions })).toBe('');
    expect(said(MessageSendSchema, { to: 'bob@n1', interactive: questions })).toBe('');
  });
});

describe('the addresses of an ODPS descriptor', () => {
  const FIELDS = ['documentationURL', 'contentSample', 'logoURL', 'useCases', 'dataHolder.URL', 'dataHolder.logoURL'];
  const at = (field: string, url: string): object => field === 'useCases' ? { useCases: [{ title: 'T', url }] }
    : field.startsWith('dataHolder.') ? { dataHolder: { legalName: 'Acme', [field.slice(11)]: url } } : { [field]: url };
  const manifest = (odps: object, tool: object = {}) => ({ version: 1, tools: [{
    name: 'find', action_id: 'ext:e:a', exchange: true, price: { morsels: 5 }, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    usageTerms: { derivatives: true, resale: false, attribution: true }, odps: { ...odps, sla: [{ dimension: 'uptime', objective: 99, unit: 'percent' }] }, ...tool,
  }] });
  const KEY = 'apps.shop.html.tools';
  const document = (odps: object) => JSON.stringify(offeringToOdps({
    offering: {
      offeringId: 'o', providerGhii: 'bob@n1', providerOwner: 'bob', kind: 'app-tool', ext: '', action: '', surface: null, title: 'T', description: 'D',
      unit: 'morsels', basePrice: 0, currency: null, plans: [], provenance: null, odps: { ...odps, sla: [{ dimension: 'uptime', objective: 99, unit: 'percent' }] },
      usageTerms: { derivatives: true, resale: false, attribution: true }, tags: [], state: 'listed', auto: true, createdAt: '', updatedAt: '',
    } as never, rakePercent: 0, baseUrl: 'https://n.example', nodeId: 'n1',
  }));

  it.each(FIELDS)('%s: another scheme is refused at the write, and never published', field => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x']) {
      expect(odpsWriteRefusal(KEY, manifest(at(field, url)), undefined)?.message).toMatch(/http/);
      expect(document(at(field, url))).not.toContain(url.split(':')[0] + ':');
    }
  });

  it.each(FIELDS)('%s: a web address is written and published', field => {
    for (const url of ['https://acme.example/a?b=c', 'http://acme.example/x', 'HTTPS://acme.example/x', 'http://localhost:8080/x']) {
      expect(odpsWriteRefusal(KEY, manifest(at(field, url)), undefined)).toBeNull();
      expect(document(at(field, url))).toContain(url);
    }
  });

  it('a listing stored before is still read, and its other fields can be written', () => {
    const odps = at('logoURL', 'ftp://acme.example/logo.png');
    expect(said(OdpsExtrasSchema, odps)).toBe('');
    expect(odpsWriteRefusal(KEY, manifest(odps, { price: { morsels: 9 } }), manifest(odps))).toBeNull();
  });
});
