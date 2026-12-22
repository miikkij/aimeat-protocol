/**
 * @file test/helpers/killed-during.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-only step whose process is killed in the middle, and the clock 15 minutes later:
 *   from the storage call the test names, storage never answers, so neither the step's end nor its
 *   release of the claim is written, as when the process is gone. The rows written before it stay.
 * @structure killedDuring(storage, step, method, when) · claimLapsed(storage, nodeId, stepKey)
 * @usage
 *   await killedDuring(storage, () => moveAllowancesOnce(storage, config), 'createMemoryIfAbsent', rec => rec.ownerGaii.startsWith('svc:'));
 *   await claimLapsed(storage, NODE, serviceMoveStepKey('ai-usage.allowance.'));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, the change-prover's crash cases).
 */
import type { Storage } from '../../src/storage/interface.js';
import { ONCE_ONLY_LEASE_MS } from '../../src/services/once-only-step.js';

type WriteMethod = 'createMemoryIfAbsent' | 'deleteMemory' | 'setMemoryIfVersion';

/** Run `step` until the first call of `method` whose first argument `when` picks; nothing after it lands. */
export async function killedDuring(
    storage: Storage, step: () => Promise<unknown>, method: WriteMethod, when: (first: never) => boolean,
): Promise<void> {
    const s = storage as unknown as Record<string, unknown>;
    let killed: () => void = () => {};
    const dead = new Promise<void>(r => { killed = r; });
    const real = (s[method] as (...a: unknown[]) => unknown).bind(storage);
    s[method] = (...a: unknown[]) => {
        if (!when(a[0] as never)) return real(...a);
        killed();
        return new Promise(() => {});
    };
    try {
        const ended = await Promise.race([dead.then(() => 'killed'), step().then(() => 'finished')]);
        if (ended !== 'killed') throw new Error(`the step finished before any ${method} the test names`);
    } finally { delete s[method]; }
}

/** The claim the killed process left has stood for its whole lease: the next start takes the step over. */
export async function claimLapsed(storage: Storage, nodeId: string, stepKey: string): Promise<void> {
    const rec = await storage.getMemory(`system@${nodeId}`, stepKey);
    const value = rec?.value as { state?: string } | undefined;
    if (value?.state !== 'running') throw new Error(`no claim stands on ${stepKey}`);
    await storage.setMemory({ ...rec!, value: { ...value, claimedAt: new Date(Date.now() - ONCE_ONLY_LEASE_MS - 1000).toISOString() } } as never);
}
