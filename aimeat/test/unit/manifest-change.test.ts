/**
 * @file test/unit/manifest-change.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's manifest change is described as and bound to
 *   (services/organism/manifest-change.ts): the digest ignores object key order and tells two values
 *   apart; spaces, objectives with their measures, AI rules, the name and other fields are named when
 *   added, removed or changed; long lists are cut with a count; the one-line summary names no space or
 *   objective; an approval filed before the change field is not read as one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/manifest-change.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — A changed record schema names its space.
 *   v1.0.0 — 2026-12-12 — Initial (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 */
import { describe, it, expect } from 'vitest';
import { valueDigest, describeManifestChange, manifestChangeSummary, isManifestChange } from '../../src/services/organism/manifest-change.js';

const base = {
    id: 'org-1', name: 'Handbook', status: 'active',
    objectTypes: [
        { name: 'notes', namespace: 'shared.notes', mode: 'document' },
        { name: 'item', namespace: 'shared.items', mode: 'records' },
    ],
    policy: { agentAutonomy: 'L2' },
};

describe('valueDigest', () => {
    it('is the same whatever order the keys are in, and differs for another value', () => {
        expect(valueDigest({ a: 1, b: { c: 2, d: 3 } })).toBe(valueDigest({ b: { d: 3, c: 2 }, a: 1 }));
        expect(valueDigest({ a: 1 })).not.toBe(valueDigest({ a: 2 }));
        expect(valueDigest([1, 2])).not.toBe(valueDigest([2, 1]));
        expect(valueDigest(undefined)).toBe(valueDigest(null));
    });
});

describe('describeManifestChange', () => {
    it('names an added objective by its statement and measures, and nothing else', () => {
        const after = { ...base, objectives: [{ id: 'weekly', statement: 'Publish weekly', kpis: [{ name: 'Plans' }, { name: 'Readers' }] }] };
        const c = describeManifestChange(base, after);
        expect(c.objectives.added).toEqual([{ id: 'weekly', label: 'Publish weekly', kpis: ['Plans', 'Readers'] }]);
        expect(c.objectives.removed).toEqual([]);
        expect(c.spaces).toEqual({ added: [], removed: [], changed: [] });
        expect(c.policy).toEqual([]);
        expect(c.other).toEqual([]);
        expect(c.name).toBeUndefined();
    });

    it('names spaces added, removed and changed by name, matched by namespace', () => {
        const after = {
            ...base,
            objectTypes: [
                { name: 'notes', namespace: 'shared.notes', mode: 'records' },
                { name: 'log', namespace: 'shared.log', mode: 'records' },
            ],
        };
        const c = describeManifestChange(base, after);
        expect(c.spaces).toEqual({ added: ['log'], removed: ['item'], changed: ['notes'] });
    });

    it('does not read a space whose keys are in another order as changed', () => {
        const after = { ...base, objectTypes: [{ mode: 'document', namespace: 'shared.notes', name: 'notes' }, base.objectTypes[1]] };
        expect(describeManifestChange(base, after).spaces.changed).toEqual([]);
    });

    it('names the AI rules that change in plain words, the name and other fields', () => {
        const after = { ...base, name: 'Guide', policy: { agentAutonomy: 'L3', alwaysGate: ['structure'], agentRules: ['Be brief.'] }, flow: { x: 1 } };
        const c = describeManifestChange(base, after);
        expect(c.policy).toEqual(['always_ask', 'level', 'rules']);
        expect(c.name).toEqual({ before: 'Handbook', after: 'Guide' });
        expect(c.other).toEqual(['flow']);
    });

    it('names a space whose record schema changes, once, and not as changed when the same change adds it', () => {
        expect(describeManifestChange(base, base, ['shared.items']).spaces).toEqual({ added: [], removed: [], changed: ['item'] });
        const after = { ...base, objectTypes: [...base.objectTypes, { name: 'log', namespace: 'shared.log', mode: 'records' }] };
        expect(describeManifestChange(base, after, ['shared.log']).spaces).toEqual({ added: ['log'], removed: [], changed: [] });
    });

    it('cuts a long list and counts what it left out', () => {
        const many = Array.from({ length: 25 }, (_, i) => ({ id: `o${i}`, statement: `Objective ${i}` }));
        const c = describeManifestChange(base, { ...base, objectives: many });
        expect(c.objectives.added).toHaveLength(20);
        expect(c.more).toBe(5);
    });

    it('describes nothing when the value is the same', () => {
        const c = describeManifestChange(base, JSON.parse(JSON.stringify(base)));
        expect(manifestChangeSummary(c, 'workspace')).toBe('change this workspace: no difference to the stored structure');
    });
});

describe('manifestChangeSummary', () => {
    it('counts what changes and names no space or objective', () => {
        const after = { ...base, objectTypes: [base.objectTypes[0]], objectives: [{ id: 'secret-plan', statement: 'Buy the competitor' }], policy: { agentAutonomy: 'L1' } };
        const line = manifestChangeSummary(describeManifestChange(base, after), 'workspace');
        expect(line).toBe('change this workspace: adds 1 objective, removes 1 space, changes the AI rules');
        expect(line).not.toMatch(/competitor|secret|item/);
    });

    it('says organism for the organism', () => {
        const line = manifestChangeSummary(describeManifestChange(base, { ...base, name: 'New' }), 'organism');
        expect(line).toBe('change this organism: renames it');
    });
});

describe('isManifestChange', () => {
    it('reads the stored shape, and nothing else', () => {
        expect(isManifestChange(describeManifestChange(base, base))).toBe(true);
        expect(isManifestChange({ spaces: 'x' })).toBe(false);
        expect(isManifestChange(undefined)).toBe(false);
    });
});
