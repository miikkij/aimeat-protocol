/**
 * @file src/services/extension-record/run-slots.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node-wide pool of extension runs started by a request (POST /v1/ext/..., the MCP
 *   tool aimeat_extension_invoke, a visitor on a public action), and one account's share of it.
 *
 *   WHY. A sandbox run executes in the node's own thread and holds up to its memory limit while it
 *   waits for host calls. The scheduler admits its runs through a two-slot pool (scheduler.ts); a
 *   request-driven run had no bound, so one account could stack runs until the node stalled for
 *   everyone (secaudit2026oct22, lead 817, decision A2-817 recommendation a). A run past the account's
 *   share is answered at once with a retryable refusal (503 with Retry-After).
 *
 *   A FULL POOL IS HANDED OUT IN TURNS (Jouni, 2026-12-25). With 64 slots and a share of 16, four
 *   accounts that kept their shares full left every other account to win a race against their retries.
 *   A run that finds the pool full now waits, at most EXT_RUN_WAIT_MS, and a released slot goes to the
 *   waiting run whose account has the fewest runs in progress, the longest waiting first among equals.
 *   The slot is counted at the moment it is given, so a run that arrives later never takes it. After
 *   the wait the caller gets the refusal it got before. One account's runs in progress and waiting
 *   together stay within its share, so nobody makes the queue long.
 *
 *   BOTH NUMBERS ARE OPERATOR SETTINGS, read on every take: extensions.run_slots (64 by default) and
 *   extensions.run_slots_per_account (16 by default); 0 is no limit on either. The account is the owner
 *   GHII, so an owner's agents and apps share one share; a visitor is counted per client, keyed as the
 *   visitor rate limiter keys it (visitorRunShareKey). PER PROCESS, as the rate limiters are
 *   (rate-buckets.ts).
 * @structure RunSlotTurn · EXT_RUN_RETRY_AFTER_SEC · EXT_RUN_WAIT_MS · runSlotsInUse()
 *   · takeExtensionRunSlot(config, account): now or refused · requestExtensionRunSlot(config, account):
 *   waits its turn on a full pool · waitExtensionRunSlot(config, account, opts): waits on a full share too
 *   · occupyExtensionRunSlot(account) · visitorRunShareKey(ip) · SELLER_RUNS_PER_RUN · createRunQueue(max)
 * @usage
 *   const slot = await requestExtensionRunSlot(config, ownerGhiiOf(caller.gaii));
 *   if (!slot.ok) return refuse(503, slot.code, slot.message, slot.retryAfterSec);
 *   try { ... run ... } finally { slot.release(); }
 * @version-history
 *   v1.4.0 — 2026-12-25 — A full pool is handed out in turns between the accounts that wait, the one with
 *     the fewest runs first; requestExtensionRunSlot (Jouni, 2026-12-25).
 *   2026-12-18 — occupyExtensionRunSlot: a seller run ctx.buy starts counts in the pool and in the buying
 *     owner's share while it runs, and is never refused for it (security review portion 26).
 *   v1.3.1 — 2026-12-01 — visitorRunShareKey leaves the IPv4-mapped address to ipRateKey, which now
 *     handles it for every limiter.
 *   v1.3.0 — 2026-10-31 — waitExtensionRunSlot: an AI call served by an extension provider takes a slot
 *     too, and waits for one rather than being refused (secaudit2026oct31w2 round 10, W2-16).
 *   v1.2.0 — 2026-10-27 — createRunQueue and SELLER_RUNS_PER_RUN: the seller runs one buying run's
 *     ctx.buy calls start go at most four at once, the rest queued (secaudit2026oct26).
 *   v1.1.0 — 2026-10-27 — visitorRunShareKey: a visitor's share is keyed by IPv6 /64, as the visitor
 *     rate limiter keys it; it was the full address, so one /64 could hold the whole pool
 *     (secaudit2026oct26).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, lead 817).
 */
import type { AimeatConfig } from '../../config.js';
import { EXT_RUN_SLOTS_DEFAULT, EXT_RUN_SLOTS_PER_ACCOUNT_DEFAULT } from '../../config/extension-load.js';
import { ipRateKey } from '../../middleware/rate-limit.js';

