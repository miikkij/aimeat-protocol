/**
 * @file public/js/paced-reload.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a page that shows many lists reads them again after live events. A busy node sends an
 *   event every second or two, and each read of such a page is tens of requests.
 *
 *   The first event starts a short wait, and the events that come during it join it. A later event never moves
 *   the read further away: with events coming all the time, the page would then never be read again. After a
 *   read there is a pause, so the page is also at rest between reads. An event during a read gives one more.
 * @structure pacedReload(read, { waitMs, pauseMs }) → { soon(), stop() }
 * @usage
 *   const reload = pacedReload(() => loadAll(true), { waitMs: 1500, pauseMs: 10_000 });
 *   onUpdate(reload.soon);   // and reload.stop() when the page goes
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial, from the timers the admin page and the workspace views had of their own.
 */
import { swallowed } from '/js/swallowed.js';

/**
 * @param {() => Promise<unknown>} read
 * @param {{ waitMs: number, pauseMs: number }} pace
 * @returns {{ soon: () => void, stop: () => void }}
 */
export function pacedReload(read, { waitMs, pauseMs }) {
  let timer = /** @type {ReturnType<typeof setTimeout> | null} */ (null);
  let reading = false;
  let again = false;
  let stopped = false;
  /** No read begins before this moment. */
  let notBefore = 0;

  async function run() {
    timer = null;
    reading = true;
    try { await read(); } catch (err) { swallowed('paced-reload', err); }
    reading = false;
    notBefore = Date.now() + pauseMs;
    if (again) { again = false; soon(); }
  }

  function soon() {
    if (stopped || timer) return;
    if (reading) { again = true; return; }
    timer = setTimeout(run, Math.max(waitMs, notBefore - Date.now()));
  }

  return {
    soon,
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; },
  };
}
