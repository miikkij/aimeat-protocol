/**
 * @file public/views/admin/owners-tab.restore.model.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the dialog that restores one account from a backup shows and sends, as functions of the
 *   server's answer (GET /v1/admin/owners/:name/restore). No page in it, so a unit test reads it.
 * @structure stageOf · total · requestOf · whose · countRows
 * @usage const stage = stageOf(view, again);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */

/** How many items of a list one request reads. */
export const PAGE = 100;

/**
 * What the dialog shows. The server keeps the comparison and the result for an hour, so a dialog that was
 * closed while the work went on opens at the result.
 * @param {any} view the server's answer
 * @param {boolean} again the operator chose to begin again
 * @returns {'choose'|'working'|'found'|'done'}
 */
export function stageOf(view, again) {
  if (view?.running) return 'working';
  if (again || !view || view.last_problem?.what === 'check') return 'choose';
  if (view.comparison) return 'found';
  return view.last_restore ? 'done' : 'choose';
}

/** The sum of the counts by kind. */
export const total = (counts) => Object.values(counts || {}).reduce((sum, n) => sum + n, 0);

/** The counts as rows, the largest first. */
export const countRows = (counts) => Object.entries(counts || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);

/**
 * The body of the restore.
 * @param {{ backup: string, password?: string, all: boolean, missing: ReadonlySet<string>, replace: ReadonlySet<string> }} chosen
 */
export function requestOf({ backup, password, all, missing, replace }) {
  return {
    backup, ...(password ? { password } : {}),
    missing: all ? 'all' : missing.size ? [...missing] : 'none',
    replace: [...replace],
  };
}

/** The agent whose record it is. Null for the person's own, an app's and an organism's, which their kind says. */
export function whose(holder) {
  const at = String(holder || '').indexOf('#');
  return at > 0 ? holder.slice(0, at) : null;
}
