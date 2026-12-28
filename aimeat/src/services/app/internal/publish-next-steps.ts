/**
 * @file src/services/app/internal/publish-next-steps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What is still missing from a freshly published app, told in the one place the
 *   publisher is guaranteed to read: the publish response.
 *
 *   WHY IT LIVES HERE RATHER THAN IN THE MCP TOOL. It was written inside mcp/apps.ts, so the two
 *   things every app on this node needs — an agent face and a bound skill — were mentioned only to
 *   agents publishing INLINE over MCP. That excludes the presigned upload, which is the door the
 *   guidance tells everyone to use above ~1 KB, and both REST doors. The skill says all this too;
 *   the response is the surface that gets read.
 *
 *   BEST-EFFORT, ALWAYS. Enrichment must never be able to fail a publish that has already happened,
 *   so every lookup here swallows its own failure and the whole thing returns undefined rather than
 *   throwing.
 * @structure buildPublishNextSteps(storage, config, ownerName, filename) -> record | undefined ·
 *   documentSteps(ownerName, filename, documents) -> the data map and design spec lines
 * @usage import { buildPublishNextSteps } from './publish-next-steps.js';
 * @version-history
 *   v1.16.2 — 2026-12-28 — `similar_apps` is made for the reader of the answer, and only when there is one
 *     (security review portion 88, F-1).
 *   v1.16.1 — 2026-12-27 — `similar_apps` carries the content risk marks for an AI that reads the answer.
 *   v1.16.0 — 2026-12-24 — `similar_apps` on an app's first publish: other people's apps that look alike (similar.ts).
 *   v1.15.2 — 2026-12-21 — `legal_pages` says, when the accessibility statement is missing, that it is
 *     set from facts (format statement). Additive.
 *   v1.15.1 — 2026-12-07 — The face and the tool manifest are found at the signed-in level on a closed
 *     node, and the `agent_face` line calls it the app's description for AIs.
 *   v1.15.0 — 2026-12-04 — `cultivar`: the parts the app holds a copy of and where each stands. A
 *     copy that differs from the version it took and gives no reason is a note here, never a
 *     refusal; so are a newer version that is offered and a large part that left with this version
 *     (services/cultivar/copies.ts publishStep).
 *   v1.14.0 — 2026-11-28 — `acceptance_state`: whether the app is accepted at the version this publish
 *     made, with the open ids and the ids evidenced at an earlier version; the criteria sentence
 *     says "not accepted" in place of naming a refusal (acceptance-criteria.ts acceptanceOf).
 *   v1.13.0 — 2026-11-28 — `acceptance` asks for screenshots from the builder's own browser again:
 *     the node's playtest and its pictures are gone (Jouni, 2026-11-28, after secaudit2026nov26).
 *   v1.12.0 — 2026-11-28 — `legal_pages` follows who the app is offered to: no line for an app only
 *     its owner or one organism opens, the reason in the line, and the page written on the owner's yes.
 *   v1.11.1 — 2026-11-27 — `acceptance` says the node takes the screenshots: scenarios, the audit
 *     with the playtest, and the picture address of each run (scenario-pictures.ts).
 *   v1.11.0 — 2026-11-27 — `declared_needs`, `needs_proof` and `needs_proof_ready`: a page that
 *     declares `session` with AIMEAT.atelier.requires is offered the criterion and scenario pair
 *     that proves it (declared-needs.ts; wish-atelier-contextual-templates-pyynt-lohko-ask).
 *   v1.10.0 — 2026-11-26 — `bound_skill_issues`: each bound skill whose calls the app's tools now
 *     refuse (services/app/freshness.ts).
 *   v1.9.0 — 2026-11-26 — `criteria` and `criteria_counts`: how the acceptance criteria stand, every
 *     time, and how to write the first ones (acceptance-criteria.ts).
 *   v1.8.0 — 2026-11-25 — `screens` and `acceptance` read the one size matrix from publish-finish.ts
 *     (`screens` named three of its four sizes), and `agent_face` and `bound_skill` say "Not owed" on a
 *     quick prototype and a presentation, which the publish refusal (owed-gate.ts) asks for neither.
 *   v1.7.0 — 2026-11-21 — `register`, for an app whose data map says it keeps personal data and that
 *     has no register: the three calls that write one (compliance/register-step.ts). Every other app
 *     gets no key.
 *   v1.6.0 — 2026-11-20 — `screens` on every Atelier level but `proto`: the phone and the desktop
 *     looked at, and what the report says about the desktop; the acceptance names 1920×1080.
 *   v1.5.0 — 2026-11-20 — `ai_path` and `ai_path_tools_count` (ai-path-step.ts): how the person's own
 *     AI uses the app, the app tools it has and what the bound skill holds. Quiet for a quick
 *     prototype and a declared presentation.
 *   v1.4.0 — 2026-11-13 — `balancing_test`, for an app whose register rests on legitimate interests,
 *     whose data others can see, and that has no approved balancing test. Every other app gets no key.
 *   v1.3.2 — 2026-11-11 — `acceptance` says how the console is read (with the browser's own
 *     warnings, while the app works) and names the run with the JavaScript compiler off for an app
 *     that computes every frame. An app was published twice with "a clean console" checked: once
 *     with frames of 59 ms in a browser that ran it without its JIT, once with a WebGL warning that
 *     counted to 256, which a check of console calls and errors does not collect.
 *   v1.3.1 — 2026-11-08 — `acceptance` names the one size matrix (390×844, 1280×900, 1280×460) the
 *     skill and the spec name; it said 390 and 1440, which a real build met as a contradiction.
 *     `legal_pages` says which recommended legal pages are missing and how to write them (the
 *     structure page was the first place a build met them), and `agent_face` names its library and
 *     says the record is public. The design spec's next calls name the app's owner, so a builder of
 *     another owner's app reads and writes that app's spec and not one of its own by the same name.
 *   v1.3.0 — 2026-10-10 — `data_map` and `design_spec`, with `data_map_present` and
 *     `design_spec_present`: stated on every publish, present or not, like the face and the skill.
 *     The answer named two of the four things an app owes, and the two it named got done: the
 *     Allekirjoitus app reached version 4 with a face and a bound skill and with neither a data map
 *     nor a design spec, until its owner asked why (Jouni, 2026-10-10).
 *   2026-09-19 — `design_book`: an Atelier app that carries styles of its own beyond the kit and its
 *     genre is asked to propose them to the Design Book, which held 90 parts and none from a builder.
 *   v1.2.0 — 2026-09-05 — `acceptance`, on an Atelier app only: the app is accepted from
 *     screenshots at 390 and 1440 in both themes, placed beside the genre it forked (the address
 *     is the genre's own template when the register names one, the Book's genre shelf otherwise),
 *     with the seven measured checks under the picture. The other two fields say what an app
 *     LACKS; this one says how anybody can tell it is finished
 *     (wish-atelier-always-excellent, part 4).
 *   v1.1.0 — 2026-08-25 — `size`: how big the app has become, how fast it is growing, and when that
 *     meets the node's ceiling (services/app-size-health.ts). The two things this file already said
 *     are about what the app LACKS; this is the first one about what it has accumulated, and it is
 *     here for the same reason — the publish response is the surface that gets read.
 *   v1.0.0 — 2026-08-11 — Extracted from mcp/apps.ts (buildNextSteps, 2026-07-19) into the shared
 *     publish path so every door returns it, and the agent-face / bound-skill reminder is stated
 *     rather than folded into a hint about template proposals.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { agentFaceKey } from '../agent-face.js';
import { getOwnerScopePublicMemory } from '../../owner-scope/memory.js';
import { listSkillsByBinding } from '../../skills.js';
import { appSizeHealth, type AppSizeHealth } from './size-health.js';
import { logger } from '../../../utils/logger.js';
import { designBookStep } from './genre-fork.js';
import { levelStep, declaredLevel } from './build-level.js';
import { aiPathStep, declaresNoAiPath } from './ai-path-step.js';
import { appToolsKey } from '../../../models/app-tool-schemas.js';
import { ATELIER_DESKTOP_SIZES, ATELIER_PHONE_SIZE, ATELIER_SCREENSHOT_SIZES, ATELIER_SIZE_MATRIX, faceAndSkillNotOwed } from '../../app-record/publish-finish.js';

/** How many tools a stored manifest names: the value is the manifest object or its JSON text. */
function toolsCountOf(value: unknown): number {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (err) {
      logger.warn('buildPublishNextSteps: the tool manifest is not JSON, counted as no tools', { error: String(err) });
      return 0;
    }
  }
  const tools = (v as { tools?: unknown } | null | undefined)?.tools;
  return Array.isArray(tools) ? tools.length : 0;
}
import { legalReadiness } from '../../app-build/legal-readiness.js';
import { balancingTestStep } from '../../compliance/lia-write.js';
import { registerStep } from '../../compliance/register-step.js';
import { acceptanceOf, criteriaCounts, type AppCriterion } from '../acceptance-criteria.js';
import { boundSkillIssues } from '../freshness.js';
import { needsProof } from './declared-needs.js';
import { publishStep } from '../../cultivar/copies.js';
import { similarStep } from '../similar.js';
import type { RiskReader } from '../../content/risk-read.js';

