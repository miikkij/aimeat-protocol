/**
 * @file src/services/skill/publish-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish gate at the doors that make a user skill public (plan doc-mvcn6c7e4e5q,
 *   V4): POST /v1/skills, PATCH /v1/skills/:name, aimeat_skill_publish (inline and its ZIP upload)
 *   and aimeat_skill_update. A user skill is one person's operating guide; `public` lets anyone read
 *   it without signing in. An agent without publish:public (an app grant too when the gate covers
 *   apps) publishes or keeps the skill at the level it has, `owner` for a new one, and the owner gets
 *   a request to approve.
 *
 *   Node and workspace skills are not asked about: a node skill is the operator's, and a workspace
 *   skill is always read by its workspace.
 *
 *   Kept apart from skills.ts, which is close to the 800-line limit.
 * @structure SkillGateAsk · skillPublishAsk · boundSkillLevel · closedSkillLevel · userSkillState · fileSkillAsk
 * @usage
 *   const bound = await boundSkillLevel(ctx, gate, scope, visibility, owner, skillMd);  // a bound skill's default
 *   const closed = await closedSkillLevel(ctx, scope, bound.visibility, owner, { skillMd });  // closed node first
 *   const ask = skillPublishAsk(ctx, gate, scope, closed.visibility);  // before the first write
 *   if (ask?.kind === 'refused') → 403
 *   const summary = await publishSkill(..., { visibility: ask ? undefined : visibility });
 *   const asked = ask ? await fileSkillAsk(ctx, gate, ask, summary) : {};
 * @version-history
 *   2026-12-26 — A new skill bound to an unlisted app with an access code is kept to the owner: a public
 *     one put the app's name and its owner in the skill library (consumer accounts, open item 4).
 *   2026-12-26 — The request to make a skill public names the older versions that come back with it
 *     (version-levels.ts; security review portion 62, F-d4572fb810), and userSkillState answers when the
 *     skill was published.
 *   2026-12-26 — A new skill bound to an app only its owner opens is kept to the owner.
 *   2026-12-17 — boundSkillLevel: a new skill bound to an app the owner opened only to signed-in
 *     people takes 'members', and to one organism that organism (or 'owner' when the publisher is
 *     not in it), instead of 'public'; a named level and an app open to anyone keep what they had
 *     (decision d of security review portion 23). Existing skills keep their level.
 *   2026-12-14 — SkillGate (publish-requests/door.ts DoorGate): a skill upload whose token names the
 *     owner (an app grant's address) asks with the gate's answer the mint carried, so an app cannot
 *     make a skill public by upload where the inline publish files a request.
 *   v1.2.0 — 2026-11-21 — boundSkillLevel: a new user skill bound to an app and published with no
 *     visibility asks for 'public' (the app's guide is for its users), through the same gate.
 *   v1.1.0 — 2026-10-18 — closedSkillLevel: on a node that shows its content to signed-in accounts
 *     only, a user skill asked as public is stored at 'members' with PUBLIC_IS_SIGNED_IN_HERE (plan V1.6).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4).
 */
import type { AimeatConfig } from '../../config.js';
import { appListingOf, type Storage } from '../../storage/interface.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import type { PublishAsk } from '../publish-requests/ask.js';
import { fileAskForDoor, doorPublishAsk, type DoorAsk, type DoorGate } from '../publish-requests/door.js';
import { resolveSkillRef, formatSkillRef, SkillAccessError } from '../skills.js';
import { parseSkillMd } from './md.js';
import { SkillValidationError } from '../skill-record/errors.js';
import { signedInOnly } from '../../config/visibility.js';
import { closedNodeLevel, type ClosedNodeWarning } from '../closed-node-level.js';
import { BINDING_RE, bindingOwner, scopeOwnerGhii } from './refs.js';
import { versionsComingBack } from './version-levels.js';
import { publisherMayName, type SkillAudienceAccessor, type SkillVisibility } from './audience.js';
import { appAccessOf, resolveAppTarget } from '../app-record/access-facts.js';
import { resolveBindingRef } from '../app-record/app-ref.js';

export type SkillGateAsk = Extract<PublishAsk, { kind: 'ask' | 'refused' }>;
type Ctx = { storage: Storage; config: AimeatConfig };

/** The gate a skill door asks: the session itself, or the answer its upload address carries (door.ts). */
export type SkillGate = DoorGate;

/**
 * Ask the gate when a user skill is to become public from `current` (unknown on a publish, which
 * reads the level it keeps from the summary afterwards). Null: go ahead as asked.
 */
export function skillPublishAsk(
  ctx: Ctx, gate: SkillGate | undefined, scope: string, requested: unknown, current?: string,
): SkillGateAsk | null {
  if (!gate || scope !== 'user' || !isRaiseToPublic(current, requested)) return null;
  const ask = doorPublishAsk(ctx, gate);
  return ask.kind === 'allowed' ? null : ask;
}

