/**
 * @file src/services/ai-functions/invoke-options.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three fields a call of an AI function takes beside `input` and `version`, read the
 *   same way by POST /v1/capabilities/:id/invoke and aimeat_capabilities_invoke: `dry_run` (no cache,
 *   a sandbox workflow, the trace answered), `compare_version` (a second version on the same input)
 *   and `check_output` (a pasted result checked against the output schema, no model call).
 * @structure functionOptionsOf(body)
 * @version-history
 *   v1.1.0 — 2026-12-12 — `model` and `pay: "me"` (phase 3: the caller's choices at Open and Adjustable).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */

const SEMVER_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
/** The largest pasted result a check reads, as text. */
const CHECK_MAX_CHARS = 200_000;

export type FunctionOptions = { dryRun?: boolean; compareVersion?: string; checkOutput?: unknown; model?: string; payMyself?: boolean };

/** The options, or the sentence that says which one is wrong. */
export function functionOptionsOf(body: Record<string, unknown> | undefined): { ok: true; value: FunctionOptions } | { ok: false; message: string } {
  const b = body ?? {};
  const out: FunctionOptions = {};
  if (b.dry_run !== undefined) {
    if (typeof b.dry_run !== 'boolean') return { ok: false, message: 'dry_run is true or false.' };
    if (b.dry_run) out.dryRun = true;
  }
  if (b.compare_version !== undefined) {
    if (typeof b.compare_version !== 'string' || !SEMVER_RE.test(b.compare_version)) return { ok: false, message: 'compare_version is a kept version of the function, MAJOR.MINOR.PATCH.' };
    out.compareVersion = b.compare_version;
  }
  if (b.check_output !== undefined) {
    let size: number;
    try { size = typeof b.check_output === 'string' ? b.check_output.length : JSON.stringify(b.check_output).length; } catch { return { ok: false, message: 'check_output does not serialise as JSON.' }; }
    if (size > CHECK_MAX_CHARS) return { ok: false, message: `check_output is at most ${CHECK_MAX_CHARS} characters.` };
    if (out.dryRun || out.compareVersion) return { ok: false, message: 'check_output runs nothing, so it takes neither dry_run nor compare_version.' };
    out.checkOutput = b.check_output;
  }
  // Phase 3: the caller's own model at Open (or one of the author's list at Adjustable), and paying itself.
  if (b.model !== undefined) {
    if (typeof b.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/.test(b.model)) return { ok: false, message: 'model is a model id as its provider names it.' };
    out.model = b.model;
  }
  if (b.pay !== undefined) {
    if (b.pay !== 'me') return { ok: false, message: 'pay takes "me": you pay for this run yourself, when the function lets a caller do so.' };
    out.payMyself = true;
  }
  return { ok: true, value: out };
}
