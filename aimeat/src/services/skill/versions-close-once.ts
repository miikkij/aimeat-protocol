/**
 * @file src/services/skill/versions-close-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only step that closes the older versions of skills that were made private.
 *
 *   WHY. Until 2026-12-26 a change of who may read a skill left the kept copies of its versions at the
 *   level they were published with, so a skill taken back from the public still answered its older
 *   versions on the plain memory read.
 *
 *   WHAT IT ACTS ON. The skill's manifest says a narrower level than a version copy or a file of that
 *   same skill: the manifest is what the owner set last, and no owner setting names a copy or a file by
 *   itself, so the two together are the evidence. The copy gets the narrower level and keeps a note of its own, so it comes
 *   back when the owner makes the skill public again (skill/version-levels.ts). Every other skill is
 *   left as it is. The owner and their agents read every version as before.
 * @structure CLOSED_SKILL_VERSIONS_KEY · closeVersionsOfNarrowedSkillsOnce(storage, config)
 * @usage
 *   await closeVersionsOfNarrowedSkillsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   2026-12-30 — A skill that fails is logged and the rest are still closed (security review portion 98, V4-5).
 *   v1.0.0 — 2026-12-26 — security review portion 62 (F-07a9bb4b80).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { manifestsAcrossOwners } from './records.js';
import { MANIFEST_KEY_RE, filePrefix, versionPrefix } from './refs.js';
import { settleSkillLevels } from './version-levels.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const CLOSED_SKILL_VERSIONS_KEY = 'migrations.2026-12-26.closed-skill-versions';

const RECORD_RANK: Record<string, number> = { members: 1, public: 2 };
const wider = (a: string, b: string): boolean => (RECORD_RANK[a] ?? 0) > (RECORD_RANK[b] ?? 0);

/**
 * Close the version copies and files that are open to more people than their skill, once on this node. Throws when
 * a write fails, after the other skills are done, and then leaves no finished record, so the next start tries again.
 * @returns how many skills had one, or null on a node that ran the step before
 */
export async function closeVersionsOfNarrowedSkillsOnce(storage: Storage, config: AimeatConfig): Promise<{ skills: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, CLOSED_SKILL_VERSIONS_KEY);
  if (!claim) return null;
  let skills = 0;
  const failed: unknown[] = [];
  try {
    // As stored: a record that is no manifest still has version copies to close.
    for (const manifest of await manifestsAcrossOwners(storage, 'skills.', MANIFEST_KEY_RE, { asStored: true })) {
      if (manifest.visibility === 'public') continue;
      const name = MANIFEST_KEY_RE.exec(manifest.key)![1];
      // One account's records never keep another account's versions open.
      try {
        const parts = [
          ...await storage.listMemoryMeta(manifest.ownerGaii, { prefix: versionPrefix(name) }),
          ...await storage.listMemoryMeta(manifest.ownerGaii, { prefix: filePrefix(name) }),
        ];
        if (!parts.some(p => wider(p.visibility, manifest.visibility))) continue;
        await settleSkillLevels(storage, manifest.ownerGaii, name);
        skills++;
      } catch (err) {
        logger.warn('skills: the older versions of this skill were not closed; the next start tries again', { ownerGaii: manifest.ownerGaii, name, error: String(err) });
        failed.push(err);
      }
    }
    if (failed.length) throw failed[0];
    await claim.finish({ at: new Date().toISOString(), skills });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (skills) logger.info(`skills: older versions of ${skills} skill(s) that are no longer public were closed too`);
  return { skills };
}
