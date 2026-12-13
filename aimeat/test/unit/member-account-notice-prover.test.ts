/**
 * @file member-account-notice-prover.test.ts
 * @author change-prover
 * SPDX-License-Identifier: MIT
 * @description A closing this node's operator made on a member account, after the home had closed
 *   it, must stay when the home sends 'reactivated' (federation phase 2; apply-notice.ts applyAccountNotice:
 *   "Only a closing the home made is lifted by the home; one this node's operator made stays").
 *   Against in-memory SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-account-notice-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run on feafb6a20c); kept as the test of the fix.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { applyAccountNotice } from '../../src/services/federation/member-account/apply-notice.js';
import { FEDERATION_PROVIDER, memberAccountName } from '../../src/services/federation/member-account/lookup.js';
import { deactivateOwnerByOperator } from '../../src/services/owner/lifecycle.js';

const V_ID = 'aimeat-visit-prover-001';
const H_ID = 'aimeat-home-prover-001';
const HOME_GHII = `alice@${H_ID}`;

/** A member account on V for alice of H, as ensureMemberAccount leaves it. */
async function memberAccount(storage: Storage): Promise<string> {
    const name = memberAccountName(HOME_GHII);
    const at = new Date().toISOString();
    await storage.createOwner({ name, displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.updateOwner(name, { managedBy: `federation:${H_ID}` });
    await storage.createGHII({
        username: name, nodeId: V_ID, ghii: `${name}@${V_ID}`, displayName: 'alice', verificationLevel: 0,
        ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
        externalIdentities: { [FEDERATION_PROVIDER]: HOME_GHII },
    } as never);
    return name;
}

describe('member account notices', () => {
    it('a closing V\'s operator made after the home closed the account is not lifted by the home', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        const config = { nodeId: V_ID } as AimeatConfig;
        const name = await memberAccount(storage);
        const notice = (action: 'deactivated' | 'reactivated') => applyAccountNotice(storage, config, { ghii: HOME_GHII, action, homeNode: H_ID });

        await notice('deactivated');
        expect((await storage.getOwner(name))?.disabledBy).toBe(`federation:${H_ID}`);
        // V's operator closes the account too; the operator route and MCP tool answer ok.
        const own = await deactivateOwnerByOperator(storage, name, 'vop');
        expect(own.ok).toBe(true);
        const lifted = await notice('reactivated');
        expect(lifted.done, 'the home lifted a closing V\'s operator made').toBe('none');
        expect((await storage.getOwner(name))?.disabledAt, 'the member account is still closed').toBeTruthy();
    });
});
