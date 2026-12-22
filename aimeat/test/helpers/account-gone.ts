/**
 * @file test/helpers/account-gone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work that calls a model, and an account erased at a named moment of it. Two moments
 *   matter (src/services/ai/account-watch.ts): while a call is with the provider, so that call ends
 *   with ACCOUNT_GONE, and between two calls, so the next one would start for a name that has no
 *   account row any more.
 *
 *   The test file mocks the node's outbound transport itself, as ai-unit-node.ts says.
 * @structure goneNode · erasedDuringCall · erasedAfterCall · leftOf · until · settled
 * @usage
 *   const node = await goneNode('aimeat-gone-1');
 *   await erasedDuringCall(node, () => pulseInstanceServer(…));
 *   expect(await leftOf(node)).toEqual([]);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the change prover's findings on callers).
 */
import type { AimeatConfig } from '../../src/config.js';
import { moveAllowancesOnce } from '../../src/services/ai/allowance.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { aiUnitNode, chatAnswer, gate, onNodeKey, providerNet, type AiUnitNode, type SentCall } from './ai-unit-node.js';

const USAGE = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.1 };
/** A chat answer for 0.1 USD on the node's key. */
export const says = (text: string): Response => chatAnswer(text, USAGE, 'openai/gpt-4o');

/** A node whose own key pays for alice, with room for every call a test makes. Provenance is off,
 *  because its record is written after the usage row that marks the end of a call here. */
export async function goneNode(nodeId: string, over: Partial<AimeatConfig> = {}): Promise<AiUnitNode> {
    providerNet.reset();
    const node = await aiUnitNode({
        nodeId, settings: null,
        config: onNodeKey(50, { encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20', aiProvenance: false, ...over }),
    });
    await moveAllowancesOnce(node.storage, node.config);
    await node.record('openrouter.settings', { daily_budget_usd: 50 });
    return node;
}

export async function until(done: () => boolean, what: string): Promise<void> {
    for (let i = 0; i < 400 && !done(); i++) await new Promise(r => setTimeout(r, 10));
    if (!done()) throw new Error(`never happened: ${what}`);
}
/** Time for work nobody waits for. */
export const settled = (): Promise<void> => new Promise(r => setTimeout(r, 80));

export interface Ending { out: unknown; /** Requests sent after the erasure. */ after: number }

/**
 * Run `work` and erase alice while its request number `at` is with the provider; then the provider
 * answers with `answer`. `erase: false` runs the same work with the account left in place.
 */
export async function erasedDuringCall(
    node: AiUnitNode, work: () => Promise<unknown>,
    opts: { answer?: (call: SentCall) => Response | Promise<Response>; at?: number; erase?: boolean } = {},
): Promise<Ending> {
    const { answer = () => says('Hei'), at = 1, erase = true } = opts;
    const g = gate();
    let n = 0;
    providerNet.answer = async (call) => { if (++n >= at) await g.wait; return answer(call); };
    let early: { out: unknown } | undefined;
    const running = work().catch((e: unknown) => e).then(out => { early = { out }; return out; });
    await until(() => providerNet.sent.length >= at || !!early, `request ${at} was sent`);
    if (providerNet.sent.length < at) throw new Error(`the work ended before request ${at}: ${String((early?.out as Error | undefined)?.stack ?? JSON.stringify(early?.out)).slice(0, 600)}`);
    // Calls started side by side are all in flight before the account goes.
    await new Promise(r => setTimeout(r, 30));
    if (erase) {
        await eraseOwner(node.storage, node.config.nodeId, 'alice', node.config);
        node.ledger.length = 0;   // what the erased account paid while it was there
    }
    const before = providerNet.sent.length;
    g.open();
    const out = await running;
    await settled();
    return { out, after: providerNet.sent.length - before };
}

/** Run `work` and erase alice when its call number `n` has been answered and recorded, before the next. */
export async function erasedAfterCall(
    node: AiUnitNode, work: () => Promise<unknown>,
    opts: { answer?: (call: SentCall) => Response | Promise<Response>; n?: number; erase?: boolean } = {},
): Promise<Ending> {
    const { answer = () => says('Hei'), n = 1, erase = true } = opts;
    providerNet.answer = answer;
    let rows = 0;
    let before = 0;
    const append = node.storage.appendUsageEvent;
    node.storage.appendUsageEvent = async (event) => {
        await append.call(node.storage, event);
        if (++rows !== n || !erase) return;
        before = providerNet.sent.length;
        await eraseOwner(node.storage, node.config.nodeId, 'alice', node.config);
        node.ledger.length = 0;   // what the erased account paid while it was there
    };
    const out = await work().catch((e: unknown) => e);
    await settled();
    return { out, after: erase ? providerNet.sent.length - before : 0 };
}

/** Everything stored that carries alice's name. */
export async function leftOf(node: AiUnitNode): Promise<string[]> {
    const s = node.storage;
    const rows = (await s.listAllMemory({ archived: 'include' })).items.filter(r => r.ownerGaii.includes('alice')).map(r => `${r.ownerGaii} ${r.key}`);
    return [
        ...rows, ...node.ledger.map(r => `ledger ${r.source}`),
        ...(await s.listAiProvenance()).items.map(p => `provenance ${p.ownerGhii}`),
        ...(await s.listStorageFiles(node.owner)).map(f => `file ${f.key}`),
        ...(await s.listScheduledJobs()).filter(j => JSON.stringify(j).includes('alice')).map(j => `schedule ${j.id}`),
        ...(await s.listExecutionLogs({})).map(l => `run log ${l.jobName ?? l.jobId}`),
    ];
}
