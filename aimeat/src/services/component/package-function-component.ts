/**
 * @file src/services/component/package-function-component.ts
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
 *   already has a function of that name that no install of this package made, the component is skipped
 *   and named in the install's warnings, as a skill is. The package's copy carries `package:<group id>`
 *   and one `install:<instance id>` for each install that uses it: two installs of one package share the
 *   copy, because one account holds one function of a name. An update publishes its new version on the
 *   copy, a removal or a rollback takes only its own install's tag, and the copy goes with the last one.
 *
 *   Content: the definition as JSON, in the shape aimeat_capabilities_create takes in `function`.
 * @structure FUNCTION_TAG_PREFIX · functionComponentName · functionComponentProblems · registerFunctionComponent ·
 *   fetchFunctionComponentContent · deleteFunctionComponent · joinFunctionComponent
 * @version-history
 *   2026-12-28 — joinFunctionComponent: an install whose update failed uses its copy again
 *     (internal/kept-part.ts; security review portion 87).
 *   2026-12-25 — registerFunctionComponent takes the installing account as the install read it
 *     (services/account/late-write.ts; security review portion 60).
 *   v1.2.0 — 2026-12-12 — A copy carries each install that uses it (`install:<instance id>`): a second install, or one that lost a race, joins it, a
 *     removal or a rollback takes only its own tag, and the copy goes with the last (change-prover run on phase 5).
 *   v1.1.0 — 2026-12-12 — A component's own tags may not start with `package:` (security review of phase 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import type { AccountsNow } from '../account/late-write.js';
import { checkDefinition, compareSemver, functionRef, withDefaults, type AiFunctionDefinition, type AiFunctionRecord } from '../ai-functions-record/definition.js';
import { createFunctionCapability, updateFunctionCapability, deleteFunctionCapability } from '../ai-functions/ops.js';
import { readFunction, functionRecords } from '../ai-functions-record/store.js';

export const FUNCTION_TAG_PREFIX = 'package:';
/**
 * The tag naming each install that uses a copy, beside the package's. One account holds one function of
 * a name, so two installs of one package share the copy: each adds its tag, a removal takes only its
 * own, and the copy goes when no install of the package uses it any more.
 */
export const INSTALL_TAG_PREFIX = 'install:';

const packageTag = (ctx: { groupId: string }) => `${FUNCTION_TAG_PREFIX}${ctx.groupId}`;
const installTag = (ctx: { instanceId: string }) => `${INSTALL_TAG_PREFIX}${ctx.instanceId}`;
const currentTags = (rec: AiFunctionRecord): string[] => {
  const cur = rec.versions.find(v => v.version === rec.current)?.def;
  return cur ? withDefaults(cur).tags : [];
};
/** A copy some install of this package made. */
const isPackageCopy = (rec: AiFunctionRecord, ctx: { groupId: string }): boolean => currentTags(rec).includes(packageTag(ctx));