/** The name SKILL.md declares, or undefined when it does not parse (the publish answers that itself). */
function declaredSkillName(skillMd: unknown): string | undefined {
  if (typeof skillMd !== 'string') return undefined;
  try {
    return parseSkillMd(skillMd).frontmatter.name;
  } catch (err) {
    // An invalid SKILL.md names no skill here; the publish that follows refuses it with its own 422.
    if (err instanceof SkillValidationError) return undefined;
    throw err;
  }
}

/** What a publish answer says when a bound skill took the public default. */
export const BOUND_SKILL_PUBLIC_NOTE =
  'This skill is bound to an app, so it is public: whoever uses the app, and their AI, can read it. To keep it to yourself, publish it with visibility "owner".';

/** What a publish answer says when a bound skill took the level of an app open to signed-in people. */
export const BOUND_SKILL_MEMBERS_NOTE =
  'This skill is bound to an app that only signed-in people of this node open, so the skill is readable by them too (visibility "members"). To make it public, publish it with visibility "public".';

/** What a publish answer says when a bound skill took the level of an app opened to one organism. */
export const BOUND_SKILL_ORGANISM_NOTE =
  'This skill is bound to an app that only the members of one organism open, so the skill is readable by them too (visibility "organism:<id>"). To make it public, publish it with visibility "public".';

/** What a publish answer says when the app is opened to an organism the publisher is not in. */
export const BOUND_SKILL_OWNER_NOTE =
  'This skill is bound to an app that only the members of one organism open, and you are not a member of it now, so the skill is kept to you (visibility "owner"). Name a visibility to change that.';

/** What a publish answer says when only the owner opens the bound app. */
export const BOUND_SKILL_OWNER_APP_NOTE =
  'This skill is bound to an app that only you open, so the skill is kept to you (visibility "owner"). Name a visibility to change that.';

/** What a publish answer says when the bound app is unlisted and has an access code. */
export const BOUND_SKILL_CODED_APP_NOTE =
  'This skill is bound to an app that is in no list and opens with an access code, so the skill is kept to you (visibility "owner"): a public skill would name the app in the skill library. Name a visibility to change that.';

/**
 * The level a publish asks for. A NEW user skill bound to an app (metadata.binding) and published
 * with no visibility asks for 'public', because it is the app's operating guide and is written for the
 * app's users. It then goes through the closed-node level and the publish gate like any 'public'. When
 * the app's own setting opens it only to signed-in people or to one organism, the skill takes the
 * level that admits the same people (boundAppAudienceLevel), not 'public'; an unlisted app with an access
 * code keeps it at 'owner'. An
 * explicit level, a skill already in the registry, a skill bound to no app and every other scope keep
 * what they asked for (undefined: the registry's default). A caller the gate would refuse outright
 * (nobody to ask) also keeps the default, so the default never refuses a publish that passed before.
 */
export async function boundSkillLevel<V>(
  ctx: Ctx, gate: SkillGate | undefined, scope: string, requested: V | undefined,
  owner: string | null | undefined, skillMd: unknown, accessor?: SkillAudienceAccessor,
): Promise<{ visibility: V | SkillVisibility | undefined; note?: string }> {
  if (requested !== undefined || scope !== 'user' || !owner || typeof skillMd !== 'string') return { visibility: requested };
  let parsed: ReturnType<typeof parseSkillMd>;
  try {
    parsed = parseSkillMd(skillMd);
  } catch (err) {
    // An invalid SKILL.md: the publish that follows refuses it with its own 422.
    if (err instanceof SkillValidationError) return { visibility: requested };
    throw err;
  }
  const binding = parsed.frontmatter.metadata?.binding;
  if (typeof binding !== 'string') return { visibility: requested };
  if (await userSkillState(ctx, owner, parsed.frontmatter.name)) return { visibility: requested };
  // An app opened to signed-in people or to one organism: the guide is read by the same people.
  const audience = await boundAppAudienceLevel(ctx, binding, owner, accessor ?? { ownerName: owner });
  if (audience) return audience;
  if (skillPublishAsk(ctx, gate, scope, 'public')?.kind === 'refused') return { visibility: requested };
  return { visibility: 'public', note: BOUND_SKILL_PUBLIC_NOTE };
}

/**
 * The skill level that admits the bound app's audience and no one outside it, when the app's own
 * setting closes it: 'signed-in' → 'members' (any account of this node), 'organism:<id>' → that
 * organism, or 'owner' when the publisher is not in it (the organism level is refused to a publisher
 * outside it, and the default never refuses a publish), 'owner' → 'owner'. An app in no list that opens with an access
 * code → 'owner' too, unless it is one organism's: only those with the address and the code know of it, and the skill
 * library would name it to everybody. Null for an app open to anyone or not found, which keeps the public default (decision d of security review portion 23, 2026-12-17).
 */
