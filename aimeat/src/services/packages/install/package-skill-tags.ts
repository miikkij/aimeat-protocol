/**
 * @file services/packages/install/package-skill-tags.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-per-node start step: a skill a package install published names that install by
 *   its id (`fromPackage.instanceId`, package-skill-component.ts), and only that install removes it.
 *   Until 2026-12-05 the PostgreSQL provider let the column default give the install record a new id,
 *   so on PostgreSQL every skill published by an install, and not touched by an update since, named an
 *   id no record had, and removing the install left the skill behind. The provider now keeps the id the
 *   install chose; this step puts the stored id into the skills published before.
 *
 *   THE EVIDENCE (.claude/rules/backend.md, a migration acts only on positive evidence). A skill is
 *   given an install's id when its tag names an id that no install record has, and exactly one install
 *   of the tag's package, of the skill's owner, lists the skill among its components. When two installs
 *   of the same package list it, the tag stays as it is and the step counts it: the skill then stays
 *   when either install is removed, as it did before, and its owner removes it as any skill of their
 *   own. Nothing is deleted, and no skill changes anything but the id in its tag.
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (PACKAGE_SKILL_TAGS_KEY), before the node serves. A
 *   failed write releases the claim, so the next start runs it again; a skill retagged on the first
 *   try names a stored install and is skipped. On SQLite, which always kept the id, it changes nothing.
 * @structure PACKAGE_SKILL_TAGS_KEY · retagPackageSkillsOnce()
 * @usage await retagPackageSkillsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (the PostgreSQL createInstance id, package-dependencies.ts v1.1.0 work).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { SkillManifestValue } from '../../skills.js';
import { manifestKey } from '../../skill/refs.js';
import { claimOnceOnlyStep } from '../../once-only-step.js';
import { updateMemoryRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const PACKAGE_SKILL_TAGS_KEY = 'migrations.2026-12-05.package-skill-tags';

/** How many install records one read takes. */
const PAGE = 200;

interface Lister { id: string; groupId: string }

/**
 * Put the stored install id into the tag of every skill whose tag names an id no install has, on the
 * evidence above. Returns the counts, or null on a node that ran the step before.
 */
export async function retagPackageSkillsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ retagged: number; ambiguous: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, PACKAGE_SKILL_TAGS_KEY);
  if (!claim) return null;
  try {
    const ids = new Set<string>();
    // owner GHII + skill name -> the installs that list the skill.
    const listers = new Map<string, { owner: string; name: string; installs: Lister[] }>();
    for (let offset = 0; ; offset += PAGE) {
      const { instances } = await storage.listInstances({ limit: PAGE, offset });
      for (const inst of instances) {
        ids.add(inst.id);
        for (const c of inst.installedComponents ?? []) {
          if (c.type !== 'skill') continue;
          const at = `${inst.ownerGhii}\u0000${c.registeredAs}`;
          const entry = listers.get(at) ?? { owner: inst.ownerGhii, name: c.registeredAs, installs: [] };
          entry.installs.push({ id: inst.id, groupId: inst.packageGroupId });
          listers.set(at, entry);
        }
      }
      if (instances.length < PAGE) break;
    }

    let retagged = 0;
    let ambiguous = 0;
    for (const { owner, name, installs } of listers.values()) {
      let unsure = false;
      const written = await updateMemoryRecord(storage, owner, manifestKey(name), rec => {
        unsure = false;
        const value = rec?.value as SkillManifestValue | undefined;
        const tag = value?.fromPackage;
        if (!value || !tag || ids.has(tag.instanceId)) return UNCHANGED;
        const own = installs.filter(i => i.groupId === tag.groupId);
        if (own.length !== 1) { unsure = own.length > 1; return UNCHANGED; }
        return { value: { ...value, fromPackage: { ...tag, instanceId: own[0]!.id } } };
      });
      if (written) retagged++;
      if (unsure) ambiguous++;
    }

    await claim.finish({ at: new Date().toISOString(), retagged, ambiguous });
    if (retagged) logger.info(`${retagged} package skill(s) now name the install that published them`);
    if (ambiguous) logger.warn(`${ambiguous} package skill(s) are listed by two installs of one package and keep their tag; removing either install leaves the skill`);
    return { retagged, ambiguous };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
