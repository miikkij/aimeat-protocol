/**
 * @file test/unit/oldest-operator-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "The first operator" is the oldest operator account, whatever order the store returns
 *   the owners in. listOwners has no ORDER BY on either backend, and the operator fee account (the
 *   pacing pack's seller) was the first operator row the engine happened to return: a SQLite run with
 *   reverse_unordered_selects made the second operator the seller, and the operator buying a pack
 *   was refused as a self-purchase (e2e-test-money-guard, 2026-12-16).
 * @usage cd aimeat && pnpm exec vitest run test/unit/oldest-operator-account.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial.
 */
import { describe, it, expect } from 'vitest';
import { oldestOperatorAccount } from '../../src/utils/operator-account.js';
import { resolveOperatorFeeGhii } from '../../src/services/morsel/marketplace-fee.js';

const first = { name: 'alice', createdAt: '2026-01-01T00:00:00.000Z', roles: ['owner', 'operator'] };
const second = { name: 'bob', createdAt: '2026-03-01T00:00:00.000Z', roles: ['owner', 'operator'] };
const member = { name: 'carol', createdAt: '2025-12-01T00:00:00.000Z', roles: ['owner'] };

describe('oldestOperatorAccount', () => {
    it('answers the oldest operator in either order, and never a member who is older', () => {
        expect(oldestOperatorAccount([first, second, member])?.name).toBe('alice');
        expect(oldestOperatorAccount([member, second, first])?.name).toBe('alice');
    });

    it('breaks a tie on the time by name, and answers null with no operator', () => {
        const twin = { ...second, createdAt: first.createdAt, name: 'aaron' };
        expect(oldestOperatorAccount([first, twin])?.name).toBe('aaron');
        expect(oldestOperatorAccount([member])).toBeNull();
    });
});

describe('the operator fee account follows it', () => {
    it('is the oldest operator when the store returns the newest first', async () => {
        const storage = { listOwners: async () => [second, member, first] } as never;
        const ghii = await resolveOperatorFeeGhii(storage, { nodeId: `n-${Date.now()}` } as never);
        expect(ghii).toMatch(/^alice@n-/);
    });
});
