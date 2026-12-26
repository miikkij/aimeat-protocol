/**
 * @file test/unit/capability-redaction.test.ts
 * @description The redaction rules of a capability's call log (services/capabilities/internal/redaction.ts).
 *   A rule is a dotted path the capability's owner writes, and it is applied to another person's
 *   input inside the node's process. The walk follows own properties only, so a path such as
 *   `__proto__.x` never reaches an object every other object inherits from; create and update take a
 *   list of at most 50 strings; a stored value of another shape is ignored.
 * @usage pnpm exec vitest run test/unit/capability-redaction.test.ts
 * @version-history
 *   v1.0.1, 2026-12-25, The setup makes alice's account; no assertion changed.
 *   v1.0.0, 2026-12-22, Initial (F-139e704883).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createCapability, updateCapability, recordCapabilityInvocation } from '../../src/services/capabilities/record.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CapabilityRecord } from '../../src/storage/interface.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = { gaii: `alice@${NODE}`, isOperator: false };
const BOB = `bob@${NODE}`;
const PROBE = 'aimeatRedactionProbe';
const config = { nodeId: NODE, capabilityPublishing: 'open', capabilityWebhooks: 'disabled', capabilityWebhookDomainAllowlist: [] } as unknown as AimeatConfig;

let storage: SqliteStorage;

beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    await standingAccount(storage, 'alice');
    // An inherited property of this test's own, so a walk that follows the prototype writes here and
    // never over a method the test process needs.
    Object.defineProperty(Object.prototype, PROBE, { value: 'intact', configurable: true, writable: true, enumerable: false });
});
afterEach(() => { delete (Object.prototype as unknown as Record<string, unknown>)[PROBE]; });

/** One capability of alice's, with `redactedFields` put straight in storage: the row an older node holds. */
async function rowWith(redactedFields: unknown): Promise<CapabilityRecord> {
    const made = await createCapability({ storage, config }, ALICE, { name: 'Rates', summary: 'reads rates', status: 'active' });
    if (!made.ok) throw new Error(made.code);
    return await storage.updateCapability(made.value.id, { redactedFields } as Partial<CapabilityRecord>) as CapabilityRecord;
}

async function loggedInput(cap: CapabilityRecord, input: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    await recordCapabilityInvocation({ storage }, cap, BOB, input, { ok: true, durationMs: 1 });
    const { logs } = await storage.listCapabilityLogs(cap.id, {});
    return logs[0]?.input as Record<string, unknown> | undefined;
}

describe('a redaction path follows own properties only', () => {
    it.each([
        ['__proto__', `__proto__.${PROBE}`],
        ['constructor.prototype', `constructor.prototype.${PROBE}`],
        ['a prototype below a field', `body.__proto__.${PROBE}`],
    ])('a stored path through %s changes nothing outside the logged input', async (_name, path) => {
        const cap = await rowWith([path]);
        const logged = await loggedInput(cap, { body: { a: 1 }, b: 2 });
        expect(({} as Record<string, unknown>)[PROBE]).toBe('intact');
        expect(logged).toEqual({ body: { a: 1 }, b: 2 });
    });

    it('a single inherited name adds no field to the log', async () => {
        const logged = await loggedInput(await rowWith(['toString', 'hasOwnProperty']), { b: 2 });
        expect(logged).toEqual({ b: 2 });
    });

    it('a stored value that is no list of strings is ignored, and the call is still logged', async () => {
        expect(await loggedInput(await rowWith([7, null, { a: 1 }, 'secret']), { secret: 'x', b: 2 })).toEqual({ secret: '[REDACTED]', b: 2 });
        expect(await loggedInput(await rowWith({ a: 1 }), { secret: 'x' })).toEqual({ secret: 'x' });
    });

    it('still blanks a field, a nested field, an own field named constructor, and everything for *', async () => {
        const logged = await loggedInput(await rowWith(['token', 'body.address.street', 'constructor', 'absent.x']),
            { token: 't', body: { address: { street: 's', city: 'c' } }, constructor: 'own', b: 2 });
        expect(logged).toEqual({ token: '[REDACTED]', body: { address: { street: '[REDACTED]', city: 'c' } }, constructor: '[REDACTED]', b: 2 });
        const all = await loggedInput(await rowWith(['*']), { token: 't' });
        expect(all?._redacted).toBe(true);
        expect(all?.token).toBeUndefined();
    });
});

describe('create and update take a list of at most 50 strings', () => {
    const bad: Array<[string, unknown]> = [
        ['a string', 'token'], ['an object', { a: 1 }], ['a number in the list', ['a', 7]], ['an empty string', ['']],
        ['51 entries', Array.from({ length: 51 }, (_v, i) => `f${i}`)], ['an entry over 200 characters', ['x'.repeat(201)]],
    ];
    it.each(bad)('refuses %s at create and at update, and stores nothing', async (_name, redactedFields) => {
        const create = await createCapability({ storage, config }, ALICE, { name: 'Bad', summary: 's', redactedFields: redactedFields as string[] });
        expect(create).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
        expect((await storage.listCapabilities({ search: 'Bad' })).total).toBe(0);
        const cap = await rowWith(['token']);
        const update = await updateCapability({ storage, config }, ALICE, cap.id, { redactedFields });
        expect(update).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
        expect((await storage.getCapability(cap.id))?.redactedFields).toEqual(['token']);
    });

    it('takes 50 entries, and a whole record sent back with an older long list', async () => {
        const fifty = Array.from({ length: 50 }, (_v, i) => `f${i}`);
        const made = await createCapability({ storage, config }, ALICE, { name: 'Good', summary: 's', redactedFields: fifty });
        expect(made.ok && made.value.redactedFields).toEqual(fifty);
        const older = await rowWith(Array.from({ length: 60 }, (_v, i) => `f${i}`));
        const sentBack = await updateCapability({ storage, config }, ALICE, older.id, { ...older, summary: 'renamed' });
        expect(sentBack.ok && sentBack.value.summary).toBe('renamed');
        expect(sentBack.ok && sentBack.value.redactedFields).toHaveLength(60);
    });
});
