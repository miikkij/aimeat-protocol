/**
 * @file test/unit/sdk-data-model-node.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data model the node runs an app's tools through (sdk-libs/data/model-node.js) loads and
 *   works with no page: no `document`, no `window`. A module of the browser libraries that reads the page
 *   while it loads makes every tool of every model answer 502, and a test with a stub page does not see it.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it } from 'vitest';

const block = {
    app: 'alice/plans.html',
    kinds: { plan: { label: 'Plan', store: 'mine', fields: { name: { label: 'Name', type: 'text', required: true }, day: { label: 'Day', type: 'date' }, at: { label: 'Time', type: 'datetime' } } } },
};

describe('the data model without a page', () => {
    it('loads, makes a collection and checks a record', async () => {
        expect([typeof (globalThis as any).document, typeof (globalThis as any).window]).toEqual(['undefined', 'undefined']);
        // @ts-expect-error -- a browser library without types
        const { nodeModel } = await import('../../src/static/sdk-libs/data/model-node.js');
        const { plan } = nodeModel(block, { data: { me: 'alice' }, organism: {}, rows: {} }, null);
        expect(plan.check({ name: 'Trip', day: '2027-02-28', at: '2027-02-28T10:00:00Z' })).toBeNull();
        expect(plan.check({ name: 'Trip', day: '2027-02-31' })).toMatchObject({ field: 'day' });
        expect(plan.check({ name: 'Trip', at: '2027-02-31T10:00:00Z' })).toMatchObject({ field: 'at' });
        expect(plan.mayRemove({ id: 'x', name: 'Trip' })).toBe(true);
    });
});
