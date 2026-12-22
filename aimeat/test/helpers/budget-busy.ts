/**
 * @file test/helpers/budget-busy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A node whose owner has one long AI call in flight that holds the whole daily budget, so
 *   the next call has no room until that one answers (src/services/ai/budget-hold.ts). A call that
 *   names no length holds about 0.04 USD here, and every answer costs 0.0005 USD.
 * @structure busyNode(name, over?) · addBob(node) · answered(usd?, text?) · sentWith(words) · until(holds) · pause(ms)
 * @usage const { node, open, first } = await busyNode('aimeat-x-1'); … open(); await first;
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 5).
 */
import { aiUnitNode, chatAnswer, gate, providerNet, type AiUnitNode } from './ai-unit-node.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import type { AimeatConfig } from '../../src/config.js';

export const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** Wait until `holds` answers true, at most two seconds. */
export async function until(holds: () => boolean | Promise<boolean>): Promise<boolean> {
    for (let i = 0; i < 200; i++) { if (await holds()) return true; await pause(10); }
    return false;
}

export const answered = (usd = 0.0005, text = 'Hei'): Response =>
    chatAnswer(text, { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: usd });

/** How many of the calls sent so far hold these words. */
export const sentWith = (words: string): number => providerNet.sent.filter(c => JSON.stringify(c.body).includes(words)).length;

export const LONG = 'long direct call';

export interface BusyNode {
    node: AiUnitNode;
    /** Let the long call answer. */
    open: () => void;
    /** The long call: 'ran', or the code it was refused with. */
    first: Promise<string>;
}

/** The node, with the long call sent unless `idle`. `provider` answers every other call. */
export async function busyNode(nodeId: string, over: {
    settings?: Record<string, unknown>; config?: Partial<AimeatConfig>; idle?: boolean; appId?: string;
    provider?: (body: string) => Response | Promise<Response>;
} = {}): Promise<BusyNode> {
    providerNet.reset();
    const node = await aiUnitNode({ nodeId, settings: { daily_budget_usd: 0.02, ...over.settings }, ...(over.config ? { config: over.config } : {}) });
    await loadCatalog(node.storage, node.config);
    // The first call of an account turns its older settings record into a provider record.
    providerNet.answer = () => answered(0);
    await completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner' } as never);
    providerNet.reset();
    const long = gate();
    providerNet.answer = async (c) => {
        const body = JSON.stringify(c.body);
        if (body.includes(LONG)) { await long.wait; return answered(); }
        return over.provider ? over.provider(body) : answered();
    };
    const first = over.idle ? Promise.resolve('ran') : longCall(node, over.appId);
    if (!over.idle) await until(() => sentWith(LONG) === 1);
    return { node, open: long.open, first };
}

/** One long call of alice, answered when the node's `open()` is called. */
export const longCall = (node: AiUnitNode, appId?: string): Promise<string> =>
    completeForOwner(node.storage, node.config, node.owner, { prompt: LONG, caller: 'owner', ...(appId ? { appId } : {}) } as never)
        .then(() => 'ran', (e: { code?: string }) => e.code ?? String(e));

/** A second account with a budget of its own. */
export async function addBob(node: AiUnitNode): Promise<string> {
    await node.storage.createOwner({ name: 'bob', displayName: 'bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    const bob = node.owner.replace('alice', 'bob');
    await node.record('openrouter.settings', { provider: 'custom', baseUrl: 'https://stub.test/v1', model: 'stub/model', daily_budget_usd: 50 }, bob);
    return bob;
}
