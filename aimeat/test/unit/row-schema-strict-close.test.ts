/**
 * @file test/unit/row-schema-strict-close.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A row space whose schema says additionalProperties: true under a strict lock (every
 *   workspace lock is strict, services/workspace/provision.ts). The refusal lists every refused and
 *   every missing field of every row, says once why additionalProperties: true does not apply, and
 *   names only what the writer's tools offer (aimeat_workspace_update `schemas`), never a lock mode.
 *   The memory write path has said so since 2026-12-13 (schema-validator.ts explainStrictClose); the
 *   row path listed the fields with no reason (Tuki T-0004, 13.12.2026).
 * @usage cd aimeat && pnpm exec vitest run test/unit/row-schema-strict-close.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { lockedRowSchema, checkRowBodies } from '../../src/services/workspace-rows/row-schema.js';

const SCHEMA = {
    type: 'object', additionalProperties: true, required: ['nimi'],
    properties: { nimi: { type: 'string' }, rooli: { type: 'string' } },
};

const storageWith = (schemaMode: 'strict' | 'open'): Storage => ({
    getSchema: async (keyPattern: string) => ({ keyPattern, applyTo: 'prefix', schemaJson: SCHEMA, schemaMode, lockedBy: 'alice@node', setAt: '', updatedAt: '' }),
}) as unknown as Storage;

function refusal(fn: () => void): { message: string; details: any } {
    try { fn(); } catch (err) { return { message: (err as Error).message, details: (err as { details?: unknown }).details }; }
    throw new Error('expected a refusal');
}

describe('a strict lock over an open row schema', () => {
    it('lists every refused and missing field, says once why, and names only the tool that changes the schema', async () => {
        const schema = (await lockedRowSchema(storageWith('strict'), 'o1', 'ws-1', 'open.jasen'))!;
        const r = refusal(() => checkRowBodies(schema, 'jasen', [
            { nimi: 'Alice', sahkoposti: 'a@example.test', liittyi: '2026-12-13' },
            { rooli: 'jäsen', puhelin: '0401' },
        ]));
        for (const field of ['/sahkoposti', '/liittyi', '/puhelin', '/nimi']) expect(r.message).toContain(field);
        expect(r.message).toMatch(/additionalProperties: true/);
        expect(r.message).toMatch(/strict/);
        expect(r.message).toContain('aimeat_workspace_update `schemas`');
        expect(r.message).not.toMatch(/schemaMode/);
        expect(r.message.match(/additionalProperties: true/g)).toHaveLength(1);
    });

    it('an open lock lets the extra fields through and refuses only the missing one, with no strict-lock sentence', async () => {
        const schema = (await lockedRowSchema(storageWith('open'), 'o1', 'ws-1', 'open.jasen'))!;
        expect(() => checkRowBodies(schema, 'jasen', [{ nimi: 'Alice', sahkoposti: 'a@example.test' }])).not.toThrow();
        const r = refusal(() => checkRowBodies(schema, 'jasen', [{ rooli: 'jäsen' }]));
        expect(r.message).toContain('/nimi');
        expect(r.message).not.toMatch(/strict/);
    });
});
