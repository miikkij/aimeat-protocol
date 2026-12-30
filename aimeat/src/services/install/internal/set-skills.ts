/**
 * @file src/services/install/internal/set-skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The skills of a set's packages that ask to be read by the members of the organism the
 *   set makes: what the plan says about them, and the share once the organism exists.
 *
 *   WHY. A package skill installs as the owner's alone (package-skill-component.ts), yet a set that
 *   makes a shared place tells every member's AI to load its skills (Corp Pack's staff workspace, the
 *   fourth chat walk, C5, 14.12.2026). The members' AI could not read them, and the chat opened them
 *   one by one with aimeat_skill_update. A skill component now asks for it with
 *   `meta.skill.visibility: "organism"` and `meta.skill.organism: "<organism key>"`, the key a bundle
 *   agent names its organism by; with no key, the set's only organism.
 *
 *   ONCE, AND THE OWNER'S CHOICE STANDS. The share runs after the set makes its organisms, because the
 *   packages install first. Each skill is decided once and the record keeps it (`skills_shared`), so
 *   installing the set again never undoes what the owner set since, and a package update keeps the
 *   skill's visibility (package-skill-component.ts). Only a skill this install published and still
 *   the owner's alone is shared; one the owner already opened or closed is left as it is. Never wider
 *   than the organism: a package cannot make a skill public.
 * @structure SkillShareStep · SkillForMembers · skillsForMembers() · shareSetSkills()
 * @usage
 *   plan.skills_for_members = skillsForMembers(groupId, components, bundle, names);
 *   await shareSetSkills(deps, owner, bundle, record);   // after createOrganisms
 * @version-history
 *   2026-12-30 — A stored manifest is read through readSkillManifest (security review portion 98).
 *   v1.0.0 — 2026-12-14 — Initial (fourth chat walk C5; wish-fourth-walk-platform-findings-memory-owner-scope-app-without).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, PackageComponent } from '../../../storage/interface.js';
import type { InstallBundle } from '../../install-set/set-spec.js';
import type { CreatedOrganisms } from './set-people.js';
import { readSkillManifest } from '../../skill/types.js';
import { SkillAccessError } from '../../skill-record/errors.js';
import { skillOrganismRequestOf, skillComponentName } from '../../component/package-skill-component.js';
import { setSkillVisibility } from '../../skills.js';
import { manifestKey } from '../../skill/refs.js';
import { skillVisibilityOf } from '../../skill/audience.js';

/** One skill's share, as the set's record keeps it, by `<group id>/<skill name>`. */
export interface SkillShareStep {
    group_id: string; skill: string;
    /** The organism key it asked for ('' when it named none and the set has no single organism). */
    organism: string;
    organism_id?: string;
    /** `shared`: its members' AI may read it now. `kept`: it stays as it was, `detail` says why. */
    result: 'shared' | 'kept' | 'error';
    detail?: string;
}

/** A skill the plan says the members of a place will read, or why it stays the owner's alone. */
export interface SkillForMembers { group_id: string; skill: string; organism: string; place?: string; note: string }

/** The organism key a request resolves to in `bundle`, or null. */
function organismKeyFor(request: { organism: string | null }, bundle: InstallBundle): string | null {
    if (request.organism) return bundle.organisms.some(o => o.key === request.organism) ? request.organism : null;
    return bundle.organisms.length === 1 ? bundle.organisms[0]!.key : null;
}

const notInSet = (asked: string | null) => asked
    ? `It asks for the place "${asked}", which this set does not make, so it stays visible to you alone.`
    : 'It asks for the place the set makes, and this set makes none or several, so it stays visible to you alone.';

/** For a plan: each skill of one package that the install shares with the members of a place. */
export function skillsForMembers(groupId: string, components: PackageComponent[], bundle: InstallBundle, names: Record<string, unknown>): SkillForMembers[] {
    const out: SkillForMembers[] = [];
    for (const c of components.filter(k => k.type === 'skill')) {
        const request = skillOrganismRequestOf(c.meta);
        if (!request) continue;
        const skill = skillComponentName(c.content) ?? c.label;
        const key = organismKeyFor(request, bundle);
        if (!key) { out.push({ group_id: groupId, skill, organism: request.organism ?? '', note: notInSet(request.organism) }); continue; }
        const named = names[key];
        const place = typeof named === 'string' && named.trim() ? named.trim() : bundle.organisms.find(o => o.key === key)!.name;
        out.push({ group_id: groupId, skill, organism: key, place,
            note: `The AI of every member of "${place}" may read this guide. It is never public, and you can make it yours alone again.` });
    }
    return out;
}

/** The record fields this step reads and writes (set-apply.ts AppliedRecord). */
interface ShareRecord {
    organisms: CreatedOrganisms;
    packages: Record<string, { group_id: string; instance_id?: string }>;
    skills_shared?: Record<string, SkillShareStep>;
}

/**
 * Share each skill the set's packages ask for with its organism, once. Runs after the organisms exist;
 * what it decided is in `record.skills_shared`, which the next install of the set reads.
 */
export async function shareSetSkills(
    deps: { storage: Storage; config: AimeatConfig }, owner: string, bundle: InstallBundle, record: ShareRecord,
): Promise<void> {
    const { storage, config } = deps;
    const ownerGaii = `${owner}@${config.nodeId}`;
    const put = (id: string, step: SkillShareStep) => { record.skills_shared = { ...(record.skills_shared ?? {}), [id]: step }; };
    for (const step of Object.values(record.packages)) {
        const instance = step.instance_id ? await storage.getInstance(step.instance_id) : null;
        const pkg = instance ? await storage.getPackage(instance.packageRecordId) : null;
        if (!instance || !pkg) continue;
        for (const comp of pkg.components.filter(c => c.type === 'skill')) {
            const request = skillOrganismRequestOf(comp.meta);
            const installed = instance.installedComponents.find(c => c.componentId === comp.id && c.type === 'skill');
            if (!request || !installed) continue;
            const name = installed.registeredAs;
            const id = `${step.group_id}/${name}`;
            if (record.skills_shared?.[id]) continue;
            const key = organismKeyFor(request, bundle);
            const orgId = key ? record.organisms[key]?.id : undefined;
            const base = { group_id: step.group_id, skill: name, organism: key ?? request.organism ?? '' };
            if (!key || !orgId) { put(id, { ...base, result: 'kept', detail: notInSet(request.organism) }); continue; }
            const manifest = await storage.getMemory(ownerGaii, manifestKey(name));
            if (!manifest || readSkillManifest(manifest)?.fromPackage?.instanceId !== instance.id) {
                put(id, { ...base, organism_id: orgId, result: 'kept', detail: 'This install did not publish the skill of that name, so it is left as it is.' });
                continue;
            }
            if (skillVisibilityOf(manifest) !== 'owner') {
                put(id, { ...base, organism_id: orgId, result: 'kept', detail: `Its visibility is already ${skillVisibilityOf(manifest)}, which the owner chose.` });
                continue;
            }
            try {
                await setSkillVisibility(storage, config, 'user', name, `organism:${orgId}`, owner);
                put(id, { ...base, organism_id: orgId, result: 'shared' });
            } catch (err) {
                if (!(err instanceof SkillAccessError)) throw err;
                put(id, { ...base, organism_id: orgId, result: 'error', detail: `${err.code}: ${err.message}` });
            }
        }
    }
}
