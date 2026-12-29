/**
 * @file src/services/extension/public-memory-warning.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The install warning for a public action whose script writes memory with the public
 *   default. A public action (`public: true`) answers callers without an account, and ctx.memory.set
 *   writes a PUBLIC key unless the call passes `{ visibility: 'private' }` (internal/ctx.ts keeps that
 *   default for the extensions written against it). What such a caller sent then lands where every
 *   reader of the extension's public keys sees it. Kept beside manifest.ts, which calls it, so that file
 *   stays under the line limit.
 * @structure publicActionMemoryWarnings(actions, scripts)
 * @usage warnings.push(...publicActionMemoryWarnings(actions, scripts));
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G3).
 */

const MEMORY_SET_CALL = /\bctx\s*\.\s*memory\s*\.\s*set\s*\(/;

/**
 * One warning naming every script of a public action that calls ctx.memory.set and never names
 * `visibility`. Read as text: a script that names `visibility` anywhere is left to its author. A
 * warning, never a refusal; the public default itself stays.
 */
export function publicActionMemoryWarnings(actions: Array<Record<string, unknown>>, scripts: Record<string, string>): string[] {
  const hits = [...new Set(actions.filter(a => a.public === true).map(a => String(a.script)))]
    .filter(name => typeof scripts[name] === 'string' && MEMORY_SET_CALL.test(scripts[name]) && !/\bvisibility\b/.test(scripts[name]));
  if (!hits.length) return [];
  return [`${hits.join(', ')}: a public action's script calls ctx.memory.set with no visibility, and ctx.memory.set writes a PUBLIC key `
    + 'unless the call passes { visibility: \'private\' }. What a caller without an account sends (an answer, a name, an address) is then '
    + 'readable by every reader of this extension\'s public keys. Write it with ctx.memory.set(key, value, { visibility: \'private\' }); '
    + 'keep public only what you mean to publish.'];
}
