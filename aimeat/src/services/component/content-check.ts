/**
 * @file src/services/component/content-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a component's content can be registered, asked before anything is deleted.
 * @structure validateComponentContent(type, content, registeredAs, config, owner)
 * @usage const check = validateComponentContent(type, content, name, await limitsFor(deps, ownerGhii), owner);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved out of registrar.ts unchanged, to keep that file under 800 lines.
 */
import type { AimeatConfig } from '../../config.js';
import type { PackageComponentType } from '../../storage/interface.js';
import { buildExtensionRecordFromManifest, EXT_NAME_PATTERN } from '../extension/manifest.js';
import { extensionPartsOf } from '../extension/component-content.js';

/**
 * Can this content be registered as this component type? Answers WITHOUT touching storage.
 *
 * The migration flow deletes the existing component and then registers the new one, which was safe
 * only while registration accepted anything. It does not any more: an extension component now goes
 * through the same manifest builder as POST /v1/extensions, so a caller-supplied `content` that the
 * builder refuses would leave the old component deleted and nothing in its place. Callers check
 * this first, before they delete.
 *
 * Only `extension` has anything to check today. Every other type returns ok, so a caller can run
 * this unconditionally.
 */
export function validateComponentContent(
  type: PackageComponentType,
  content: string,
  registeredAs: string,
  config: AimeatConfig,
  owner: string,
): { ok: true } | { ok: false; error: string } {
  if (type !== 'extension') return { ok: true };

  const parsed = extensionPartsOf(content);
  if (parsed.sharedProblem) return { ok: false, error: `INVALID_INPUT: ${parsed.sharedProblem}` };

  const built = buildExtensionRecordFromManifest(
    parsed.manifest ?? '', parsed.scripts ?? {}, config, owner, new Date().toISOString(), false,
  );
  if (!built.ok) return { ok: false, error: `${built.code}: ${built.message}` };
  if (!EXT_NAME_PATTERN.test(registeredAs)) {
    return { ok: false, error: `INVALID_NAME: "${registeredAs}" is not a valid extension name` };
  }
  return { ok: true };
}