/** Seconds a refused caller is told to wait: a run ends within seconds, so a short wait is enough. */
export const EXT_RUN_RETRY_AFTER_SEC = 2;
/** How long a requested run waits for its turn on a full pool: two default action timeouts (5 s), and
 *  well inside the time a client or a proxy gives one request. */
export const EXT_RUN_WAIT_MS = 10_000;

export type RunSlotTurn =
    | { ok: true; release: () => void }
    | { ok: false; code: 'EXTENSION_RUNS_BUSY'; message: string; retryAfterSec: number };

let inUse = 0;
const byAccount = new Map<string, number>();
interface SlotWaiter { config: AimeatConfig; account: string; give: (turn: RunSlotTurn) => void }
/** Runs that wait for a slot, in the order they came. */
const slotWaiters: SlotWaiter[] = [];

const nodeMaxOf = (config: AimeatConfig): number => config.extensionRunSlots ?? EXT_RUN_SLOTS_DEFAULT;
const accountMaxOf = (config: AimeatConfig): number => config.extensionRunSlotsPerAccount ?? EXT_RUN_SLOTS_PER_ACCOUNT_DEFAULT;
const heldBy = (account: string): number => byAccount.get(account) ?? 0;
const shareFull = (config: AimeatConfig, account: string): boolean => accountMaxOf(config) > 0 && heldBy(account) >= accountMaxOf(config);
const poolFull = (config: AimeatConfig): boolean => nodeMaxOf(config) > 0 && inUse >= nodeMaxOf(config);

/** Request-driven runs in progress on this node now. */
export function runSlotsInUse(): number {
    return inUse;
}

/**
 * Take one slot for a run on behalf of `account` (an owner GHII, or `visitor:<address>`), or answer
 * the refusal that names the setting which is full. The release is idempotent.
 */
export function takeExtensionRunSlot(config: AimeatConfig, account: string): RunSlotTurn {
    // A raised setting frees slots without a release: those who wait get them before this run.
    handOutSlots();
    if (shareFull(config, account)) {
        return busy(`This account already has ${accountMaxOf(config)} extension runs in progress, the most one account may have at once `
            + `(the operator setting extensions.run_slots_per_account). Try again in ${EXT_RUN_RETRY_AFTER_SEC} seconds.`);
    }
    if (poolFull(config)) {
        return busy(`This server already has ${nodeMaxOf(config)} extension runs in progress, the most it runs at once `
            + `(the operator setting extensions.run_slots). Try again in ${EXT_RUN_RETRY_AFTER_SEC} seconds.`);
    }
    return { ok: true, release: occupyExtensionRunSlot(account) };
}

/**
 * A slot for a run a request starts. A free one is taken at once and a full share is refused at once;
 * on a full pool the run waits its turn (handOutSlots), at most EXT_RUN_WAIT_MS, and then gets the
 * refusal takeExtensionRunSlot gives. An account whose runs in progress and waiting already fill its
 * share (the pool's number when a share has no limit) is refused at once too.
 */
export async function requestExtensionRunSlot(config: AimeatConfig, account: string): Promise<RunSlotTurn> {
    const turn = takeExtensionRunSlot(config, account);
    if (turn.ok || shareFull(config, account)) return turn;
    const waiting = slotWaiters.filter(w => w.account === account).length;
    if (heldBy(account) + waiting >= (accountMaxOf(config) || nodeMaxOf(config))) return turn;
    return waitForTurn(config, account, EXT_RUN_WAIT_MS);
}

/**
 * A slot for a run whose caller is already waiting on the node for its answer (an AI call served by
 * an extension provider), taken as takeExtensionRunSlot takes it; when the pool or the account's
 * share is full, the caller waits its turn (handOutSlots), at most `maxWaitMs` or until `signal` aborts,
 * and then gets the same refusal takeExtensionRunSlot gives. A waiting caller holds no sandbox, and how
 * many can wait is bounded by the per-account AI call rate (secaudit2026oct31w2 round 10, W2-16).
 */
export async function waitExtensionRunSlot(
    config: AimeatConfig, account: string, opts: { maxWaitMs: number; signal?: AbortSignal },
): Promise<RunSlotTurn> {
    const turn = takeExtensionRunSlot(config, account);
    if (turn.ok || opts.signal?.aborted || opts.maxWaitMs <= 0) return turn;
    return waitForTurn(config, account, opts.maxWaitMs, opts.signal);
}

