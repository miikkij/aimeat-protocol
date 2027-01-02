/**
 * @file src/services/component/replace-part.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Put the new version of a package's part in the place of the installed one: read what the owner
 *   set on it, delete it, register the new version with that, and put the old one back when the registration
 *   fails (internal/kept-part.ts). The delete comes first because the storage refuses a name that is taken.
 *
 *   What the owner set since the install stays, as a redeploy in place keeps it: who may open and see an app,
 *   who may read a CSM, a skill or a record they closed, that an extension or a cortex is switched off, and an
 *   extension's config and its unattended reach (internal/replaced-part.ts).
 *
 *   A cortex part is installed, replaced and removed when no other change of the same cortex runs
 *   (partInTurn; services/cortex/one-at-a-time.ts), so its visibility is read and written without another
 *   change between. Neither registerComponent nor deleteComponent takes that turn: their callers do, once.
 * @structure partInTurn(deps, types, { name, owner }, work) · replacePart(deps, part)
 * @usage
 *   const { result, stays } = await replacePart({ storage, config }, { existing, pkg, input });
 *   await partInTurn({ storage, config }, [type], { name: registeredAs, owner }, () => registerComponent(storage, input));
 * @version-history
 *   2027-01-02 — An MSM part of the account that is there counts as replaced, so msm.install_role is not asked.
 *   2026-12-29 — The config carried into the new version names every field its owner set (portion 92, H-1).
 *   v1.0.1 — 2026-12-28 — partInTurn takes the owner: a cortex's turn is per installing account.
 *   v1.0.0 — 2026-12-28 — Out of packages/install/internal/package-migrate.ts, with the old version put back
 *     after a failed registration, and one change of a cortex at a time (security review portion 87, C-2, C-4).
 */
import type { AimeatConfig } from '../../config.js';
import type { InstalledComponent, PackageComponentType, Storage } from '../../storage/interface.js';
import { accountsNow, ACCOUNT_GONE, AccountGoneError } from '../account/late-write.js';
import { schemaLocksOf } from '../cortex/activation.js';
import { cortexOneAtATime } from '../cortex/one-at-a-time.js';
import { carryFirstUseKeep, keepsPreAuditFirstUse } from '../extension/first-use-keep.js';
import { operatorNodeWideLocks } from '../schema-lock/place.js';
import { parseSkillVisibility, skillVisibilityOf, type SkillVisibility } from '../skill/audience.js';
import { manifestKey } from '../skill/refs.js';
import { setSkillVisibility } from '../skills.js';
import { logger } from '../../utils/logger.js';
import { withOwnerMarks } from './extension-config.js';
import { deleteKeepingPart } from './internal/kept-part.js';
import type { MayRemove } from './internal/memory-part-removal.js';
import { recordsClosedByOwner } from './internal/replaced-part.js';
import { registerComponent, type ComponentRegistrationInput, type ComponentRegistrationResult } from './registrar.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Run `work` on the part `name` of `owner`: when it is a cortex, only when no other change of that cortex runs. */
export function partInTurn<T>(
  deps: Deps, types: ReadonlyArray<PackageComponentType | undefined>, part: { name: string; owner: string }, work: () => Promise<T>,
): Promise<T> {
  return types.includes('cortex') ? cortexOneAtATime(deps, { name: part.name, installedBy: part.owner }, work) : work();
}

export interface ReplacePartInput {
  /** The part the install has under the name, when it has one. */
  existing: Pick<InstalledComponent, 'type'> | undefined;
  pkg: { config: AimeatConfig; groupId: string; instanceId: string; mayRemove?: MayRemove };
  /** The registration of the new version. What it takes over from the old one is read here. */
  input: ComponentRegistrationInput;
  /** The content of this part in the installed package version: it tells a setting of the owner from the package's own. */
  installedContent?: string;
}

/** The registration's answer, and whether the installed part is still there, as it was, after a failed one. */
export async function replacePart(deps: Deps, part: ReplacePartInput): Promise<{ result: ComponentRegistrationResult; stays: boolean }> {
  const { type, registeredAs, owner } = part.input;
  return partInTurn(deps, [type, part.existing?.type], { name: registeredAs, owner }, () => replaceNow(deps, part));
}

