/**
 * @file src/services/app/internal/owed-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app owes before a publish of a later version goes through: its design spec
 *   (always), its data model (a new app that keeps data), its data map (when the app keeps data), its bound skill and agent face (not on a quick
 *   prototype or a declared presentation), and the update's roadmap line. With the node setting
 *   apps.owed_on_publish = refuse (the default) a missing item refuses the publish; with warn the
 *   publish goes through and the answer lists them.
 *
 *   WHY. The publish answer had listed these items since 2026-10-10, and builds still shipped
 *   without them: on aimeat.io on 2026-11-24, nine apps of one package had no data map, no design
 *   spec and no bound skill after 5 to 28 versions each, published by a session that followed its
 *   own repository's instructions instead of the answer. A reminder is read or it is not; a refusal
 *   is the one thing every publish route, script and model meets. Ruled: the design spec always, the
 *   data map when the app keeps data (Jouni, 2026-11-24).
 *
 *   THE FIRST PUBLISH IS REFUSED FOR THE DATA MODEL ALONE (publish.ts), because the model is in the
 *   page itself. A data map, a design spec and a bound skill can only be written once the app exists,
 *   so for them the gate starts at the second version.
 *
 *   A BUILDER IS REFUSED ONLY FOR WHAT A BUILDER CAN WRITE. The data map, the bound skill and the
 *   description for AIs are written by the app's owner alone, so a builder of another account who
 *   publishes an update is not refused for them: the publish goes through, its answer says so in
 *   `next_steps.owner_owes`, and the owner gets one notice naming each item and how to write it. The
 *   owner's own publish, and that of the owner's agents, is refused for every item as before
 *   (decision a of security review portion 23, 2026-12-17).
 * @structure OwedFacts · owedMissing(storage, config, facts) · OWNER_ONLY_ITEMS · splitOwed(missing, delegated) ·
 *   tellOwnerOwed(...) · withOwnerOwes(steps, items) · owedRefusal(missing)
 * @usage const missing = await owedMissing(storage, config, facts); const owed = splitOwed(missing, delegated);
 *   if (owed.refuse.length && config.appOwedOnPublish === 'refuse') return { refusal: owedRefusal(owed.refuse, ...) };
 * @version-history
 *   v1.7.0 — 2026-12-27 — The data model has no written way round it, and its refusal meets the first publish too.
 *   v1.6.0 — 2026-12-27 — `data_model`: an app first published since this version that keeps data declares its data
 *     model or says in its build notes why it has none (data-model-owed.ts). A builder of another account writes it too.
 *   v1.5.0 — 2026-12-24 — A version that declares its data model does not owe the data map: the publish
 *     makes the map from the model, so an app without one may add its model.
 *   v1.4.0 — 2026-12-17 — A builder of another account is not refused for the items only the owner
 *     writes (splitOwed); the owner is told once per such publish (tellOwnerOwed, notice
 *     `app_owes_owner_items`), and the publish answer names them (withOwnerOwes). Decision a of
 *     security review portion 23.
 *   v1.3.1 — 2026-12-07 — The refusal says "the app's description for AIs" without the project's own
 *     name for it; `details.missing` keeps the code `agent_face`.
 *   v1.3.0 — 2026-12-07 — The agent face counts at the signed-in level on a closed node, where every
 *     public write is stored at that level: the check could never be met there, and every update of
 *     an app with an AI part was refused. The refusal names each item in plain words.
 *   v1.2.0 — 2026-11-28 — `criteria` is no longer owed: an open acceptance criterion refused the
 *     update that would have fixed what the check found
 *     (wish-avoin-hyv-ksymiskriteeri-ei-est-julkaisua-sovellus-n-kyy-ei-).
 *   v1.1.0 — 2026-11-26 — `criteria`: at the finest level an open acceptance criterion is owed
 *     (acceptance-criteria.ts; wish-acceptance-criteria-in-the-design-spec-checked-at-publish).
 *   v1.0.1 — 2026-11-25 — The agent face's `how` names aimeat_app_manage face_set, the MCP call for it.
 *   v1.0.0 — 2026-11-24 — Initial (wish-corp-paketin-apit-saavat-datakartan-design-specin-ja-skillin).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import { parseAppScopes } from '../../subdomain/protected-resource.js';
import { listSkillsByBinding } from '../../skills.js';
import { getOwnerScopePublicMemory } from '../../owner-scope/memory.js';
import { agentFaceKey } from '../agent-face.js';
import { appDataMapId } from '../../app-record/app-ref.js';
import { declaredLevel } from './build-level.js';
import { declaresNoAiPath } from './ai-path-step.js';
import { DATA_MODEL_HOW, DATA_MODEL_WRITTEN_HOW, DATA_WRITE_WORDS, type ModelGap } from './data-model-owed.js';
import { notify } from '../../notify.js';

export interface OwedFacts {
  ownerName: string;
  ownerGhii: string;
  filename: string;
  html: string;
  /** This version declares a data model, and the publish makes the data map from it when there is none. */
  hasDataModel: boolean;
  /** The app is held to the data model rule and this is what the version lacks (data-model-owed.ts modelGap), or false. */
  lacksDataModel: ModelGap | false;
  /** The design spec as it stands before this version, or null. */
  hasDesignSpec: boolean;
  /** The roadmap line this publish carries (the draft's notice counts), or null. */
  roadmapLine: string | null;
}