/** Rewrite the current version's install tags in place: add or take one install's tag. Answers the tags after. */
async function setInstallTag(storage: Storage, ownerGaii: string, name: string, tag: string, present: boolean): Promise<string[]> {
  let after: string[] = [];
  await functionRecords(storage).update(ownerGaii, name, live => {
    if (!live) throw new Error(`the function ${name} went while its install tag was written`);
    const versions = live.versions.map(v => {
      if (v.version !== live.current) return v;
      const tags = v.def.tags.filter(t => t !== tag);
      after = present ? [...tags, tag] : tags;
      return { ...v, def: { ...v.def, tags: after } };
    });
    return { ...live, versions, updatedAt: new Date().toISOString() };
  });
  return after;
}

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
  if (def.tags.some(t => t.startsWith(FUNCTION_TAG_PREFIX) || t.startsWith(INSTALL_TAG_PREFIX))) return { ok: false, error: `RESERVED_TAG: a packaged function carries no tag starting with "${FUNCTION_TAG_PREFIX}" or "${INSTALL_TAG_PREFIX}"; the install writes those tags itself.` };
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
  input: { config: AimeatConfig; ownerGaii: string; content: string; packageContext?: { groupId: string; instanceId: string }; dryRun?: boolean; accounts?: AccountsNow },
): Promise<{ ok: true; skipped?: string; name: string } | { ok: false; error: string }> {
  const ctx = input.packageContext;
  if (!ctx) return { ok: false, error: 'FUNCTION_NEEDS_PACKAGE: a function component installs only as part of a package install' };
  const parsed = parseComponent(input.content);
  if (!parsed.ok) return parsed;
  const ownerName = localAccountName(input.ownerGaii);
  const mine = installTag(ctx);
  let existing = await readFunction(storage, input.ownerGaii, parsed.def.name);
  // The person's own function of the name stays theirs (a skill's rule).
  const own = () => ({ ok: true as const, name: parsed.def.name, skipped: `The AI function ${functionRef(ownerName, parsed.def.name)} is your own, so this package did not replace it.` });
  if (existing && !isPackageCopy(existing, ctx)) return own();
  if (input.dryRun) return { ok: true, name: parsed.def.name };
  const deps = { storage, config: input.config, ...(input.accounts ? { accounts: input.accounts } : {}) };
  // The installer in person: the copy is theirs, and it asks no word a person does not hold.
  const writer = { gaii: input.ownerGaii, isOperator: false, aiAllowed: false, holds: () => true };
  if (!existing) {
    const tags = [...new Set([...parsed.def.tags, packageTag(ctx), mine])];
    const made = await createFunctionCapability(deps, writer, { name: parsed.def.title, summary: parsed.def.summary, visibility: 'private', function: { ...parsed.raw, tags } }, 'active');
    if (made.ok) return { ok: true, name: parsed.def.name };
    if (made.code !== 'FUNCTION_EXISTS' && made.code !== 'CAPABILITY_EXISTS') return { ok: false, error: `${made.code}: ${made.message}` };
    // Another install of this package made it between the read and the write: this install shares that copy (change-prover run on phase 5).
    existing = await readFunction(storage, input.ownerGaii, parsed.def.name);
    if (!existing) return { ok: false, error: `${made.code}: ${made.message}` };
    if (!isPackageCopy(existing, ctx)) return own();
  }
  // The package's copy: a newer version is published on it, keeping every install that uses it; otherwise this install joins it.
  const users = currentTags(existing).filter(t => t.startsWith(INSTALL_TAG_PREFIX));
  if (compareSemver(parsed.def.version, existing.current) > 0) {
    const cap = await storage.getCapability(functionRef(ownerName, parsed.def.name));
    if (!cap) return { ok: false, error: `FUNCTION_ROW_GONE: the row of ${functionRef(ownerName, parsed.def.name)} is gone` };
    const tags = [...new Set([...parsed.def.tags, packageTag(ctx), ...users, mine])];
    const published = await updateFunctionCapability(deps, writer, cap, { function: { ...parsed.raw, tags } }, (_v, requested) => requested);
    return published.ok ? { ok: true, name: parsed.def.name } : { ok: false, error: `${published.code}: ${published.message}` };
  }
  if (!users.includes(mine)) await setInstallTag(storage, input.ownerGaii, parsed.def.name, mine, true);
  return { ok: true, name: parsed.def.name };
}

/**
 * The content of an installed function as a component carries it: its current definition, without the
 * package's own tag, so composing a package from it and comparing it in an update read the same bytes.
 */
export async function fetchFunctionComponentContent(storage: Storage, name: string, ownerGaii: string): Promise<string | null> {
  const rec = await readFunction(storage, ownerGaii, name);
  const cur = rec?.versions.find(v => v.version === rec.current)?.def;
  if (!cur) return null;
  return JSON.stringify({ ...cur, tags: cur.tags.filter(t => !t.startsWith(FUNCTION_TAG_PREFIX) && !t.startsWith(INSTALL_TAG_PREFIX)) });
}

/** This install uses the package's copy again, after deleteFunctionComponent took it off. */
export async function joinFunctionComponent(storage: Storage, ownerGaii: string, name: string, pkg: { groupId: string; instanceId: string }): Promise<void> {
  const rec = await readFunction(storage, ownerGaii, name);
  if (rec && isPackageCopy(rec, pkg) && !currentTags(rec).includes(installTag(pkg))) await setInstallTag(storage, ownerGaii, name, installTag(pkg), true);
}

/**
 * Take this install off the package's copy of a function: the copy goes when no other install of the
 * package uses it, and stays for the one that does. A copy this install does not use is not touched.
 */
export async function deleteFunctionComponent(
  storage: Storage, config: AimeatConfig, name: string, ownerGaii: string, pkg: { groupId: string; instanceId: string },
): Promise<boolean> {
  const rec = await readFunction(storage, ownerGaii, name);
  if (!rec || !isPackageCopy(rec, pkg) || !currentTags(rec).includes(installTag(pkg))) return false;
  const after = await setInstallTag(storage, ownerGaii, name, installTag(pkg), false);
  if (after.some(t => t.startsWith(INSTALL_TAG_PREFIX))) return true;
  const cap = await storage.getCapability(functionRef(localAccountName(ownerGaii), name));
  if (!cap) return false;
  const out = await deleteFunctionCapability({ storage, config }, { gaii: ownerGaii, isOperator: false }, cap);
  return out.ok;
}
