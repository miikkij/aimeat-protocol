/**
 * @file test/unit/offer-price-set-cli-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch handler of aimeat_offer_price_set (tool-dispatch/tool-call-defs-commerce.ts)
 *   writes the offers document back on the `record_version` its GET read, and after a 409
 *   VERSION_CONFLICT reads and patches again, as the node MCP tool does. A node that answers no
 *   record_version gets one PUT without the field, as before. A scripted client stands in for the
 *   node; the run against the node is test/e2e-offers-record-version.ts (F-2052f2dd7e; security
 *   review U7, decision 5).
 * @usage cd aimeat && pnpm exec vitest run test/unit/offer-price-set-cli-version.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (F-2052f2dd7e; security review U7, decision 5).
 */
import { describe, it, expect } from 'vitest';
import { commerceCliTools } from '../../src/tool-dispatch/tool-call-defs-commerce.js';

const tool = commerceCliTools.find(t => t.name === 'aimeat_offer_price_set')!;
const offers = (title: string) => [{ id: 'logo', title: 'Logo', ask: 'a' }, { id: 'card', title, ask: 'b' }];

/** A client whose GET answers `gets` in turn and whose PUT answers `puts` in turn; every PUT body is kept. */
function scripted(gets: unknown[], puts: unknown[]) {
    const sent: Array<Record<string, any>> = [];
    let g = 0, p = 0;
    return {
        sent,
        reads: () => g,
        client: {
            get: async () => gets[Math.min(g++, gets.length - 1)],
            put: async (_path: string, body: Record<string, any>) => { sent.push(body); return puts[Math.min(p++, puts.length - 1)]; },
        },
    };
}
const run = (client: unknown) => tool.handler({ client, config: {} as never, agentPath: 'u' } as never,
    { agent_name: 'seller', offer_id: 'logo', money_amount_micros: 5_000_000, money_currency: 'EUR' });

describe('aimeat_offer_price_set on the CLI writes on the version it read (U7 decision 5)', () => {
    it('sends expected_record_version, and after a 409 reads again and keeps the change stored in between', async () => {
        const s = scripted(
            [{ ok: true, data: { record_version: 4, offers: offers('Card') } }, { ok: true, data: { record_version: 5, offers: offers('Folded card') } }],
            [{ ok: false, error: { code: 'VERSION_CONFLICT', message: 'moved' } }, { ok: true, data: { count: 2 } }],
        );
        const out = await run(s.client);
        expect(out.ok).toBe(true);
        expect(s.reads()).toBe(2);
        expect(s.sent.map(b => b.expected_record_version)).toEqual([4, 5]);
        expect(s.sent[1].offers.find((o: any) => o.id === 'card').title).toBe('Folded card');
        expect(s.sent[1].offers.find((o: any) => o.id === 'logo').priceMoney).toEqual({ amount: 5_000_000, currency: 'EUR' });
    });

    it('stops after three conflicts with VERSION_CONFLICT', async () => {
        const s = scripted([{ ok: true, data: { record_version: 1, offers: offers('Card') } }], [{ ok: false, error: { code: 'VERSION_CONFLICT', message: 'moved' } }]);
        const out = await run(s.client);
        expect(out.ok).toBe(false);
        expect(out.error?.code).toBe('VERSION_CONFLICT');
        expect(s.sent).toHaveLength(3);
    });

    it('another refusal is answered as the node sent it, with no second try', async () => {
        const s = scripted([{ ok: true, data: { record_version: 1, offers: offers('Card') } }], [{ ok: false, error: { code: 'ACCESS_DENIED', message: 'no' } }]);
        const out = await run(s.client);
        expect(out.error?.code).toBe('ACCESS_DENIED');
        expect(s.sent).toHaveLength(1);
    });

    it('a node that answers no record_version gets one PUT without the field, as before', async () => {
        const s = scripted([{ ok: true, data: { offers: offers('Card') } }], [{ ok: true, data: { count: 2 } }]);
        const out = await run(s.client);
        expect(out.ok).toBe(true);
        expect(s.sent).toHaveLength(1);
        expect(Object.keys(s.sent[0])).toEqual(['offers']);
    });
});
