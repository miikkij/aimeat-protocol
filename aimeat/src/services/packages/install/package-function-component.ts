/**
 * @file src/services/packages/install/package-function-component.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package's `function` component: one AI function, carried as its definition and made
 *   in the installer's own account at install (AI functions phase 5, spec doc-mxjp18xajruw section 20).
 *   Install, update, removal and the package's fork, zip and dependency machinery then work for a
 *   function as for every other part, with no mechanism of its own.
 *
 *   WHAT TRAVELS. A prompt function only: a workflow or an extension body and a `calls` lock name parts
 *   of the composer's own account, which another account does not have. It runs as its caller and the
 *   caller pays, so a new person with no AI key of their own runs it on the node's starter allowance on
 *   their first day and on their own AI after it (section 20: "on a person's first day the node pays").
 *   A payer other than the caller and running in the owner's name are the installer's own decisions,
 *   made on their own copy afterwards, never a package's.
 *
 *   THE INSTALLER'S OWN FUNCTION WINS. A function name is unique in one account. When the installer
 *   already has a function of that name that no install of this package made, the component is
 *   skipped and named in the install's warnings, as a skill is. The function a package makes carries
 *   the tag `package:<group id>`; an update publishes its new version on that copy, and a removal
 *   deletes only a copy carrying the tag.
 *
 *   Content: the definition as JSON, in the shape aimeat_capabilities_create takes in `function`.
 * @structure FUNCTION_TAG_PREFIX · functionComponentName · functionComponentProblems · registerFunctionComponent ·
 *   fetchFunctionComponentContent · deleteFunctionComponent
 * @version-history
 *   v1.1.0 — 2026-12-12 — A component's own tags may not start with `package:` (security review of phase 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { checkDefinition, compareSemver, functionRef, withDefaults, type AiFunctionDefinition } from '../../ai-functions/definition.js';
import { createFunctionCapability, updateFunctionCapability, deleteFunctionCapability } from '../../ai-functions/ops.js';
import { readFunction } from '../../ai-functions/store.js';

export const FUNCTION_TAG_PREFIX = 'package:';

/** The definition a component carries, or why it cannot travel. */
function parseComponent(content: string): { ok: true; def: AiFunctionDefinition; raw: Record<string, unknown> } | { ok: false; error: string } {
  let raw: unknown;
  try { raw = JSON.parse(content); } catch (err) { return { ok: false, error: `INVALID_FUNCTION: the content is not JSON (${String(err).slice(0, 80)})` }; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'INVALID_FUNCTION: the content is the function definition, a JSON object.' };
  const checked = checkDefinition(raw);
  if (!checked.ok) return { ok: false, error: `${checked.code}: ${checked.message}` };
  const def = checked.value;
  // The tag that says which package made a copy is the install's to write, never the content's: a
  // package could otherwise claim another package's function (security review of phase 5).
  if (def.tags.some(t => t.startsWith(FUNCTION_TAG_PREFIX))) return { ok: false, error: `RESERVED_TAG: a packaged function carries no tag starting with "${FUNCTION_TAG_PREFIX}"; the install writes that tag itself.` };
  if (def.body.kind !== 'prompt') return { ok: false, error: 'FUNCTION_NOT_PORTABLE: a packaged function has a prompt body; a workflow or an extension body names parts of the composer\'s own account.' };
  if (def.calls.length) return { ok: false, error: 'FUNCTION_NOT_PORTABLE: a packaged function calls no other function; its lock names functions of the composer\'s own account.' };
  if (def.runAs.allowed.includes('owner')) return { ok: false, error: 'FUNCTION_NOT_PORTABLE: a packaged function runs as its caller; running in the owner\'s name is the installer\'s own decision.' };
  if (def.payers.allowed.some(p => p !== 'caller')) return { ok: false, error: 'FUNCTION_NOT_PORTABLE: a packaged function is paid by its caller; another payer is the installer\'s own decision.' };
  if (def.visibility.grants.length || def.visibility.bindings.length) return { ok: false, error: 'FUNCTION_NOT_PORTABLE: a packaged function names no grant or binding; those name the composer\'s own people and apps.' };
  return { ok: true, def, raw: raw as Record<string, unknown> };
}

