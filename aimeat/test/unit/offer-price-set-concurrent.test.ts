/**
 * @file test/unit/offer-price-set-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_offer_price_set reads one agent's offers document, changes one offer and writes
 *   the whole document back (mcp/commerce.ts, services/agent/offers-write.ts). A write by another
 *   principal of the same owner between that read and that write (the Offers page, a second agent)
 *   was overwritten: the document went back without the other change (portion 17, F-3f119688a5).
 *
 *   The test puts the other write exactly between the tool's read and its write, by running it from
 *   the storage read the tool makes. Red on the old code: the other offer's price is lost. Green: the
 *   tool writes on the version it read, meets the conflict, reads again and applies its own change on
 *   top, so both changes stay. Use kept: one call with nothing in between sets the price as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/offer-price-set-concurrent.test.ts
 * @version-history
 *   2026-12-16 — Initial (portion 17, F-3f119688a5).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { publishAgentOffers, offersKeyFor } from '../../src/services/agent/offers-write.js';
import { registerCommerceTools } from '../../src/mcp/commerce.js';

const NODE = 'fy3-node';
const SELLER = `seller#alice@${NODE}`;
const SCOPES = ['commerce:sell', 'memory:write', 'memory:read'];
let base: Storage;
let config: AimeatConfig;

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;

/** An offer the schema accepts. */
function offer(id: string) {
    return {
        id, title: `Offer ${id}`, ask: `Do ${id} for me`, example: `Example of ${id}`,
        outcome: `The ${id} result`, deliverable: { format: 'document' }, visibility: 'private',
    };
}

const principal = { principal: SELLER, owner: 'alice', scopes: SCOPES, roles: ['agent'] };

/** The tool over a storage that runs `between` once, right after the tool's first read of the offers. */
function priceTool(between: (() => Promise<void>) | null): Handler {
    const key = offersKeyFor('seller');
    let fired = false;
    const storage = new Proxy(base, {
        get(target, prop, receiver) {
            if (prop === 'getMemory') {
                return async (owner: string, k: string) => {
                    const rec = await target.getMemory(owner, k);
                    if (between && !fired && k === key) { fired = true; await between(); }
                    return rec;
                };
            }
            const v = Reflect.get(target, prop, receiver);
            return typeof v === 'function' ? v.bind(target) : v;
        },
    }) as Storage;
    const tools = new Map<string, Handler>();
    const mcp = { registerTool: (tool: string, _cfg: unknown, handler: Handler) => { tools.set(tool, handler); } } as unknown as McpServer;
    registerCommerceTools(mcp, storage, config, () => SELLER, () => {}, () => {}, SCOPES,
        () => callerFromAuth({ sub: SELLER, owner: 'alice', roles: ['agent'], scopes: SCOPES }, NODE, storage));
    return tools.get('aimeat_offer_price_set')!;
}

async function storedOffers(): Promise<Array<{ id: string; priceMoney?: { amount: number } | null; tollMorsels?: number }>> {
    const rec = await base.getMemory(SELLER, offersKeyFor('seller'));
    return (rec?.value as { offers: [] }).offers;
}

beforeAll(async () => {
    config = { ...loadConfig().config, nodeId: NODE, commerceEnabled: true } as AimeatConfig;
    base = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    await base.createAgent({
        name: 'seller', owner: 'alice', gaii: SELLER, publicKey: 'pk', trustScore: 50, morselBalance: 0,
        capabilities: [], defaultScopes: SCOPES, createdAt: now, lastSeen: now,
    } as never);
    const first = await publishAgentOffers({ storage: base, config }, { ...principal, pipeline: 'test' }, 'seller', [offer('one'), offer('two')]);
    expect(first.ok, JSON.stringify(first)).toBe(true);
});

describe('aimeat_offer_price_set beside another write of the same document', () => {
    it('keeps the other principal\'s change made between the tool\'s read and its write', async () => {
        // Alice on the Offers page sets the money price of offer "two" while her agent prices offer "one".
        const page = async () => {
            const current = await storedOffers();
            const edited = current.map((o) => (o.id === 'two' ? { ...o, priceMoney: { amount: 2_000_000, currency: 'EUR' } } : o));
            const out = await publishAgentOffers({ storage: base, config }, { ...principal, principal: `alice@${NODE}`, roles: ['owner'], pipeline: 'test.page' }, 'seller', edited);
            expect(out.ok, JSON.stringify(out)).toBe(true);
        };
        const r = await priceTool(page)({ agent_name: 'seller', offer_id: 'one', money_amount_micros: 1_000_000, money_currency: 'EUR' });
        expect(r.isError, r.content[0]?.text).toBeFalsy();
        const offers = await storedOffers();
        expect(offers.find((o) => o.id === 'one')?.priceMoney?.amount).toBe(1_000_000);
        expect(offers.find((o) => o.id === 'two')?.priceMoney?.amount, 'the page\'s price of offer two was lost').toBe(2_000_000);
    });

    it('USE KEPT: one call with nothing in between sets the price and the pacing amount', async () => {
        const r = await priceTool(null)({ agent_name: 'seller', offer_id: 'two', toll_morsels: 3, money_amount_micros: 4_000_000, money_currency: 'EUR' });
        expect(r.isError, r.content[0]?.text).toBeFalsy();
        const answer = JSON.parse(r.content[0].text);
        expect(answer.tollMorsels).toBe(3);
        const two = (await storedOffers()).find((o) => o.id === 'two');
        expect(two?.priceMoney?.amount).toBe(4_000_000);
        expect(two?.tollMorsels).toBe(3);
        expect((await storedOffers()).find((o) => o.id === 'one')?.priceMoney?.amount).toBe(1_000_000);
    });
});