/**
 * The post-publish reflection: does this app have its agent face and its bound skill yet, and what
 * to do about each. Returns undefined when the lookups fail — a publish response missing this field
 * is fine, a publish that failed because of it is not.
 */
/**
 * The two documents beside an app, as the publish that just happened found them: the data map
 * (where its data lives and why) and the design spec (what it is for, its screens, what was
 * decided). `designSpecVersion` is the app version the spec was written against, or undefined when
 * there is none.
 */
export interface DocumentsBesideApp {
  /** The publish made the map from the app's data model (data-map/data-map-from-model.ts). */
  dataMapFromModel?: boolean;
  dataMapMissing: boolean;
  dataMapRowsWithoutWhy: number;
  designSpecVersion: number | undefined;
  newVersion: number;
  /** The acceptance criteria inside the spec, when there are any (acceptance-criteria.ts). */
  criteria?: readonly AppCriterion[];
}

/** What the answer says about the data map and the design spec, present or not, every time. */
export function documentSteps(ownerName: string, filename: string, d: DocumentsBesideApp): Record<string, unknown> {
  const app = `${ownerName}/${filename}`;
  const dataMap = d.dataMapFromModel
    ? `The data map was made from the app's data model and follows it at every publish. When the app also keeps something the model does not name (files, another account's data, what it sends out), read the map with aimeat_datamap_get { app: "${app}" }, add that and write the whole map with aimeat_datamap_set; from then on it is yours to keep current.`
    : d.dataMapMissing
    ? `No data map yet. Write one with aimeat_datamap_set { app: "${app}", data_map }: what the app is for and, for each family of keys or files, where it is stored, who owns and reads it, and ONE sentence on why there. You are the only one who knows where you put things; the next builder has no other way to find out.`
    : d.dataMapRowsWithoutWhy > 0
      ? `This app has a data map, and ${d.dataMapRowsWithoutWhy} row(s) in it say no \`why\` yet. Read it with aimeat_datamap_get { app: "${app}" }, fill what you know, and update it if this change moved or added data.`
      : `This app has a data map. If this change moved or added where data is stored, read it (aimeat_datamap_get { app: "${app}" }) and write the whole map back with aimeat_datamap_set.`;
  const designSpec = d.designSpecVersion === undefined
    ? `No design spec yet. Write one with aimeat_app_manage { action: "spec_set", owner: "${ownerName}", filename: "${filename}", markdown }: what the app is for, its screens, where its data is stored, what was decided and why, what is open, and what went wrong; { action: "spec" } answers an outline to start from. The next builder, and your own next session, reads it before touching the app.`
    : `The design spec was written against version ${d.designSpecVersion}; this publish made version ${d.newVersion}. Read it with aimeat_app_manage { action: "spec", owner: "${ownerName}", filename: "${filename}" } and write it back with what changed; when nothing in it changed, { action: "spec_set", confirm: true } marks it current without the text.`;
  const counts = criteriaCounts(d.criteria);
  const open = (d.criteria ?? []).filter(c => c.status === 'open').map(c => c.id);
  // Accepted or not at the version this publish made (acceptance-criteria.ts): said, never refused.
  const acceptance = acceptanceOf(d.criteria, d.newVersion);
  const criteria = counts.total === 0
    ? `No acceptance criteria yet. Say what "correct" means for this app, one line each, with aimeat_app_manage { action: "criteria_set", owner: "${ownerName}", filename: "${filename}", criteria: [{ id, text, check, status }] }: the empty, error and loading states, the phone width and both themes are where a build most often falls short. An open line holds no publish back; the app reads as not accepted until every line is evidenced at the live version or waived by the owner.`
    : open.length
      ? `This version is published and NOT ACCEPTED: ${open.length} of ${counts.total} acceptance criteria are open (${open.join(', ')}). Check each in the published app and evidence it with what you did and saw, or ask the owner to waive it, with { action: "criteria_set" }. A fix a check finds is published like any update. Tell the owner the app is not accepted yet, and which lines are open.`
      : acceptance.behind.length
        ? `This version is published and NOT ACCEPTED yet: ${acceptance.behind.length} acceptance criteria were evidenced at an earlier version (${acceptance.behind.join(', ')}). Check that each still holds in version ${d.newVersion}; for the ones that do, { action: "criteria_set", still_hold: [their ids] } keeps the evidence and accepts them at this version. Set a line this change altered open again.`
        : `All ${counts.total} acceptance criteria are evidenced at this version or waived: the app is accepted.`;
  return {
    data_map_present: !d.dataMapMissing,
    design_spec_present: d.designSpecVersion !== undefined,
    data_map: dataMap,
    design_spec: designSpec,
    criteria_counts: counts,
    // Not `acceptance`: that name is the screenshot instruction of an Atelier app, below.
    acceptance_state: acceptance,
    criteria,
  };
}