export interface OwedItem { item: 'design_spec' | 'data_model' | 'data_map' | 'bound_skill' | 'agent_face' | 'roadmap'; how: string }

/** What a data model lacks, which the first publish is refused for as well. */
export const dataModelItem = (gap: ModelGap): OwedItem => ({ item: 'data_model', how: gap.idle ? DATA_MODEL_WRITTEN_HOW : DATA_MODEL_HOW });

/** What the app still owes. Empty when nothing is missing. */
export async function owedMissing(storage: Storage, config: AimeatConfig, f: OwedFacts): Promise<OwedItem[]> {
  const app = `${f.ownerName}/${f.filename}`;
  const out: OwedItem[] = [];
  if (!f.hasDesignSpec) {
    out.push({ item: 'design_spec', how: `aimeat_app_manage { action: "spec_set", owner: "${f.ownerName}", filename: "${f.filename}", markdown } (PUT /v1/apps/${app}/design-spec): what the app is for, its screens, where its data lives, what was decided and what is open; { action: "spec" } answers an outline` });
  }
  if (f.lacksDataModel) out.push(dataModelItem(f.lacksDataModel));
  const scopes = parseAppScopes(f.html);
  const keepsData = scopes.length === 0 || scopes.some(s => DATA_WRITE_WORDS.includes(s));
  if (keepsData && !f.hasDataModel && !(await readAppDataMap(storage, f.ownerGhii, appDataMapId(f.filename)))) {
    out.push({ item: 'data_map', how: `aimeat_datamap_set { app: "${app}", data_map } (PUT /v1/datamap/apps/${app}): for each family of keys or files, where it lives, who owns and reads it, and why there` });
  }
  const aiPart = declaredLevel(f.html) !== 'proto' && !declaresNoAiPath(f.html);
  if (aiPart) {
    const skills = await listSkillsByBinding(storage, config, `app:${app}`, { ownerName: f.ownerName });
    if (skills.length === 0) {
      out.push({ item: 'bound_skill', how: `aimeat_skill_publish with metadata.binding "app:${app}": how the person's own AI reads and writes the app's data, the rules, and what the person confirms` });
    }
    // On a closed node the face is stored at the signed-in level, and that copy counts (config).
    const face = await getOwnerScopePublicMemory(storage, config.nodeId, f.ownerName, agentFaceKey(f.filename), config);
    if (!face) {
      out.push({ item: 'agent_face', how: `a short markdown text that tells an AI opening the app what the app does and how to use it; no person sees it. Write it with aimeat_app_manage { action: "face_set", filename: "${f.filename}", markdown } (or AIMEATAgentFace.publish from /v1/libs/aimeat-agentface.js); it is stored as ${agentFaceKey(f.filename)}` });
    }
  }
  if (!f.roadmapLine) {
    out.push({ item: 'roadmap', how: 'send `roadmap` on this publish: one sentence on what this version changes (a draft\'s notice counts)' });
  }
  // An open acceptance criterion is not owed: it never refuses a publish (acceptance-criteria.ts,
  // "No gate, a state"). The publish answer says whether the app is accepted at its new version.
  return out;
}

