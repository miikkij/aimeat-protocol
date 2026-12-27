/**
 * @file public/js/consent-vocab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ONE vocabulary every consent surface reads: the plain-language sentence for a
 *   scope, the friendly name for a scope family, the "Works with:" line, the one-line summary of a
 *   permission preset, and the three boundary sentences (what a grant can NEVER reach). Four
 *   surfaces consume it — the app-grant page, the MCP OAuth consent page, the standalone device-auth
 *   page and the SPA's AgentConsent panel — and none of them keeps a private copy, because a copied
 *   consent sentence is how one door tells the truth while another keeps the old wording. A real
 *   user read "storage" on one of these screens as their own hard drive; the boundary sentence
 *   exists so that reading can never happen again.
 *
 *   Preset summaries are generated FROM the actual SCOPE_TEMPLATES sets, so the description can not
 *   drift from what the preset grants. `t` is injected so the module stays pure and unit-testable,
 *   like scope-model.js beneath it.
 * @structure scopeSentence · familyName · areaLine · presetSummary · requestedSummary · invitesPeople ·
 *   invitesSentence · asYouLines · boundaryLines
 * @usage
 *   import { scopeSentence, boundaryLines } from '/js/consent-vocab.js';
 *   scopeSentence('storage:write', t)  // "Upload, replace and delete files in your storage."
 * @version-history
 *   2026-12-26 — The visibility sentence names the members of a shared place and of a team's app: it
 *     promised that nothing is visible until shared, also in front of apps that show it to a team.
 *   2026-12-22 — scopeSentence says which data package a datapackage:read:<name> word opens.
 *   2026-12-13 — asYouLines(scopes, t): saving under the person's name and saying how a text was made,
 *     each in its own sentence when the permissions cover it (the MCP consent page shows them).
 *   v1.5.0 — 2026-12-02 — presetSummary('work'): the preselected level, Full access less moving money
 *     and managing agents, says what it leaves out (decision-the-mcp-consent-page-preselects-full-access-without-payments).
 *   v1.4.0 — 2026-10-18 — invitesPeople(scopes) and invitesSentence(t): an agent whose permissions
 *     cover organism:invite may invite people, and an invitation can create an account; the agent
 *     page, the agent card and the proposal list say so (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien).
 *   v1.3.0 — 2026-10-17 — A preset holding messages:send says so in a sentence of its own, and the
 *     messages family leaves its area line: sending is not reading or writing anyone's messages.
 *   v1.0.0 — 2026-08-17 — Extracted the vocabulary the surfaces had each half-invented: the area
 *     line from app-grant.js, the preset sets from agent-consent.html's private (and divergent)
 *     copy, the scope sentences from the scopeUi tree the other surfaces never read.
 *   v1.1.0 — 2026-08-29 — requestedSummary(): the sentence for what an agent ASKED FOR in its
 *     device-authorize call. Both consent doors now offer that as a choice, so the two describe
 *     the request with one sentence rather than each inventing a phrasing.
 *   v1.2.0 — 2026-10-06 — A preset or a request holding organism:write adds a sentence: the agent can
 *     also create organisms, delete the owner's own and change who sees and joins them. The standard
 *     preset carries the word since D4 and the summary said only "read and write" (audit of the
 *     secaudit last items, finding 5).
 */
import { SCOPE_TEMPLATES, NOT_IN_WILDCARD, expandScopes } from '/js/scope-model.js';

export { SCOPE_TEMPLATES, NOT_IN_WILDCARD };

/**
 * The plain-language sentence for one scope token. App-context overrides win over the agent
 * sentences (a few scopeUi sentences say "its own tasks", which is agent phrasing), then the shared
 * scopeUi tree, then whatever description the server sent, then the raw token as the last resort.
 */
export function scopeSentence(scope, t, serverDescription = '') {
  // A third part names the one thing the word opens: datapackage:read:open-findings.
  const [family, perm, name] = String(scope).split(':');
  for (const key of [
    `appGrant.scopeText.${family}.${perm}`,
    `profile.agents.scopeUi.scopeText.${family}.${perm}`,
  ]) {
    const v = name ? t(key, { name }) : t(key);
    if (v && v !== key) return v;
  }
  return serverDescription || scope;
}

/** The friendly name of one scope family ("storage" → "the files you keep here"). */
export function familyName(family, t) {
  const key = `appGrant.area.${family}`;
  const v = t(key);
  return v && v !== key ? v : family;
}