export async function buildPublishNextSteps(
  storage: Storage, config: AimeatConfig, ownerName: string, filename: string, publishedBytes?: number,
  track?: 'classic' | 'atelier', register?: string, html?: string, documents?: DocumentsBesideApp,
  /** The version this publish made, the source of the one it replaced when there was one, and who reads the answer. */
  published?: { versionNumber: number; earlierHtml?: string; reader?: RiskReader },
): Promise<Record<string, unknown> | undefined> {
  try {
    // The Cultivar parts this version holds a copy of (cultivar/copies.ts). Best-effort like the rest.
    const cultivar = html && published
      ? await publishStep({ storage, config }, { ownerName, filename, versionNumber: published.versionNumber }, html, published.earlierHtml)
        .catch(err => { logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) }); return undefined; })
      : undefined;
    // Resolve the face across the owner's whole keyspace (GHII + the owner's agents), matching what
    // the anonymous serve path serves — so an agent that published the face under its own GAII still
    // reports agent_face_present:true here.
    const [faceRec, boundSkills, appRec, toolsRec] = await Promise.all([
      getOwnerScopePublicMemory(storage, config.nodeId, ownerName, agentFaceKey(filename), config)
        .catch(err => { logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) }); return null; }),
      listSkillsByBinding(storage, config, `app:${ownerName}/${filename}`, { ownerName })
        .catch(err => { logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) }); return []; }),
      storage.getAppByOwnerName(ownerName, filename)
        .catch(err => { logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) }); return null; }),
      getOwnerScopePublicMemory(storage, config.nodeId, ownerName, appToolsKey(filename), config)
        .catch(err => { logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) }); return null; }),
    ]);
    // The legal pages the app's structure page reports as open, said here first. A real build met
    // them only on the structure page after the four owed items were done (2026-11-08).
    // By who the app is offered to (legal-readiness.ts): an app only its owner or one organism
    // opens gets no line here, so a builder writes no page nobody asked for.
    const legal = appRec ? legalReadiness(appRec) : null;
    const legalMissing = legal?.missing ?? [];
    const balancing = await balancingTestStep({ storage, config }, ownerName, filename);
    // Not `register`: that name is the Atelier register this function takes.
    const recordsOfProcessing = await registerStep({ storage, config }, ownerName, filename);

    // How big it has become, and how fast. Best-effort like everything here: an app whose version
    // line cannot be read still gets its face and skill reminder.
    let size: AppSizeHealth | undefined;
    if (typeof publishedBytes === 'number' && publishedBytes > 0) {
      const history = await storage.listAppVersionSizes(`${ownerName}@${config.nodeId}`, filename)
        .catch(err => { logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) }); return []; });
      size = appSizeHealth({
        bytes: publishedBytes,
        ceilingBytes: config.appMaxSizeMb * 1024 * 1024,
        history,
        at: new Date().toISOString(),
      });
    }

    // An Atelier app is judged on a picture, not on a count. The genre it forked is the thing it
    // has to stand next to, and this is the one surface the publisher is guaranteed to read
    // (element counts, overflow zero and a green matrix all passed on the
    // pages the owner then rejected).
    const genreAddress = register && /^genre-[a-z0-9-]+$/i.test(register)
      ? `/v1/app-templates/${register}`
      : '/v1/designbook?kind=genre';

    // The owner chose the level (app-build-level.ts). A quick prototype and an ordinary page forked
    // no genre, so they are not judged beside one and owe the Design Book nothing; they are told
    // which level they were published at, in words the builder can repeat to the owner.
    const level = html ? levelStep(html) : undefined;
    const notOwed = faceAndSkillNotOwed(html ? declaredLevel(html) : undefined, declaresNoAiPath(html));
    // A bound skill whose calls the app's tools now refuse (services/app/freshness.ts): a publish that
    // changed the tools is the moment a skill breaks, so the answer names it here.
    const skillIssues = boundSkills.length > 0
      ? (await boundSkillIssues(storage, config, ownerName, filename)).filter(s => s.tool_field_issues.length > 0)
      : [];

    // On the first publish only: the next ones are of an app its owner has already compared.
    const similar = published?.versionNumber === 1 && published.reader && appRec
      ? await similarStep({ storage, config }, ownerName, { filename, name: appRec.manifest.name, description: appRec.manifest.description }, published.reader)
      : undefined;

    return {
      ...(size ? { size } : {}),
      ...(track === 'atelier' && level ? { level } : {}),
      // The phone and the desktop (atelier-screens.ts), on every level but a quick prototype: the
      // desktop is where builds fail, and a plain page is not judged beside a genre.
      ...(track === 'atelier' && !(html && declaredLevel(html) === 'proto') ? {
        screens: `Look at the app at every size of the one size matrix (${ATELIER_SIZE_MATRIX}): the phone at ${ATELIER_PHONE_SIZE} and the desktop at ${ATELIER_DESKTOP_SIZES}, and say in your report which task is primary and where it is, `
          + 'what each desktop column holds and why, and what the first, empty visit shows. A desktop that is the phone column stretched across the screen, '
          + 'cards with empty room inside them, or empty cards before the work, is not finished: aimeat_handbook_get { tier: "build-app-atelier/screens" }.',
      } : {}),
      ...(track === 'atelier' && !level ? {
        acceptance: `Accept this app from screenshots at ${ATELIER_SCREENSHOT_SIZES}, in both themes, placed `
          + `beside the genre it forked (${genreAddress}), and ask while looking: would this pass `
          + 'beside the genre? Take them in a browser of your own, signed in as the owner; when you have no browser, say so and ask the owner to open the app and tell you what they see. '
          + `Measure alongside it, at ${ATELIER_SIZE_MATRIX} (the one size matrix `
          + 'of the skill and the spec): page width equal to the viewport, nothing '
          + 'past the viewport edge (including inside a box that clips), no text under 11 px, no '
          + 'control under 40 px at 390, contrast 4.5 for body text, no animation still running '
          + 'under reduced motion, and a clean console. Read the console with the browser\'s own '
          + 'warnings (a WebGL, deprecation or policy warning is written by the browser and is no '
          + 'console call), for several seconds while the app does its work. An app that computes '
          + 'every frame (a simulation, particles, a game) is also run once with the browser\'s '
          + 'JavaScript compiler off, Chrome or Edge started with --js-flags=--jitless: it keeps the '
          + 'screen\'s frame rate at its full size, with no task over 50 ms while it works.',
      } : {}),
      // What this app made for itself, and the Design Book it belongs in (app-genre-fork.ts).
      // Owed on the finest level only, where hand-made parts are the level's own work.
      ...(track === 'atelier' && !level && html && designBookStep(html) ? { design_book: designBookStep(html) } : {}),
      agent_face_present: !!faceRec,
      bound_skills_count: boundSkills.length,
      // Stated every time, present or not. An app without a face is a page agents have to scrape,
      // and an app without a bound skill teaches nobody how to operate it.
      // Owed by level, as owed-gate.ts refuses (publish-finish.ts): a quick prototype and a
      // presentation owe neither, and the answer says so rather than asking for them.
      agent_face: faceRec
        ? `This app has its description for AIs, which an AI that opens the app reads (${agentFaceKey(filename)}). Update it on the SAME writes that update the visible view, or agents and humans see different states.`
        : notOwed
          ? `Not owed: ${notOwed}. Raising the level makes both owed.`
          : `No description for AIs yet: the short text an AI that opens the app's address reads, which no person sees. Write one with aimeat_app_manage { action: "face_set", filename: "${filename}", markdown }, or from the app with /v1/libs/aimeat-agentface.js — AIMEATAgentFace.publish({ title, sections }, { app: "${filename}" }) — so an agent can read this app's state as markdown instead of scraping the DOM. One PUBLIC memory record: ${agentFaceKey(filename)}, so an app whose data is private describes what it does and never its records.`,
      ...(skillIssues.length ? { bound_skill_issues: skillIssues } : {}),
      bound_skill: boundSkills.length > 0
        ? skillIssues.length
          ? `${skillIssues.length} of the ${boundSkills.length} skill(s) bound to this app call its tools with fields the tools refuse now (bound_skill_issues): correct each skill and publish it again, or a person's AI that follows it is refused.`
          : `${boundSkills.length} skill(s) bound to this app. Keep them current with what the app does.`
        : notOwed
          ? `Not owed: ${notOwed}.`
          : `No skill bound yet. Write the operating guide as a skill with metadata.binding "app:${ownerName}/${filename}" (aimeat_skill_publish) — that is how anyone's AI learns to USE this app rather than guess at it.`,
      // How the person's own AI uses the app (ai-path-step.ts): a recommendation, quiet for a quick
      // prototype and a presentation.
      ...aiPathStep({
        level: html ? declaredLevel(html) : undefined,
        noAiPath: declaresNoAiPath(html),
        toolsCount: toolsCountOf(toolsRec?.value),
        boundSkillsCount: boundSkills.length,
      }),
      // The other two things an app owes, stated the same way. Until 2026-10-10 this answer named
      // the face and the skill and stayed silent on these, and a builder who had read "next_steps
      // is the node's list of what this app still owes" shipped four versions without either.
      ...(documents ? documentSteps(ownerName, filename, documents) : {}),
      // A page that declares its needs with the kit gets the proof of them ready-made (declared-needs.ts).
      ...(html ? needsProof(ownerName, filename, html, documents?.criteria) : {}),
      // Recommended, never blocking (app-legal.ts): the publish does not wait for them.
      ...(legalMissing.length ? {
        legal_pages: `Recommended, not blocking: this app has no ${legalMissing.join(' or ')} page yet. ${legal?.reason ?? ''} `
          + 'FIRST CHECK WHO THE APP IS FOR: when only its owner or one organism uses it, set that (settings: open_to, listing) and no page is recommended; never write one for an app nobody else is offered. '
          + 'The words of such a page are the owner\'s: propose them and write the page on their yes, with '
          + `aimeat_app_manage { action: "legal", filename: "${filename}", kind, format: "markdown", content }. `
          // ADDITIVE 2026-12-21: the statement is written by the node from the keyboard walk's findings.
          + (legalMissing.includes('accessibility')
            ? 'The accessibility statement is not written by hand: after the keyboard walk give kind "accessibility", format "statement" with conformance, checked, limitations and language, and the node writes it. '
            : '')
          + 'Say what the app really does with data: '
          + 'the node itself adds a cookie notice to the page, which names any analytics the operator runs.',
      } : {}),
      // Only for an app that needs a balancing test (legitimate interests) and has no approved one
      // (compliance/lia-write.ts). A demo, an app only its user sees and a running trial get no key.
      ...(balancing ? {
        balancing_test: `${balancing.text} `
          + (balancing.draft ? `The draft: ${balancing.draft.tool}. ` : '')
          + `The app's page: ${balancing.url}. Not blocking: the publish does not wait for it.`,
      } : {}),
      // Only for an app whose data map says it keeps personal data and that has no register for it
      // (compliance/register-step.ts, the same reading as the gap app-personal-data-without-register).
      ...(recordsOfProcessing ? { register: recordsOfProcessing } : {}),
      // Present only for an app that holds a part, or one a large part just left.
      ...(cultivar ? { cultivar } : {}),
      ...(similar ?? {}),
      template_proposal_hint: 'If anything here generalizes, record it: aimeat_app_template_propose (with your model id). Learnings that would cause problems for the next builder go to aimeat_appdev_pitfall_report.',
    };
  } catch (err) {
    logger.warn('buildPublishNextSteps: continuing after a suppressed failure', { error: String(err) });
    return undefined;
  }
}