/** The name an installed copy keeps: the function's own, which its id aifn:<owner>/<name> is made of. */
export function functionComponentName(content: string): string | null {
  // A content that cannot travel has no name here; the validation and the registration refuse it with its reason.
  const parsed = parseComponent(content);
  return parsed.ok ? parsed.def.name : null;
}

/** The problems validation names for a function component (package-validate.ts). */
export function functionComponentProblems(id: string, content: string): string[] {
  const parsed = parseComponent(content);
  return parsed.ok ? [] : [`"${id}": ${parsed.error}`];
}

/** Make the function in the installer's account, or publish its newer version on this package's copy. */
export async function registerFunctionComponent(
  storage: Storage,
  input: { config: AimeatConfig; ownerGaii: string; content: string; packageContext?: { groupId: string }; dryRun?: boolean },
): Promise<{ ok: true; skipped?: string; name: string } | { ok: false; error: string }> {
  const ctx = input.packageContext;
  if (!ctx) return { ok: false, error: 'FUNCTION_NEEDS_PACKAGE: a function component installs only as part of a package install' };
  const parsed = parseComponent(input.content);
  if (!parsed.ok) return parsed;
  const tag = `${FUNCTION_TAG_PREFIX}${ctx.groupId}`;
  const def = { ...parsed.def, tags: [...new Set([...parsed.def.tags, tag])] };
  const ownerName = localAccountName(input.ownerGaii);
  const existing = await readFunction(storage, input.ownerGaii, def.name);
  const ours = existing ? withDefaults(existing.versions.find(v => v.version === existing.current)!.def).tags.includes(tag) : false;
  if (existing && !ours) {
    return { ok: true, name: def.name, skipped: `The AI function ${functionRef(ownerName, def.name)} is your own, so this package did not replace it.` };
  }
  if (input.dryRun) return { ok: true, name: def.name };
  const deps = { storage, config: input.config };
  // The installer in person: the copy is theirs, and it asks no word a person does not hold.
  const writer = { gaii: input.ownerGaii, isOperator: false, aiAllowed: false, holds: () => true };
  if (!existing) {
    const made = await createFunctionCapability(deps, writer, { name: def.title, summary: def.summary, visibility: 'private', function: { ...parsed.raw, tags: def.tags } }, 'active');
    return made.ok ? { ok: true, name: def.name } : { ok: false, error: `${made.code}: ${made.message}` };
  }
  // An update: a newer version of the package's function is published on this copy; the same or an older one changes nothing.
  if (compareSemver(def.version, existing.current) <= 0) return { ok: true, name: def.name };
  const cap = await storage.getCapability(functionRef(ownerName, def.name));
  if (!cap) return { ok: false, error: `FUNCTION_ROW_GONE: the row of ${functionRef(ownerName, def.name)} is gone` };
  const published = await updateFunctionCapability(deps, writer, cap, { function: { ...parsed.raw, tags: def.tags } }, (_v, requested) => requested);
  return published.ok ? { ok: true, name: def.name } : { ok: false, error: `${published.code}: ${published.message}` };
}

/**
 * The content of an installed function as a component carries it: its current definition, without the
 * package's own tag, so composing a package from it and comparing it in an update read the same bytes.
 */
export async function fetchFunctionComponentContent(storage: Storage, name: string, ownerGaii: string): Promise<string | null> {
  const rec = await readFunction(storage, ownerGaii, name);
  const cur = rec?.versions.find(v => v.version === rec.current)?.def;
  if (!cur) return null;
  return JSON.stringify({ ...cur, tags: cur.tags.filter(t => !t.startsWith(FUNCTION_TAG_PREFIX)) });
}

/** Remove the package's copy of a function: only one this package's install made. */
export async function deleteFunctionComponent(
  storage: Storage, config: AimeatConfig, name: string, ownerGaii: string, pkg: { groupId: string },
): Promise<boolean> {
  const rec = await readFunction(storage, ownerGaii, name);
  const cur = rec?.versions.find(v => v.version === rec.current)?.def;
  if (!rec || !cur || !withDefaults(cur).tags.includes(`${FUNCTION_TAG_PREFIX}${pkg.groupId}`)) return false;
  const cap = await storage.getCapability(functionRef(localAccountName(ownerGaii), name));
  if (!cap) return false;
  const out = await deleteFunctionCapability({ storage, config }, { gaii: ownerGaii, isOperator: false }, cap);
  return out.ok;
}
