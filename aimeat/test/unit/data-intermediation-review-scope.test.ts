/**
 * @file test/unit/data-intermediation-review-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose review decides a data intermediation finding (services/data-intermediation/internal/findings.ts
 *   reviewApplies; security audit 2026-12, F-2c6d517517), against SqliteStorage(':memory:') with the
 *   compliance documents written as the route writes them. An organism's creator or admin writes the
 *   organism's `intermediation` document; a review there used to decide any finding id it named, so a
 *   node-wide finding and other accounts' findings read as reviewed by a person, with that manager's
 *   note and name, in the node's report and in every owner's slice. Now an organism's review decides
 *   the finding about that organism and a finding about the account that wrote it; the node's review
 *   decides every finding and wins over an organism's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/data-intermediation-review-scope.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (security audit 2026-12, F-2c6d517517).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { buildFindings, gatherFacts } from '../../src/services/data-intermediation/internal/findings.js';
import type { IntermediationItem } from '../../src/services/compliance-record/docs-schemas.js';

const N = 'test-node';
const review = (id: string, note: string): IntermediationItem => ({ id, type: 'review', decision: 'dismissed', note } as IntermediationItem);

describe('whose intermediation review counts (F-2c6d517517)', () => {
    let storage: SqliteStorage;
    const config = () => ({ ...loadConfig().config, nodeId: N });
    const deps = () => ({ storage, config: config() });
    beforeEach(() => { storage = new SqliteStorage(':memory:'); });
    afterEach(() => { storage.close(); });

    /** Mallory manages organism o-mal and writes its intermediation document, as the route stamps it. */
    const malloryWrites = (items: IntermediationItem[]) =>
        writeDoc(storage, N, 'intermediation', { kind: 'organism', organismId: 'o-mal' }, { items }, 'mallory');

    it('an organism\'s review does not decide a node-wide finding or another account\'s', async () => {
        await malloryWrites([
            review('data_offering_public', 'not ours'),
            review('notification_missing', 'not needed'),
            review('open_organism_with_data:o-other', 'fine'),
            review('person_party_contact:alice', 'kept elsewhere'),
        ]);
        const facts = await gatherFacts(deps());
        expect([...facts.reviews.keys()]).toEqual([]);
        const offering = buildFindings(facts).find(f => f.id === 'data_offering_public')!;
        expect(offering.source).toBe('proposed');
        expect(offering.review).toBeUndefined();
        // Nor in alice's own slice.
        const slice = buildFindings(await gatherFacts(deps(), { owner: 'alice' }));
        expect(JSON.stringify(slice)).not.toContain('mallory');
    });

    it('use kept: an organism\'s review decides the finding about that organism', async () => {
        await malloryWrites([review('open_organism_with_data:o-mal', 'members are vetted')]);
        const facts = await gatherFacts(deps());
        const found = buildFindings({ ...facts, openOrganisms: [{ id: 'o-mal', name: 'Mal', packages: ['pkg:mallory/a'] }] })
            .find(f => f.id === 'open_organism_with_data:o-mal')!;
        expect(found.source).toBe('human');
        expect(found.review).toMatchObject({ decision: 'dismissed', note: 'members are vetted', by: 'mallory' });
    });

    it('use kept: an account\'s own review in an organism it manages decides the finding about that account', async () => {
        await malloryWrites([review('person_party_contact:mallory', 'in our register')]);
        expect((await gatherFacts(deps())).reviews.get('person_party_contact:mallory')?.note).toBe('in our register');
        // An agent of that account writes in its name.
        await writeDoc(storage, N, 'intermediation', { kind: 'organism', organismId: 'o-mal' },
            { items: [review('person_party_contact:mallory', 'by the agent')] }, `crew#mallory@${N}`);
        expect((await gatherFacts(deps())).reviews.get('person_party_contact:mallory')?.note).toBe('by the agent');
    });

    it('use kept: the node\'s review decides every finding, and wins over an organism\'s', async () => {
        await malloryWrites([review('open_organism_with_data:o-mal', 'organism says')]);
        await writeDoc(storage, N, 'intermediation', { kind: 'node' }, {
            items: [review('data_offering_public', 'operator says'), review('open_organism_with_data:o-mal', 'operator decides'), review('person_party_contact:alice', 'operator on alice')],
        }, 'operator');
        const facts = await gatherFacts(deps());
        expect(facts.reviews.get('data_offering_public')?.note).toBe('operator says');
        expect(facts.reviews.get('open_organism_with_data:o-mal')?.note).toBe('operator decides');
        expect(facts.reviews.get('person_party_contact:alice')?.note).toBe('operator on alice');
        expect(buildFindings(facts).find(f => f.id === 'data_offering_public')!.source).toBe('human');
    });
});
