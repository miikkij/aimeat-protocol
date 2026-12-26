/**
 * @file test/helpers/whole-wait.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A wait whose end without the thing is what the test wants: "no frame comes within a
 *   second", "the change is seen within 15 seconds, not at the next full round". On a developer's
 *   machine every other wait goes on past its limit (patient-waits.ts); one inside wholeWait() keeps the
 *   limit written in the suite. Without that loader it only calls the function.
 * @structure wholeWait(fn)
 * @usage const none = await wholeWait(() => tunnel.waitForDeliver(800)); assert(none === null, ...)
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import type { PatientRuntime } from './patient-waits.ts';

export function wholeWait<T>(fn: () => T): T {
    const runtime = (globalThis as { __patientWaits?: PatientRuntime }).__patientWaits;
    return runtime ? runtime.whole(fn) : fn();
}