/** Give the new version of a skill the visibility its owner gave the old one. An organism the owner has left keeps it the owner's alone. */
async function skillShared({ storage, config }: Deps, name: string, visibility: SkillVisibility, owner: string): Promise<void> {
  try {
    await setSkillVisibility(storage, config, 'user', name, visibility, owner);
  } catch (err) {
    logger.warn('replace-part: the skill stays visible to its owner alone', { name, owner, visibility, error: String(err) });
  }
}

async function replaceNow(deps: Deps, { existing, pkg, input, installedContent }: ReplacePartInput): Promise<{ result: ComponentRegistrationResult; stays: boolean }> {
  const { storage, config } = deps;
  const { type, registeredAs, owner, ownerGaii } = input;
  const accounts = input.accounts ?? await accountsNow(storage, owner);
  // An extension's config is the owner's (the install config, secrets included), so it is read before the
  // delete and carried into the replacement. Nor are the operator's node-wide structure locks there to be
  // read after the delete.
  const previousExtension = existing?.type === 'extension' ? await storage.getExtension(registeredAs) : null;
  const previousCortex = existing?.type === 'cortex' ? await storage.getCortexExtension(registeredAs) : null;
  const nodeWideLocks = previousCortex ? await operatorNodeWideLocks(storage, config.nodeId, owner, schemaLocksOf(previousCortex)) : undefined;
  const previousCsm = existing?.type === 'csm' ? await storage.getCsm(registeredAs) : null;
  const previousSkill = existing?.type === 'skill' ? await storage.getMemory(ownerGaii, manifestKey(registeredAs)) : null;
  const closedRecords = existing ? await recordsClosedByOwner(storage, { type: existing.type, registeredAs, ownerGhii: ownerGaii, installedContent }) : undefined;
  // Whether the part is there now: the replacement of a part that is there adds nothing to what the account
  // holds, and after the delete nobody can tell.
  const replaces = existing?.type === type && (!!previousExtension || !!previousCortex
    || (type === 'msm' && (await storage.getMsm(registeredAs))?.registeredBy === owner)
    || (type === 'app' && await storage.getLatestVersionNumber(ownerGaii, registeredAs) > 0));
  const old = existing
    ? await deleteKeepingPart(deps, { type: existing.type, registeredAs, ownerGhii: ownerGaii, pkg, next: { type, content: input.content } }) : null;

  const failed = (err: unknown): ComponentRegistrationResult => ({
    success: false, componentId: input.componentId, registeredAs, error: err instanceof Error ? err.message : String(err),
    ...(err instanceof AccountGoneError ? { refusal: { status: err.status, code: err.code, message: err.message } } : {}),
  });
  const result = await registerComponent(storage, {
    ...input, accounts,
    ...(previousExtension?.config
      ? { previousConfig: withOwnerMarks(previousExtension, installedContent, { config, owner, appNames: input.packageContext?.appNames }) } : {}),
    ...(nodeWideLocks ? { nodeWideLocks } : {}),
    ...(previousCortex ? { replacedCortex: previousCortex } : {}),
    ...(replaces ? { replaces } : {}),
    replacedPart: { app: old?.app, extension: previousExtension ?? undefined, csm: previousCsm ?? undefined, closedRecords },
    odpsFrom: { ...input.odpsFrom, replaced: previousExtension },
  }).catch(failed);

  if (!result.success) {
    if (result.refusal?.code === ACCOUNT_GONE || !old) return { result, stays: false };
    try {
      return { result, stays: await old.putBack(accounts) };
    } catch (err) {
      return { result: failed(err), stays: false };
    }
  }
  // A reinstall of byte-identical extension code keeps the old-code first-use mark the replaced record
  // carried; changed code does not (services/extension/first-use-keep.ts).
  if (previousExtension && !result.skipped && keepsPreAuditFirstUse(previousExtension.config)) {
    const fresh = await storage.getExtension(registeredAs);
    const kept = fresh ? carryFirstUseKeep(fresh.config ?? {}, fresh.actions, previousExtension) : null;
    if (fresh && kept && keepsPreAuditFirstUse(kept)) await storage.updateExtension(registeredAs, { config: kept });
  }
  const level = previousSkill && type === 'skill' && !result.skipped ? parseSkillVisibility(skillVisibilityOf(previousSkill)) : null;
  if (level && level !== 'owner') await skillShared(deps, registeredAs, level, owner);
  return { result, stays: false };
}