/** Wait in the queue until handOutSlots gives a slot, or answer the refusal after `maxWaitMs` or an abort. */
function waitForTurn(config: AimeatConfig, account: string, maxWaitMs: number, signal?: AbortSignal): Promise<RunSlotTurn> {
    return new Promise<RunSlotTurn>((resolve) => {
        const done = (turn: RunSlotTurn): void => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', giveUp);
            resolve(turn);
        };
        const waiter: SlotWaiter = { config, account, give: done };
        const giveUp = (): void => {
            slotWaiters.splice(slotWaiters.indexOf(waiter), 1);
            done(takeExtensionRunSlot(config, account));
        };
        const timer = setTimeout(giveUp, maxWaitMs);
        slotWaiters.push(waiter);
        signal?.addEventListener('abort', giveUp, { once: true });
    });
}

/**
 * Give the free slots to the runs that wait: each to the one whose account has the fewest runs in
 * progress, the longest waiting first among equals. A run whose own share is full is passed over and
 * keeps its place. The slot is counted before the waiting caller continues.
 */
function handOutSlots(): void {
    for (;;) {
        let next: SlotWaiter | null = null;
        for (const w of slotWaiters) {
            if (poolFull(w.config) || shareFull(w.config, w.account)) continue;
            if (!next || heldBy(w.account) < heldBy(next.account)) next = w;
        }
        if (!next) return;
        slotWaiters.splice(slotWaiters.indexOf(next), 1);
        next.give({ ok: true, release: occupyExtensionRunSlot(next.account) });
    }
}

/**
 * The share a visitor (no sign-in) on a public action is counted under: the client as the visitor
 * rate limiter keys it, an IPv6 address by its /64 network (ipRateKey), so one host does not hold
 * many shares by rotating its 64 host bits. An IPv4-mapped address (::ffff:a.b.c.d) is its IPv4
 * address (ipRateKey), so every IPv4 visitor of a dual-stack socket keeps a share of its own.
 */
export function visitorRunShareKey(ip: string | undefined): string {
    return `visitor:${ipRateKey(ip)}`;
}

/**
 * Seller runs one buying run may have going at once. A seller action ctx.buy starts runs inside its
 * buyer's slot ('inherited'), so a script that starts many purchases together started as many
 * sandboxes; past this number a purchase waits its turn, and none is refused (secaudit2026oct26).
 */
export const SELLER_RUNS_PER_RUN = 4;

/**
 * Count a run that has already been admitted inside another run (ctx.buy's seller run) in the node's
 * pool and in `account`'s share, without refusing it: a purchase in progress is never refused for want
 * of a slot (the reason seller runs took none), and while it runs it counts, so a new request of that
 * account or on a full node is refused as any run past the pool is. A nested run took no slot before,
 * so a chain of purchases ran sandboxes the pool never saw (security review portion 26, open item
 * run-slots.ts:179). The release is idempotent.
 */
export function occupyExtensionRunSlot(account: string): () => void {
    inUse++;
    byAccount.set(account, (byAccount.get(account) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        inUse--;
        const left = (byAccount.get(account) ?? 1) - 1;
        if (left > 0) byAccount.set(account, left); else byAccount.delete(account);
        handOutSlots();
    };
}

/** A FIFO queue that runs at most `max` pieces of work at once. Nothing is refused. */
export function createRunQueue(max: number): <T>(work: () => Promise<T>) => Promise<T> {
    let running = 0;
    const waiting: Array<() => void> = [];
    const next = (): void => {
        if (running >= max) return;
        const start = waiting.shift();
        if (start) { running++; start(); }
    };
    return <T>(work: () => Promise<T>) => new Promise<T>((resolve, reject) => {
        waiting.push(() => {
            work().then(resolve, reject).finally(() => { running--; next(); });
        });
        next();
    });
}

function busy(message: string): RunSlotTurn {
    return { ok: false, code: 'EXTENSION_RUNS_BUSY', message, retryAfterSec: EXT_RUN_RETRY_AFTER_SEC };
}
