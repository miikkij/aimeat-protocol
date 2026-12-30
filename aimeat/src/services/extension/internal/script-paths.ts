/**
 * @file src/services/extension/internal/script-paths.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One spelling of an extension's script path on both install routes. The ZIP install
 *   (services/upload/zip.ts) keys a file by its path under scripts/, the inline install by whatever the
 *   caller wrote, so a manifest whose action said `script: scripts/x.js` installed inline and was refused
 *   MISSING_SCRIPT from a ZIP, and one that said `x.js` did the opposite. The shared manifest builder
 *   (manifest.ts) now keys every script and rewrites every action's `script` the same way, so the key an
 *   action names is the key its code is stored and run under.
 * @structure scriptPathKey · normalizeScriptPaths
 * @usage const n = normalizeScriptPaths(scripts, actions); if ('refusal' in n) …; scripts = n.scripts;
 * @version-history
 *   2026-12-30 — A script named as a property every object has (`constructor`) is no duplicate
 *     (security review portion 98).
 *   v1.0.0 — 2026-12-21 — Initial (wish-extension-refusals-carry-status, part 3).
 */

/** A script path as both install routes key it: no leading `./`, no leading `scripts/`. */
export function scriptPathKey(path: string): string {
  return path.trim().replace(/^(?:\.\/)+/, '').replace(/^scripts\//, '');
}

/**
 * The scripts keyed by scriptPathKey, and every action's `script` rewritten to the same form. Two files
 * that become one key are refused: the build cannot say which one the author meant.
 */
export function normalizeScriptPaths(
  scripts: Record<string, string>, actions: Array<Record<string, unknown>>,
): { scripts: Record<string, string> } | { refusal: { status: 400; code: 'INVALID_MANIFEST'; message: string } } {
  const out: Record<string, string> = {};
  const from: Record<string, string> = {};
  for (const [key, content] of Object.entries(scripts)) {
    const k = scriptPathKey(key);
    if (Object.hasOwn(out, k)) {
      return { refusal: { status: 400, code: 'INVALID_MANIFEST',
        message: `Scripts "${from[k]}" and "${key}" are the same file "${k}" (a leading ./ or scripts/ is not part of a script's name); send one of them` } };
    }
    out[k] = content;
    from[k] = key;
  }
  for (const action of actions) action.script = scriptPathKey(action.script as string);
  return { scripts: out };
}
