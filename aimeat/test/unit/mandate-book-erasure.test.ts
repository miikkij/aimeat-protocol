/**
 * @file test/unit/mandate-book-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure removes the account's mandate book (services/mandate/book.ts, the
 *   record `book.<ghii>` under the reserved namespace `sys:mandate`). Until 2026-12-15 the erasure left
 *   it: the account's mandates and the mandates other people's agents showed it, with their names and
 *   texts, stayed after the person was gone (security review, the u003 open item of F-40a1ffcb0c).
 *   - the erased account's book is gone, and one written during the erasure is swept after it;
 *   - use kept: another account's book is untouched, and an account with no book is erased as before.
 *   The signed mandates stay (a statement the node signed is never removed); that they then answer
 *   not in force is test/unit/mandate-trust.test.ts, "a mandate whose issuing account is gone".
 * @usage cd aimeat && pnpm exec vitest run test/unit/mandate-book-erasure.test.ts
 * @version-history
 *   2026-12-15 — Initial (security review, mandates).
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { updateBook } from '../../src/services/mandate/book.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';

requirePostgresWhenAsked('mandate-book-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;
const book = (s: Storage, ghii: string) => s.getMemory('sys:mandate', `book.${ghii}`);

/** A book with one mandate of its own and one shown to it by another account's agent. */
async function fill(s: Storage, ghii: string, agent: string): Promise<void> {
    const at = now();
    await updateBook(s, ghii, (b) => ({
        ...b,
        mandates: [{ id: `att-${ghii}`, state: 'signed', agent, what: 'Buy supplies.', permissions: [], inNameOf: { kind: 'person', name: ghii },
            limit: null, validFrom: at, validUntil: new Date(Date.now() + 86_400_000).toISOString(), createdAt: at, shown: 0, checked: 0 }],
        received: [{ id: 'rcv-1', at, from: `seller#carol@${NODE}`, to: agent, mandateId: 'att-x', url: 'https://x.test/v1/mandates/att-x', node: NODE,
            agent: `seller#carol@${NODE}`, inNameOf: { kind: 'company', name: 'Carol Ltd' }, what: 'Sell parts.', limit: null,
            validUntil: at, state: 'in_force', genuine: true, presenterMatches: true, via: 'check' }],
    }));
}

/** The storage with one call replaced for the length of `run`. */
async function withCall<T>(s: Storage, method: keyof Storage & string, impl: (real: (...a: unknown[]) => Promise<unknown>, ...a: unknown[]) => Promise<unknown>, run: () => Promise<T>): Promise<T> {
    const real = (s[method] as unknown as (...a: unknown[]) => Promise<unknown>).bind(s);
    (s as unknown as Record<string, unknown>)[method] = (...a: unknown[]) => impl(real, ...a);
    try { return await run(); } finally { delete (s as unknown as Record<string, unknown>)[method]; }
}

describe.each(names)('%s', (backend) => {
    it('the erased account\'s mandate book is gone, and another account\'s book is untouched', async () => {
        const s = storageOf(backend);
        const p = await people(s);
        await fill(s, p.aliceGhii, p.star);
        await fill(s, p.bobGhii, `buyer#${p.bobGhii}`);
        await eraseOwner(s, NODE, p.alice, config);
        expect(await book(s, p.aliceGhii), 'the erased account\'s book').toBeNull();
        const bobs = (await book(s, p.bobGhii))?.value as { mandates: unknown[]; received: unknown[] } | undefined;
        expect({ mandates: bobs?.mandates.length, received: bobs?.received.length }).toEqual({ mandates: 1, received: 1 });
    });

    it('a book written while the erasure runs is swept after it', async () => {
        const s = storageOf(backend);
        const p = await people(s);
        await withCall(s, 'deleteOwner', async (real, ...a) => {
            const out = await real(...a);
            // Another account's agent shows a mandate to alice's agent as the cascade ends.
            await fill(s, p.aliceGhii, p.star);
            return out;
        }, () => eraseOwner(s, NODE, p.alice, config));
        expect(await book(s, p.aliceGhii)).toBeNull();
    });

    it('use kept: an account with no book is erased as before', async () => {
        const s = storageOf(backend);
        const p = await people(s);
        const out = await eraseOwner(s, NODE, p.alice, config);
        expect(out.nameReservedFor, 'no step failed').toBeUndefined();
        expect(await s.getOwner(p.alice)).toBeNull();
        expect(await book(s, p.aliceGhii)).toBeNull();
    });
});