/** The one-line "Works with:" summary, families in first-appearance order. */
export function areaLine(scopes, t) {
  const families = [];
  for (const s of scopes) {
    const f = String(s).split(':')[0];
    if (!families.includes(f)) families.push(f);
  }
  return families.map((f) => familyName(f, t)).join(', ');
}

/**
 * One sentence describing a permission preset. For readonly/standard the {areas} are generated from
 * the preset's REAL scope set, so adding a scope to the template changes this sentence on every
 * surface at once.
 */
export function presetSummary(preset, t) {
  if (preset === 'keep') return t('consent.preset.keep');
  // 'asked' has no fixed scope set — it is whatever this agent put in its device-authorize call —
  // so it is summarized through requestedSummary() with the real list. Reaching here means the
  // caller offered the option without the list, and a sentence naming no areas would be a lie.
  if (preset === 'asked') return '';
  if (preset === 'custom') return t('consent.preset.custom');
  if (preset === 'full') return t('consent.preset.full');
  // The preselected level is the wildcard less WORK_EXCLUDED: what it leaves out is the sentence,
  // because a list of the areas it covers would be every area there is.
  if (preset === 'work') return t('consent.preset.work');
  const tpl = SCOPE_TEMPLATES[preset];
  if (!tpl) return '';
  // Sending is not "reading and writing your messages": the set reaches no mailbox. So the messages
  // family leaves the area list and gets a sentence of its own.
  const areas = areaLine(tpl.filter((s) => !s.startsWith('messages:')), t);
  return withOrganismWrite(withMessagesSend(t(`consent.preset.${preset}`, { areas }), tpl, t), tpl, t);
}

/** A set that may send messages says so in a sentence of its own (Jouni, 2026-10-17). */
function withMessagesSend(summary, scopes, t) {
  return scopes.includes('messages:send') ? `${summary} ${t('consent.preset.messagesSend')}` : summary;
}

/**
 * "Read and write your organisms" undersells organism:write: the word also creates organisms, deletes
 * the owner's own and changes who can see and join them (routes/organisms/crud.ts). A set holding it
 * says so in a sentence of its own.
 */
function withOrganismWrite(summary, scopes, t) {
  return scopes.includes('organism:write') ? `${summary} ${t('consent.preset.organismWrite')}` : summary;
}

/**
 * The one-line summary of what THIS agent asked for in its device-authorize call. Not a preset:
 * the set is the agent's own, so the areas come from the request rather than from a template.
 * Empty string when nothing was asked for, which is the caller's signal not to offer the option.
 */
export function requestedSummary(scopes, t) {
  const list = Array.isArray(scopes) ? scopes.filter((s) => typeof s === 'string') : [];
  if (list.length === 0) return '';
  return withOrganismWrite(t('consent.preset.asked', { areas: areaLine(list, t) }), list, t);
}

/**
 * True when these permissions cover organism:invite, read the way the node reads them: the agent may
 * invite people into the organisms its owner belongs to, and an invitation can create a new account.
 * Prefer the node's own answer (`invites_people` on GET /v1/agents) where a page has it.
 */
export function invitesPeople(scopes) {
  return expandScopes(Array.isArray(scopes) ? scopes : []).has('organism:invite');
}

/** The sentence a page shows for an agent that may invite people (Jouni, 2026-10-18). */
export function invitesSentence(t) {
  return t('consent.preset.invitesPeople');
}

/**
 * The two things a chat connector's agent does as the person, each said in plain words when these
 * permissions cover it: saving under the person's name (memory:write-as-owner), which the packages'
 * skills use for the person's progress, and saying how a text was made (provenance:write), which the
 * tools ask for. A level summary covers them in general terms; these name them, so the consent covers
 * them by name. The connector's agent holds both (Jouni, 2026-12-13). Empty when neither is covered.
 */
export function asYouLines(scopes, t) {
  const held = expandScopes(Array.isArray(scopes) ? scopes : []);
  return [['memory:write-as-owner', 'ownerWrite'], ['provenance:write', 'provenance']]
    .filter(([scope]) => held.has(scope))
    .map(([, key]) => t(`consent.asYou.${key}`));
}

/**
 * The three boundary sentences, in the order they answer fear: what this can never reach (not the
 * person's computer, files on disk, or outside accounts), who can see it (the person's own data nobody
 * until shared; what goes into a shared place or a team's app, its members),
 * and who stays in control (every action recorded, revocable at Profile › Access).
 */
export function boundaryLines(t) {
  return ['reach', 'visibility', 'control'].map((k) => t(`consent.boundary.${k}`));
}
