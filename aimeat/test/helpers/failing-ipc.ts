/**
 * @file test/helpers/failing-ipc.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Makes chosen messages to a child process fail the way Node fails them when the write does
 *   not go through: send() returns, and afterwards the callback gets the error, or, when send() was
 *   given no callback, the child emits it as 'error' (node:internal/child_process, target._send).
 * @structure failSends(child, matches)
 * @usage failSends(child, (m) => m.t === 'heap'); // every heap question fails, the rest are sent
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import type { ChildProcess } from 'node:child_process';

type Sent = { t?: string };

/** From now on every message `matches` accepts fails with write EPIPE. Returns how many have failed. */
export function failSends(child: ChildProcess, matches: (message: Sent) => boolean): () => number {
  let failed = 0;
  const send = child.send.bind(child) as (...args: unknown[]) => boolean;
  child.send = ((...args: unknown[]): boolean => {
    if (!matches(args[0] as Sent)) return send(...args);
    failed++;
    const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' });
    const callback = args.slice(1).find((a) => typeof a === 'function') as ((e: Error) => void) | undefined;
    process.nextTick(() => { if (callback) callback(err); else child.emit('error', err); });
    return false;
  }) as ChildProcess['send'];
  return () => failed;
}