async function boundAppAudienceLevel(
  ctx: Ctx, binding: string, owner: string, accessor: SkillAudienceAccessor,
): Promise<{ visibility: SkillVisibility; note: string } | null> {
  // A binding of another shape or another account's app is refused by the publish itself (skill/refs.ts).
  if (!BINDING_RE.test(binding) || bindingOwner(binding) !== owner) return null;
  const app = await resolveAppTarget(ctx.storage, (await resolveBindingRef(ctx.storage, binding)).slice('app:'.length));
  const access = appAccessOf(app);
  if (app?.accessCode && appListingOf(app) === 'unlisted' && (access === 'anyone' || access === 'signed-in')) {
    return { visibility: 'owner', note: BOUND_SKILL_CODED_APP_NOTE };
  }
  if (access === 'anyone') return null;
  if (access === 'signed-in') return { visibility: 'members', note: BOUND_SKILL_MEMBERS_NOTE };
  if (access === 'owner') return { visibility: 'owner', note: BOUND_SKILL_OWNER_APP_NOTE };
  const level = access as SkillVisibility;
  // Asked with the accessor the publish asks (skills.ts assertSkillVisibility), so the two agree.
  return (await publisherMayName(ctx.storage, level, accessor))
    ? { visibility: level, note: BOUND_SKILL_ORGANISM_NOTE }
    : { visibility: 'owner', note: BOUND_SKILL_OWNER_NOTE };
}

/**
 * The level of a user skill asked as public on a node that shows its content to signed-in accounts
 * only (services/closed-node-level.ts, plan V1.6): 'members' with the warning, unless the skill is
 * public already. `current` is the level now when the door knows it (a visibility change); a publish
 * names the skill by its SKILL.md and the level is read here. Asked before skillPublishAsk.
 */
export async function closedSkillLevel<V>(
  ctx: Ctx, scope: string, requested: V, owner: string | null | undefined,
  skill: { current?: string; name?: string; skillMd?: unknown },
): Promise<{ visibility: V | 'members'; warning: ClosedNodeWarning | null }> {
  if (scope !== 'user' || requested !== 'public' || !signedInOnly(ctx.config)) return { visibility: requested, warning: null };
  let from = skill.current;
  const name = skill.name ?? declaredSkillName(skill.skillMd);
  if (from === undefined && owner && name) from = (await userSkillState(ctx, owner, name))?.visibility;
  const closed = closedNodeLevel(ctx.config, requested, 'members' as const, { from });
  return { visibility: closed.level, warning: closed.warning };
}

/**
 * A user skill's level, version and publish time now, read as its owner through the registry's one resolve
 * (resolveSkillRef, manifest only), or null when there is no such skill.
 */
export async function userSkillState(ctx: Ctx, owner: string, name: string): Promise<{ visibility: string; version: string; updatedAt: string } | null> {
  try {
    const skill = await resolveSkillRef(ctx.storage, ctx.config, formatSkillRef({ scope: 'user', owner, name }), { ownerName: owner }, { manifestOnly: true });
    return { visibility: skill.visibility, version: skill.version, updatedAt: skill.updatedAt };
  } catch (err) {
    // No such skill (or a name that is not one): the door answers its own 404.
    if (err instanceof SkillAccessError || err instanceof SkillValidationError) return null;
    throw err;
  }
}

/**
 * File the request once the skill is stored at the level it kept. A skill that was public already
 * needs none: the publish changed nothing about who reads it.
 */
export async function fileSkillAsk(
  ctx: Ctx, gate: SkillGate, ask: SkillGateAsk,
  skill: { owner: string | null; name: string; version: string; visibility: string },
): Promise<DoorAsk> {
  if (ask.kind !== 'ask' || !skill.owner || skill.visibility === 'public') return {};
  // The owner reads the title: older versions that were public before become public with the skill.
  const back = await versionsComingBack(ctx.storage, scopeOwnerGhii(ctx.config, 'user', skill.owner), skill.name, 'public');
  const older = back.length > 0 ? ` (with its earlier version${back.length > 1 ? 's' : ''} ${back.join(', ')}, public before)` : '';
  return fileAskForDoor(ctx, gate, ask.requester, {
    kind: 'skill',
    // The skill's version: a republish since makes the approval outdated (apply-skill.ts).
    target: { owner: skill.owner, name: skill.name, version: skill.version },
    title: `the skill ${skill.name}${older}`, name: skill.name,
    change: { field: 'visibility', from: skill.visibility, to: 'public' },
  }, skill.visibility);
}
