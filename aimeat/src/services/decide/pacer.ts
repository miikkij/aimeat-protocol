/**
 * @file src/services/decide/pacer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two brakes on how fast this node talks to the decision model.
 *
 *   A REQUESTS-PER-MINUTE WINDOW PER KEY. TypeSafe limits requests per minute per key and changes
 *   the number without notice. The node's own key is shared by everyone here, so without a window
 *   one owner's bulk run would spend the whole node's minute and everybody else would get 429s they
 *   did nothing to cause. The window is named by an HMAC the key makes, never the key itself.
 *   A request over the window is refused at once with a wait the caller can honour, rather than
 *   queued: a queued request holds its state in memory, and a refusal holds nothing.
 *
 *   ON A SHARED KEY each account that asked in the last minute has an equal part of the window, and the
 *   items of runs together leave a quarter of it. The window counted requests and not who made them, so
 *   a long run took every slot that freed, and a person's single decision was refused for as long as the
 *   run worked (security review portion 42, F-6eda94ce96). An account that asks alone has the whole
 *   window for its single calls, as before. A person's own key is not shared, and has only the limit.
 *
 *   A CONCURRENCY GATE for runs over many records, so one run keeps at most N requests open. A
 *   cookbook of TypeSafe's hit their limit at eight workers on a shared key; the default is four.
 *
 *   Both are in-process. A node running several processes multiplies the window by the process
 *   count, which is the same trade the node's own HTTP rate limits already make.
 * @structure SlotAsker · takeSlot(keyHash, perMinute, now?, asker?) · Semaphore
 * @usage
 *   const wait = takeSlot(hashOfKey, config.decideRequestsPerMinute);
 *   if (wait > 0) throw new DecideError('RATE_LIMITED', 429, ..., { retry_after_ms: wait });
 * @version-history
 *   v1.1.0 — 2026-12-23 — A shared key's minute is divided between the accounts that ask (security review
 *     portion 42, F-6eda94ce96).
 *   v1.0.0 — 2026-09-19 — Initial (TARGET-080).
 */

/** Who asks for a slot on a key that several accounts share. */
export interface SlotAsker {
  account: string;
  /** An item of a run, which can wait: it leaves a part of the minute to calls somebody waits on. */
  background?: boolean;
}

interface Window {
  taken: Array<{ at: number; account: string; background: boolean }>;
  /** When each account last asked on a shared key, a refused request included. */
  asked: Map<string, number>;
}

const windows = new Map<string, Window>();
const WINDOW_MS = 60_000;
/** The part of a shared key's minute that the items of runs may take together. */
const BACKGROUND_PART = 0.75;

/** Milliseconds until fewer than `most` of these are inside the window; 0 when that is so now. */
function untilUnder(taken: Window['taken'], most: number, now: number): number {
  return taken.length < most ? 0 : WINDOW_MS - (now - taken[taken.length - most]!.at);
}

/**
 * Take one request slot for this key. Returns 0 when taken, or the milliseconds until one frees.
 * Timestamps older than the window are dropped on every call, so the map holds at most one minute of
 * traffic per key. `asker` is given for a key that several accounts share (the node's own): each
 * account that asked in the last minute then has an equal part of it, and one that is alone has it all.
 */
export function takeSlot(keyHash: string, perMinute: number, now: number = Date.now(), asker?: SlotAsker): number {
  const old = windows.get(keyHash);
  const w: Window = {
    taken: (old?.taken ?? []).filter(s => now - s.at < WINDOW_MS),
    asked: new Map([...old?.asked ?? []].filter(([, at]) => now - at < WINDOW_MS)),
  };
  windows.set(keyHash, w);
  const limit = Math.max(1, perMinute);
  let wait = untilUnder(w.taken, limit, now);
  if (asker) {
    w.asked.set(asker.account, now);
    const share = Math.max(1, Math.floor(limit / w.asked.size));
    wait = Math.max(wait, untilUnder(w.taken.filter(s => s.account === asker.account), share, now));
    if (asker.background) {
      wait = Math.max(wait, untilUnder(w.taken.filter(s => s.background), Math.max(1, Math.floor(limit * BACKGROUND_PART)), now));
    }
  }
  if (wait > 0) return wait;
  w.taken.push({ at: now, account: asker?.account ?? '', background: asker?.background === true });
  return 0;
}

/** For tests. */
export function resetPacer(): void { windows.clear(); }

/** A counting semaphore: at most `limit` holders at once, the rest wait in arrival order. */
export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly limit: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= Math.max(1, this.limit)) {
      await new Promise<void>(resolve => this.waiting.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}
