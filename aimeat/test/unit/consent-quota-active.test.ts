/**
 * @file test/unit/consent-quota-active.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ceiling of CONSENT_QUOTA counts the consents in force. A revoked consent grants
 *   nothing and nothing deletes its row, so counting every row refused a person who had withdrawn
 *   many consents while the Data Wallet showed only the active ones (security review M3, decision 3).
 * @usage cd aimeat && pnpm exec vitest run test/unit/consent-quota-active.test.ts
 * @version-history
 *   2026-12-25 — The person who gives the consents has an account; no case changed.
 *   2026-12-13 — Initial (security review M3, decision 3).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import { CONSENT_QUOTA, grantConsent, revokeConsent } from '../../src/services/consent/write.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'consent-quota-node';
const GHII = `alice@${NODE}`;

describe('the consent ceiling counts the consents in force', () => {
    let storage: SqliteStorage;
    const config = { nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig;
    const caller = { ownerGaii: GHII, scopes: [], roles: ['owner'] };
    const ask = (i: number) => ({ recipient: `bob@${NODE}`, dataPattern: `notes.${i}`, purpose: 'test', scope: 'local' as const });

    beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });

    it('a person who granted and withdrew the ceiling\'s number of consents can grant a new one', async () => {
        for (let i = 0; i < CONSENT_QUOTA; i++) {
            const g = await grantConsent({ storage, config }, caller, ask(i));
            expect(g.ok).toBe(true);
            if (!g.ok) return;
            const r = await revokeConsent({ storage, config }, caller, g.value.id);
            expect(r.ok).toBe(true);
        }
        const next = await grantConsent({ storage, config }, caller, ask(CONSENT_QUOTA));
        expect(next.ok ? 'granted' : `${next.status} ${next.code}`).toBe('granted');
    });

    it('USE KEPT: the ceiling still refuses a consent past the number in force', async () => {
        for (let i = 0; i < CONSENT_QUOTA; i++) {
            const g = await grantConsent({ storage, config }, caller, ask(i));
            expect(g.ok).toBe(true);
        }
        const past = await grantConsent({ storage, config }, caller, ask(CONSENT_QUOTA));
        expect(past.ok ? 'granted' : `${past.status} ${past.code}`).toBe('413 QUOTA_EXCEEDED');
    });
});
