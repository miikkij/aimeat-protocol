/**
 * @file public/views/appcat/detail-groups.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the app detail's sections are grouped, and which of them ask for a look.
 *
 *   Jouni, 2026-10-04: the detail's "On this page" list had 22 items in one run and he kept losing
 *   his place in it. The sections are grouped by why a person opens the page, the page follows the
 *   same order, and the rail names each group:
 *   - Edit: where the work is, editing with AI, the working-copy history, the versions, the actions;
 *   - What this is: about, the design spec, where the app puts what, what it needs, its skills;
 *   - Building together: the roadmap, who else may build it, the audit log;
 *   - Publishing and visibility: server settings, opening to the internet on a closed node, visitors, search, marks, legal pages, promotion;
 *   - Money and agents: the EXCHANGE listing, tool sales, costs and contracts, bundled agents.
 *   Every group shows all its sections; nothing folds away (Jouni).
 *
 *   A section asks for a look when the catalogue's own "something missing" test (model.js kunto)
 *   says the app lacks what that section fixes, when the design spec is missing or behind the app's
 *   version, or when a legal page the app ought to have is missing. Owner only: those facts are the
 *   owner's (the listing gives nobody else spec_check or the manifest's spec stamp).
 * @structure GROUPS · SECTION_IDS · attentionOf(d, flags)
 * @usage const att = attentionOf(d, kunto(row, bound)); att.spec → ['…'] or undefined
 * @version-history
 *   v1.13.0 — 2026-12-20 — "Roles in Central services" (mscRoles) after Organisation in Together
 *     (sections/msc-roles.js).
 *   v1.12.0 — 2026-12-20 — "Errors" (errors) after Versions in Edit: the errors that happened in the
 *     owner's app in people's browsers, beside the version they happened in (sections/errors.js).
 *   v1.11.0 — 2026-12-15 — "Microservices Central" (msc) after "Application data" in What this is: the
 *     applications the app shows from a Central and its backend services there (sections/msc.js).
 *   v1.10.0 — 2026-12-12 — "Feedback" (feedback) after the roadmap in Together: what people told the
 *     app's author, and its handling (sections/feedback.js).
 *   v1.9.0 — 2026-12-08 — "Application data" (appdata) after the data map in What this is, and
 *     "Organisation" (organism) first in Building together (app space phase 4).
 *   v1.8.0 — 2026-12-04 — "Parts" joins "What this is", after what the app needs: the reusable
 *     parts the app holds a copy of and the parts taken out of it (sections/parts.js).
 *   v1.7.0 — 2026-12-02 — "Laws and obligations" (compliance) is the first group, on the owner's own
 *     app: what the law still asks of it. Each open matter marks the section that fixes it in the rail.
 *   v1.6.0 — 2026-12-01 — "Own addresses" (domains) after "Open to the internet" in Publishing and visibility.
 *   v1.5.0 — 2026-11-27 — "Members" (members) before the people registered without an account in
 *     Building together: who holds a role, how far they paid, and what a role costs.
 *   v1.4.0 — 2026-11-01 — "People registered without an account" (people) after the builders in
 *     Building together (WP9d).
 *   v1.3.0 — 2026-10-29 — "Structure" (structure) after About in What this is: the app's steps and the
 *     way to its structure page.
 *   v1.2.0 — 2026-10-28 — "EU AI Act questions" (aiact) after the AI labels in Publishing and visibility.
 *   v1.1.0 — 2026-10-25 — "Open to the internet" (internet) after Manage in Publishing and visibility.
 *   v1.0.0 — 2026-10-04 — Initial (wish-appcatin-sovellussivulle-design-spec-roadmap-rakentajat-ja-l).
 */
import { x } from '/views/appcat/i18n.js';

/** The groups in page order; each names its sections in page order. */
export const GROUPS = [
  { id: 'law', title: 'compliance.title', ids: ['compliance'] },
  { id: 'edit', title: 'detail.groupEdit', ids: ['work', 'ai', 'history', 'versions', 'errors', 'actions'] },
  { id: 'what', title: 'detail.groupWhat', ids: ['about', 'structure', 'spec', 'datamap', 'appdata', 'msc', 'needs', 'parts', 'skills'] },
  { id: 'together', title: 'detail.groupTogether', ids: ['organism', 'mscRoles', 'roadmap', 'feedback', 'builders', 'members', 'people', 'audit'] },
  { id: 'publish', title: 'detail.groupPublish', ids: ['manage', 'internet', 'domains', 'visitors', 'search', 'marks', 'aiact', 'legal', 'promote'] },
  { id: 'money', title: 'detail.groupMoney', ids: ['odps', 'monetize', 'cost', 'agents'] },
];

/** Every section in page order. */
export const SECTION_IDS = GROUPS.flatMap((g) => g.ids);

/** Which section fixes each "something missing" condition of the catalogue (model.js KUNTO_KEYS). */
const KUNTO_SECTION = { noMap: 'datamap', noAi: 'marks', specOff: 'ai', seoOff: 'search', noShot: 'actions', noSkill: 'skills' };

/**
 * The sections that ask for a look, each with the reasons in words: { [sectionId]: string[] }.
 * `flags` is model.js kunto(row, bound) for the app; nothing asks on somebody else's app.
 */
export function attentionOf(d, flags) {
  const out = {};
  if (!d || !d.isOwn) return out;
  // A reason is said once per section: a missing data map is both a "something missing" condition and a matter of law.
  const add = (id, why) => { const list = (out[id] = out[id] || []); if (!list.includes(why)) list.push(why); };
  for (const [key, id] of Object.entries(KUNTO_SECTION)) if (flags && flags[key]) add(id, x('kunto.' + key));
  const stamp = d.manifest && d.manifest.designSpec;
  if (!stamp) add('spec', x('detail.specMissing'));
  else if (typeof stamp.version === 'number' && stamp.version < (d.version || 0)) add('spec', x('detail.specBehind'));
  // What the law asks: each open matter marks the section that holds its controls, and the summary
  // section when one is required. Until it is read, the legal pages' own count stands in.
  const law = d.compliance && Array.isArray(d.compliance.matters) ? d.compliance.matters : null;
  if (law) {
    for (const m of law) add(m.section, x('compliance.m.' + m.id + '.title'));
    if (law.some((m) => m.level === 'must')) add('compliance', x('compliance.level.must'));
  } else {
    const missing = d.legal && d.legal.readiness && Array.isArray(d.legal.readiness.missing) ? d.legal.readiness.missing.length : 0;
    if (missing) add('legal', x('legal.chip', { n: missing }));
  }
  return out;
}
