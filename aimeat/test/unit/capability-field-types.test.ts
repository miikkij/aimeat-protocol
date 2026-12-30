/**
 * @file test/unit/capability-field-types.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A capability write with a field of another type (security review portion 98). A create
 *   whose field was an object failed in the storage or in the refusal's own text, and the caller got a
 *   500 with no field named. createCapability and updateCapability answer 400 INVALID_INPUT with the
 *   field's name, for REST and MCP alike.
 *
 *   Uses kept: a create with only a name and a summary, null for a field left out, a full record sent
 *   back on update, a stored value of an older type sent back unchanged, and text of any script.
 * @usage cd aimeat && pnpm exec vitest run test/unit/capability-field-types.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createCapability, updateCapability } from '../../src/services/capabilities/record.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CapabilityRecord } from '../../src/storage/interface.js';

const NODE = 'aimeat-local-001-dev';
const OWNER = `alice@${NODE}`;
const WORDS = '我能吞下玻璃而不傷身體 مرحبا بالعالم 👩‍👩‍👧‍👦 𠜎';
const config = { nodeId: NODE, capabilityPublishing: 'open', capabilityWebhooks: 'enabled', capabilityWebhookDomainAllowlist: [] } as unknown as AimeatConfig;
const alice = { gaii: OWNER, isOperator: false };
/** A JSON object with no text form: String() and a template throw on it. */
const NO_TEXT = { toString: 1, valueOf: 1 };

let storage: SqliteStorage;
beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, OWNER); });

const create = (fields: Record<string, unknown>) =>
  createCapability({ storage, config }, alice, { name: 'Tally', summary: 'counts', ...fields } as Parameters<typeof createCapability>[2]);
const update = (id: string, patch: Record<string, unknown>) => updateCapability({ storage, config }, alice, id, patch);
const made = async (fields: Record<string, unknown> = {}): Promise<CapabilityRecord> => {
  const r = await create(fields);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value;
};
const refused = (field: string) => ({ ok: false, status: 400, code: 'INVALID_INPUT', message: expect.stringContaining(field) });

const TEXT_FIELDS = ['name', 'summary', 'status', 'authRequired', 'usage', 'whenToUse', 'whenNotToUse'];
const WRONG: Array<[string, unknown[]]> = [
  ...[...TEXT_FIELDS, 'visibility', 'webhookUrl'].map((f): [string, unknown[]] => [f, [NO_TEXT, { a: 1 }, ['a'], 5, true]]),
  ['callable', [NO_TEXT, 'yes', 1, []]],
  ['inputSchema', [5, 'word', [1], true]],
  ['outputSchema', [5, 'word', [1], true]],
  ['cost', [5, 'word', [1], true]],
  ['exports', [NO_TEXT, 5, 'word', true]],
  ['examples', [NO_TEXT, 5, 'word', true]],
  ['dependencies', [NO_TEXT, 5, 'word', true]],
  ['trustRequired', [NO_TEXT, 'word', [1], true]],
  ['tags', [NO_TEXT, 5, 'word', [NO_TEXT], [5], [null]]],
  ['redactedFields', [NO_TEXT, 5, 'word', [NO_TEXT]]],
];

describe('a capability field of another type', () => {
  it.each([['id', [NO_TEXT, { a: 1 }, ['a'], 5, true]] as [string, unknown[]], ...WRONG])('%s at create is refused by name and stores nothing', async (field, values) => {
    for (const value of values) expect(await create({ [field]: value }), JSON.stringify(value)).toEqual(refused(field));
    expect((await storage.listCapabilities({ limit: 10, offset: 0 } as Parameters<typeof storage.listCapabilities>[0])).total).toBe(0);
  });

  it.each([...WRONG, ['deprecationMessage', [NO_TEXT, 5, ['a']]], ['replacedBy', [NO_TEXT, 5, ['a']]]] as Array<[string, unknown[]]>)('%s at update is refused by name and changes nothing', async (field, values) => {
    const cap = await made();
    for (const value of values) expect(await update(cap.id, { [field]: value }), JSON.stringify(value)).toEqual(refused(field));
    expect(await storage.getCapability(cap.id)).toEqual(cap);
  });

  it('null at update for a field that always has a value is refused by name', async () => {
    const cap = await made();
    for (const field of [...TEXT_FIELDS, 'callable', 'examples', 'dependencies', 'tags']) expect(await update(cap.id, { [field]: null }), field).toEqual(refused(field));
  });

  it('a source with other types is refused or read as no source, and never throws', async () => {
    for (const source of [{ type: NO_TEXT }, { type: 'action', ref: NO_TEXT }, { type: ['manual'] }]) expect(await create({ source })).toEqual(refused('source'));
    for (const source of [NO_TEXT, 5, null, { type: 'manual', ref: NO_TEXT, version: NO_TEXT }]) {
      expect(await create({ source })).toMatchObject({ ok: true, value: { source: { type: 'manual', ref: 'manual', version: '1.0.0' } } });
    }
  });
});

describe('the uses that stay', () => {
  it('a name and a summary are enough, and null is a field left out', async () => {
    const bare = await made();
    expect(bare).toMatchObject({ name: 'Tally', summary: 'counts', visibility: 'private', status: 'draft', callable: false, tags: [], examples: [] });
    const nulls = Object.fromEntries(WRONG.filter(([f]) => f !== 'name').map(([f]) => [f, null]));
    expect(await made({ id: null, ...nulls })).toMatchObject({ summary: '', visibility: 'private', status: 'draft', callable: false, tags: [], cost: null });
  });

  it('every field is stored as sent, in any script, and the whole record can be sent back', async () => {
    const full = {
      id: 'tally-1', name: WORDS, summary: WORDS, visibility: 'public', status: 'active', authRequired: 'registered', callable: true,
      inputSchema: { type: 'object', properties: { toString: { type: 'string' } } }, outputSchema: { type: 'object' },
      exports: [{ name: 'sum', description: WORDS, inputSchema: {}, outputSchema: {}, example: null }], usage: WORDS, whenToUse: WORDS, whenNotToUse: WORDS,
      examples: [{ description: WORDS, input: {}, output: {} }], dependencies: [{ type: 'sdk', id: 'x', required: true, minVersion: null }],
      cost: { toll_morsels: 2, perUnit: 'call' }, trustRequired: 0.5, redactedFields: ['key'], tags: ['ledger', WORDS], webhookUrl: 'https://hooks.example.test/a',
    };
    const cap = await made(full);
    expect(cap).toMatchObject(full);
    const back = await update(cap.id, { ...cap, name: 'Tally two' });
    expect(back).toMatchObject({ ok: true, value: { ...full, name: 'Tally two' } });
    expect(await update(cap.id, { deprecationMessage: null, replacedBy: null, exports: null, cost: null, inputSchema: null, trustRequired: null, webhookUrl: null }))
      .toMatchObject({ ok: true, value: { exports: null, cost: null, inputSchema: null, trustRequired: null, webhookUrl: null } });
  });

  it('a record stored earlier with other types still takes a change when it is sent back whole', async () => {
    const cap = await made();
    await storage.updateCapability(cap.id, { tags: [5, { a: 1 }] as unknown as string[], examples: { a: 1 } as unknown as CapabilityRecord['examples'] });
    const stored = (await storage.getCapability(cap.id))!;
    expect(await update(cap.id, { ...stored, summary: WORDS })).toMatchObject({ ok: true, value: { summary: WORDS, tags: [5, { a: 1 }] } });
  });
});
