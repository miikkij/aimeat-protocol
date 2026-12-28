/**
 * @file public/views/profile/data-wallet/deletion-choices.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of "Delete my account" (delete-account.js) that have no markup: what the page sends
 *   for the apps, and one read at a time of what the deletion does.
 *
 *   WHO GETS AN APP IS SENT AS IT WAS CHOSEN OR TYPED. An address of another server and an email address name
 *   nobody here, and the server refuses them. Cut to the part before the "@" they would name the account here
 *   that has the same first part.
 * @structure appChoices(rows, choices) → { apps, gives, missing } · oneAtATime(read) → { load, waiting }
 * @usage
 *   const { apps, gives, missing } = appChoices(plan.apps, choices);
 *   const { load, waiting } = oneAtATime(() => fetchPlan());
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial, from delete-account.js (security review portion 88).
 */

/**
 * What the person chose for the apps they have now. A choice for an app that is gone is left out, because
 * no row shows it and the person could not take it back.
 * @param {Array<{ filename: string }> | undefined} rows the apps of the plan the page shows
 * @param {Record<string, { will?: string, to?: string }>} choices
 * @returns {{ apps: Record<string, string | { give: string }>, gives: Array<{ app: string, to: string }>, missing: string | null }}
 *   `apps` as DELETE /v1/owners/:name takes it, `gives` who gets which app, and `missing` the app whose new
 *   owner is not chosen
 */
export function appChoices(rows, choices) {
  /** @type {Record<string, string | { give: string }>} */
  const apps = {};
  /** @type {Array<{ app: string, to: string }>} */
  const gives = [];
  for (const { filename: app } of rows || []) {
    const c = choices[app];
    if (!c?.will) continue;
    if (c.will !== 'give') { apps[app] = c.will; continue; }
    const to = (c.to || '').trim();
    if (!to) return { apps, gives, missing: app };
    apps[app] = { give: to };
    gives.push({ app, to });
  }
  return { apps, gives, missing: null };
}

/**
 * `read` never twice at the same time. A call made during a read gives one more after it, and calls made
 * while that one waits share it, so every call is answered by a read that began after it. `waiting` says
 * whether a read waits to begin: a change made now is in it.
 * @param {() => Promise<unknown>} read
 * @returns {{ load: () => Promise<unknown>, waiting: () => boolean }}
 */
export function oneAtATime(read) {
  /** @type {Promise<unknown>} */
  let last = Promise.resolve();
  let waits = false;
  return {
    load() {
      if (waits) return last;
      waits = true;
      const run = () => { waits = false; return read(); };
      last = last.then(run, run);
      return last;
    },
    waiting: () => waits,
  };
}
