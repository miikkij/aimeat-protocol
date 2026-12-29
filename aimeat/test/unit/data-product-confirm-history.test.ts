/**
 * @file test/unit/data-product-confirm-history.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The product page's "Confirm the history" button sends the definition it read back to
 *   PUT /v1/dataproducts/{name}, which refuses a field it does not know. So what the page sends is held to
 *   the schema of that route: every field a definition can carry goes back, and what the node wrote on it
 *   does not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/data-product-confirm-history.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => ({ body: null as null | Record<string, unknown> }));
vi.mock('/js/api.js', () => ({
    apiGet: vi.fn(), apiPost: vi.fn(), apiDelete: vi.fn(),
    apiPut: async (_path: string, body: Record<string, unknown>) => { sent.body = body; return { data: {} }; },
}));
vi.mock('/js/i18n.js', () => ({ getLocale: () => 'en' }));
vi.mock('/js/swallowed.js', () => ({ swallowed: () => undefined }));

import { DataProductBodySchema } from '../../src/models/dataproduct-schemas.js';
// @ts-expect-error a browser module without types
import { confirmHistoryPersonal } from '../../public/js/services/dataproducts.js';

/** One value for every field a definition may carry. */
const FIELDS: Record<string, unknown> = {
    title: 'Later', description: 'd', keywords: ['k'], license: 'CC-BY-4.0', attribution: 'a', i18n: { fi: { title: 'Myöhemmin' } },
    sources: [{ kind: 'memory', key: 'a.b', rows_at: 'rows' }], combine: undefined, columns: [{ source: 'A', from: 'name', include: true }],
    filter: undefined, aggregate: null, schedule: { cron: '0 6 1 1 *' }, retention: { keep: 5 }, content: { kind: 'time_series' },
    history: { keep_months: 12 }, visibility: 'public',
};

it('sends every field the route takes and none that the node wrote', async () => {
    const stored = {
        ...FIELDS, confirmPersonalPublic: true, spec: 'aimeat.dataproduct/1', name: 'later', definedBy: 'alice@n', createdAt: 'x', updatedAt: 'x',
        lastRun: { ok: true, personal_unconfirmed: ['name'] }, runAs: { createdBy: 'alice@n' },
    };
    await confirmHistoryPersonal('later', stored);
    expect(DataProductBodySchema.safeParse(sent.body).error?.issues ?? []).toEqual([]);
    expect(sent.body).toEqual({ ...Object.fromEntries(Object.entries(FIELDS).filter(([, v]) => v !== undefined)),
        history: { keep_months: 12, confirm_personal: true }, confirm_personal_public: true });
});

it('knows every field of the route', () => {
    expect(Object.keys(FIELDS).sort()).toEqual(Object.keys(DataProductBodySchema.shape).filter(f => f !== 'confirm_personal_public').sort());
});
