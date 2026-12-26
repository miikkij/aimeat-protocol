/**
 * @file test/unit/package-author-quota.test.ts
 * @description The author quota asked for several new package groups at once, as the set composer asks
 *   before it writes anything (package-compose-set.ts; secaudit 2026-10-10, I20). One group at a time it
 *   answers as it always has.
 * @usage pnpm exec vitest run test/unit/package-author-quota.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-25 — The storage double answers that the author's account is there; no assertion changed.
 *   v1.0.0 — 2026-10-10 — Initial.
 *   v1.1.0 — 2026-12-03 — An import of a new version of one's own group at the ceiling (Q1).
 */
import { describe, it, expect } from 'vitest';
import { standingAccountReads } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, PackageRecord } from '../../src/storage/interface.js';
import { checkAuthorQuota } from '../../src/services/packages/compose/package-create.js';
import { importParsedPackage } from '../../src/services/packages/compose/package-import.js';
import type { ParsedPackage } from '../../src/services/packages/compose/package-zip.js';

const deps = (held: number) => ({
    config: { packageMaxPerAuthor: 10 } as unknown as AimeatConfig,
    storage: { countPackageGroups: async () => held } as unknown as Storage,
});

describe('checkAuthorQuota', () => {
    it('one new group: refused only when the author already holds the maximum', async () => {
        expect(await checkAuthorQuota(deps(9), 'alice')).toBeNull();
        expect(await checkAuthorQuota(deps(10), 'alice')).toMatchObject({ ok: false, code: 'QUOTA_EXCEEDED' });
    });

    it('several new groups: refused when they do not all fit, before the first is written', async () => {
        expect(await checkAuthorQuota(deps(7), 'alice', 3)).toBeNull();
        expect(await checkAuthorQuota(deps(8), 'alice', 3)).toMatchObject({ ok: false, code: 'QUOTA_EXCEEDED' });
    });
});

describe('importParsedPackage and the quota', () => {
    /** An author at the ceiling (10 of 10) who already holds the group `crm::alice`. */
    const atCeiling = () => {
        const written: PackageRecord[] = [];
        const own = { packageGroupId: 'crm::alice', author: 'alice', version: 'v2026-12-01-1200' } as PackageRecord;
        const storage = {
            ...standingAccountReads,
            countPackageGroups: async () => 10,
            listVersions: async (groupId: string) => groupId === 'crm::alice'
                ? { versions: [own], total: 1 } : { versions: [], total: 0 },
            getGHIIByOwner: async () => null,
            createPackage: async (r: PackageRecord) => { written.push(r); return r; },
        } as unknown as Storage;
        const config = { packageMaxPerAuthor: 10, packageMaxComponents: 20, nodeId: 'n1' } as unknown as AimeatConfig;
        return { deps: { storage, config }, written };
    };
    const parsed = (name: string) => ({
        name, components: [{ id: 'crm', type: 'app', content: '<html></html>' }],
    }) as unknown as ParsedPackage;

    it('a new version of the author\'s own group is not a new group, so the ceiling does not refuse it (Q1)', async () => {
        const { deps: d, written } = atCeiling();
        const out = await importParsedPackage(d, { owner: 'alice' }, { parsed: parsed('crm'), via: 'zip' });
        expect(out.ok).toBe(true);
        expect(written[0]?.packageGroupId).toBe('crm::alice');
    });

    it('a new group at the ceiling is still refused', async () => {
        const { deps: d, written } = atCeiling();
        const out = await importParsedPackage(d, { owner: 'alice' }, { parsed: parsed('sales'), via: 'zip' });
        expect(out).toMatchObject({ ok: false, code: 'QUOTA_EXCEEDED' });
        expect(written).toHaveLength(0);
    });
});
