/**
 * @file test/unit/toll-morsels-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package's `sharing.morsel_price` and a capability's `cost.morsels` are
 *   `toll_morsels` (ruling decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll). The
 *   new name is taken as it is. The old name, alone or beside the new one, is 400 MORSEL_PRICE_REMOVED
 *   on every write. A row stored with the old name reads under the new one, in the write services and
 *   in the SQLite provider.
 * @usage cd aimeat && pnpm exec vitest run test/unit/toll-morsels-names.test.ts
 * @version-history
 *   v2.0.0 — 2026-12-28 — Node 5.0.0 refuses the old names; the tests of the 4.x answers (stored under
 *     the new name, counted, TOLL_MORSELS_MISMATCH) went with the code they tested.
 *   v1.0.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.0.0 — 2026-10-13 — Initial (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { checkCapabilityCost, checkKnowledgeSharing, presentKnowledgeManifest } from '../../src/services/morsel/toll-morsels-names.js';
import { tollNameOnRead } from '../../src/utils/toll-name.js';
import { legacyPacingWriteRefusal } from '../../src/services/morsel/legacy-pacing-write.js';
import { validateManifest } from '../../src/services/knowledge-record/manifest-validator.js';
import { createCapability, updateCapability } from '../../src/services/capabilities/record.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CapabilityRecord } from '../../src/storage/interface.js';

const MANIFEST = {
    type: 'knowledge-package', name: 'Pacing names', version: '1.0.0', author: 'alice',
    content_type: 'document', tags: [], synthesis: { level: 'original', description: 'test' },
    entries: [{ key: 'packages/p/one', title: 'One', visibility: 'private' }],
};
const SHARING = { catalog_listed: false, allow_clone: false };

describe('a knowledge package sharing.toll_morsels', () => {
    it('takes the new name', () => {
        expect(checkKnowledgeSharing({ ...SHARING, toll_morsels: 0 })).toBeNull();
    });

    it('refuses the old name, alone or beside the new one, and names the new one', () => {
        for (const sharing of [{ morsel_price: 0 }, { toll_morsels: 0, morsel_price: 0 }, { toll_morsels: 0, morsel_price: 3 }]) {
            const refused = checkKnowledgeSharing({ ...SHARING, ...sharing });
            expect(refused).toMatchObject({ ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED' });
            expect(refused?.message).toContain('sharing.toll_morsels');
        }
    });

    it('refuses an amount that is not a number of at least 0', () => {
        for (const toll_morsels of ['x', -1, Number.NaN]) {
            expect(checkKnowledgeSharing({ ...SHARING, toll_morsels })?.code).toBe('INVALID_INPUT');
        }
    });

    it('the manifest schema reads a stored manifest under either name, and refuses a sharing block with neither', () => {
        expect(validateManifest({ ...MANIFEST, sharing: { ...SHARING, toll_morsels: 0 } })).toBe(true);
        expect(validateManifest({ ...MANIFEST, sharing: { ...SHARING, morsel_price: 0 } })).toBe(true);
        expect(validateManifest({ ...MANIFEST, sharing: SHARING })).toBe(false);
    });

    it('a stored manifest with the old name is shown with toll_morsels', () => {
        const shown = presentKnowledgeManifest({ ...MANIFEST, sharing: { catalog_listed: true, allow_clone: true, morsel_price: 0 } });
        expect(shown.sharing).toEqual({ catalog_listed: true, allow_clone: true, toll_morsels: 0 });
    });

    it('the generic memory write of a manifest refuses the old name; another key of the package is not read for it', () => {
        expect(legacyPacingWriteRefusal('packages/abc/manifest', { ...MANIFEST, sharing: { ...SHARING, morsel_price: 0 } })?.code).toBe('MORSEL_PRICE_REMOVED');
        expect(legacyPacingWriteRefusal('packages/abc/manifest', { ...MANIFEST, sharing: { ...SHARING, toll_morsels: 0 } })).toBeNull();
        expect(legacyPacingWriteRefusal('packages/abc/entry', { sharing: { morsel_price: 0 } })).toBeNull();
    });
});

describe('a capability cost.toll_morsels', () => {
    const config = { nodeId: 'aimeat-toll-test', capabilityPublishing: 'open', capabilityWebhooks: 'disabled', capabilityWebhookDomainAllowlist: [] } as unknown as AimeatConfig;
    const owner = { gaii: 'alice@aimeat-toll-test', isOperator: false };
    let storage: SqliteStorage;
    beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });

    it('stores the new name as it is, on create and on update', async () => {
        const out = await createCapability({ storage, config }, owner, { name: 'New', summary: 's', cost: { toll_morsels: 3 } });
        expect(out.ok && out.value.cost).toEqual({ toll_morsels: 3 });
        if (!out.ok) return;
        const updated = await updateCapability({ storage, config }, owner, out.value.id, { cost: { toll_morsels: 6 } });
        expect(updated.ok && updated.value.cost).toEqual({ toll_morsels: 6 });
    });

    it('refuses the old name on create and on update, and the stored cost stays', async () => {
        for (const cost of [{ morsels: 4 }, { toll_morsels: 4, morsels: 4 }]) {
            const created = await createCapability({ storage, config }, owner, { name: 'Old', summary: 's', cost });
            expect(created.ok ? null : created.code).toBe('MORSEL_PRICE_REMOVED');
        }
        const seeded = await createCapability({ storage, config }, owner, { name: 'Seed', summary: 's', cost: { toll_morsels: 2 } });
        if (!seeded.ok) throw new Error('seed refused');
        const updated = await updateCapability({ storage, config }, owner, seeded.value.id, { cost: { morsels: 6 } });
        expect(updated.ok ? null : updated.code).toBe('MORSEL_PRICE_REMOVED');
        expect((await storage.getCapability(seeded.value.id))?.cost).toEqual({ toll_morsels: 2 });
    });

    it('a capability with no cost is not refused', () => {
        expect(checkCapabilityCost(null)).toBeNull();
        expect(checkCapabilityCost(undefined)).toBeNull();
    });

    it('a row stored with cost.morsels before 4.0.0 reads as cost.toll_morsels', async () => {
        const seeded = await createCapability({ storage, config }, owner, { name: 'Legacy row', summary: 's' });
        if (!seeded.ok) throw new Error('seed refused');
        // The provider writes what it is given: this is the shape a 3.x node stored.
        await storage.updateCapability(seeded.value.id, { cost: { morsels: 7, perUnit: 'call' } } as unknown as Partial<CapabilityRecord>);
        expect((await storage.getCapability(seeded.value.id))?.cost).toEqual({ toll_morsels: 7, perUnit: 'call' });
    });

    it('a capability stored before 4.0.0 can be read and sent back whole with one field changed', async () => {
        const seeded = await createCapability({ storage, config }, owner, { name: 'Legacy form', summary: 's' });
        if (!seeded.ok) throw new Error('seed refused');
        await storage.updateCapability(seeded.value.id, { cost: { morsels: 7 } } as unknown as Partial<CapabilityRecord>);
        const read = await storage.getCapability(seeded.value.id);
        const saved = await updateCapability({ storage, config }, owner, seeded.value.id, { ...read, summary: 'changed' } as Parameters<typeof updateCapability>[3]);
        expect(saved.ok ? [saved.value.summary, saved.value.cost] : saved.code).toEqual(['changed', { toll_morsels: 7 }]);
    });
});

describe('tollNameOnRead', () => {
    it('renames the old key, keeps the new one when both are there, and leaves anything else alone', () => {
        expect(tollNameOnRead({ morsels: 2 }, 'morsels')).toEqual({ toll_morsels: 2 });
        expect(tollNameOnRead({ morsels: 2, toll_morsels: 5 }, 'morsels')).toEqual({ toll_morsels: 5 });
        expect(tollNameOnRead({ toll_morsels: 5 }, 'morsels')).toEqual({ toll_morsels: 5 });
        expect(tollNameOnRead(null, 'morsels')).toBeNull();
    });
});