/**
 * What each item is, in words a person reads in the refusal their AI passes on. The code names
 * (`agent_face`, `bound_skill`) stay in `details.missing`, where a caller matches on them.
 */
const ITEM_LABEL: Record<OwedItem['item'], string> = {
  design_spec: 'the design spec (what the app is for and what was decided)',
  data_model: 'the data model (which records the app keeps, with their fields and places)',
  data_map: 'the data map (where the app keeps its data and who reads it)',
  bound_skill: 'the app\'s skill (how a person\'s own AI uses the app)',
  agent_face: 'the app\'s description for AIs',
  roadmap: 'a line on what this update changes',
};

/**
 * The items only the app's owner can write: the data map (data-map-access.ts admits the owner's
 * name), the bound skill (skill/refs.ts assertSkillBinding binds a user skill to its publisher's own
 * app) and the description for AIs (written into the caller's own account). The design spec, the
 * data model and the roadmap line a builder writes too.
 */
export const OWNER_ONLY_ITEMS: ReadonlySet<OwedItem['item']> = new Set(['data_map', 'bound_skill', 'agent_face']);

/**
 * What a publish's caller is refused for, and what only the owner can write. A builder of another
 * account is not refused for an item they cannot write (decision a of security review portion 23,
 * 2026-12-17): the publish goes through and the owner is told (tellOwnerOwed). The owner and the
 * owner's own agents are refused for every item, as before.
 */
export function splitOwed(missing: OwedItem[], delegated: boolean): { refuse: OwedItem[]; ownerOnly: OwedItem[] } {
  if (!delegated) return { refuse: missing, ownerOnly: [] };
  return { refuse: missing.filter(m => !OWNER_ONLY_ITEMS.has(m.item)), ownerOnly: missing.filter(m => OWNER_ONLY_ITEMS.has(m.item)) };
}

/**
 * The owner hears, in one notice, that a builder published a version of their app that still lacks
 * the items only they can write, and how to write each. Never throws (notify logs its own failure).
 */
export async function tellOwnerOwed(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
  input: { ownerName: string; filename: string; version: number; publisher: string; items: OwedItem[] },
): Promise<void> {
  const app = `${input.ownerName}/${input.filename}`;
  const what = input.items.map(m => ITEM_LABEL[m.item]).join('; ');
  // The bell's words name the three kinds; the English body below names the items this version lacks.
  const vars = { app, publisher: input.publisher, version: input.version };
  await notify(storage, `${input.ownerName}@${config.nodeId}`, {
    type: 'app_owes_owner_items',
    title: `Your app ${app} still lacks what only you can write`,
    body: `${input.publisher} published version ${input.version} with the right you gave. The app still lacks: ${what}. `
      + `Only you can write these: ${input.items.map(m => m.how).join('; ')}.`,
    link: `/v1/apps/${app}`,
    i18n: { key: 'app_owes_owner_items', vars },
  });
}

/**
 * The publish answer's next steps with `owner_owes` when a builder's publish went through owing
 * items only the owner writes: the builder's AI reads that the owner was told and that nothing is
 * theirs to do about these items.
 */
export function withOwnerOwes(
  steps: Record<string, unknown> | undefined, items: OwedItem[],
): Record<string, unknown> | undefined {
  if (!items.length) return steps;
  return {
    ...(steps ?? {}),
    owner_owes: {
      items: items.map(m => m.item),
      owner_notified: true,
      meaning: `The app still lacks ${items.map(m => ITEM_LABEL[m.item]).join('; ')}. Only the app's owner can write these, so this publish was not refused for them, and the owner got a notice.`,
    },
  };
}

/** The refusal of a publish that owes items, naming each and how to write it. */
export function owedRefusal(missing: OwedItem[], app: string, first = false): { status: number; code: string; message: string; details: Record<string, unknown> } {
  return {
    status: 422,
    code: 'APP_OWES_ITEMS',
    message: (first ? `${app} is not published: a new app that keeps data has its data model from the first publish on. It lacks `
      : `This update of ${app} is refused until the app has what every app on this node owes: `)
      + missing.map(m => `${ITEM_LABEL[m.item]}: ${m.how}`).join('; ')
      + '. Write them and publish again; nothing was stored.',
    details: { missing: missing.map(m => m.item), how: Object.fromEntries(missing.map(m => [m.item, m.how])) },
  };
}
