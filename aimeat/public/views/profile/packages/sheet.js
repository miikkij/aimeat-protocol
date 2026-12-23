/**
 * @file public/views/profile/packages/sheet.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package's "what you get" sheet, on its page in Get apps (appcat/get-page.js), for a
 *   package of this AIMEAT (guided journey P3). The sheet is the server's (GET /v1/packages/:group
 *   `sheet`, services/package-sheet.ts), so the page and the person's AI read the same thing: what to
 *   ask their AI, which agents come with it, the tools its apps offer, what runs on its own and which
 *   guides their AI gets, and the permissions its apps ask for with the choice to give them at install.
 *   `ctx` is { sheets, grantApps, setGrantApps }. Composed from Facts and Check; writes no class.
 * @structure sheetRows(ctx, o) · appApprovalBlock(ctx, o, key, own)
 * @usage <${Facts} rows=${[...sheetRows(ctx, { group }), appApprovalBlock(ctx, { group }, group, false)]} />
 * @version-history
 *   v1.5.0 — 2026-12-23 — The prompts of a bundled package are shown in the page's language
 *     (js/services/seeded-text.js).
 *   v1.4.0 — 2026-12-14 — The guides a set install opens to the members of its shared place have a row
 *     of their own (`guidesForMembers`; fourth chat walk C5).
 *   v1.3.0 — 2026-12-05 — Moved with the offers to Get apps (the Packages page redesign): sheetRows in
 *     place of sheetBlock, without the data rows (the entry page says what the apps keep) and with a
 *     schedule in words; the settings an install asks are Get apps' own (config-needs), so asksBlock and
 *     missingAsks are gone.
 *   v1.2.0 — 2026-10-04 — appApprovalBlock: what the apps ask for, and the check that approves them
 *     at install for someone else's package (`grant_apps`); the owner's own package only says so.
 *   v1.1.0 — 2026-10-02 — The tools the apps offer to agents, as the package carries them (no prices).
 *   v1.0.0 — 2026-10-01 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { Check } from '/components/Check.js';
import { t } from '/js/i18n.js';
import { areaLine } from '/js/consent-vocab.js';
import { packageSheetText } from '/js/services/seeded-text.js';
import { cronWords } from '/views/profile/scheduler/cron-words.js';
import { x } from './frame.js';

const html = htm.bind(h);
const lines = (items) => html`${items.map((s, i) => html`<div key=${i}>${s}</div>`)}`;

/**
 * What the package gives beyond its apps, in the facts a person decides on: what to ask their AI, the
 * agents it brings, the tools its apps offer, what runs on its own (its schedule in words) and the
 * guides their AI gets. What its apps keep is the entry page's own part (get-data.js), so it is not
 * said twice. Null until the sheet has been read; `rows` gives the Facts rows alone.
 */
export function sheetRows(ctx, o) {
  const s = ctx.sheets?.[o.group];
  if (!s) return [];
  return [
    s.prompts?.length && { k: x('sheetAskK'), v: lines(packageSheetText(o.group, s).prompts), sub: x('sheetAskSub') },
    s.agents?.length && { k: x('sheetAgentsK'), v: lines(s.agents.map((a) => `${a.name} (${a.app})${a.purpose ? ': ' + a.purpose : ''}`)), sub: x('sheetAgentsSub') },
    s.tools?.length && { k: x('sheetToolsK'), v: lines(s.tools.map((tool) => `${tool.name} (${tool.app})${tool.description ? ': ' + tool.description : ''}`)), sub: x('sheetToolsSub') },
    s.runsOnItsOwn?.length && { k: x('sheetRunsK'), v: lines(s.runsOnItsOwn.map((r) => `${r.component}: ${r.what}${r.when ? ` (${cronWords(r.when)})` : ''}`)), sub: x('sheetRunsSub') },
    s.guides?.length && { k: x('sheetGuidesK'), v: s.guides.join(', '), sub: x('sheetGuidesSub') },
    s.guidesForMembers?.length && { k: x('sheetGuidesMembersK'), v: s.guidesForMembers.join(', '), sub: x('sheetGuidesMembersSub') },
  ].filter(Boolean);
}

/**
 * What the package's apps ask for, and the owner's choice about it (Jouni, 2026-10-04: installing it
 * is approving it; for someone else's package the person sees what the apps need and chooses). Your
 * own package's apps are approved at install, so it only says so. Someone else's: a check, off by
 * default; ticked, the install approves the apps (`grant_apps`), otherwise each app asks on its
 * first visit. Null when the package has no apps or the sheet has not been read.
 */
export function appApprovalBlock(ctx, o, key, own) {
  const access = ctx.sheets?.[o.group]?.appAccess ?? [];
  if (!access.length) return null;
  const list = lines(access.map((a) => `${a.app}: ${areaLine(a.scopes, t) || a.scopes.join(', ')}`));
  if (own) return { k: x('appsApproveK'), v: list, sub: x('appsApproveOwn') };
  return { k: x('appsApproveK'), v: html`${list}
    <${Check} checked=${!!ctx.grantApps?.[key]} onChange=${(on) => ctx.setGrantApps(key, on)} hint=${x('appsApproveHint')}>${x('appsApproveCheck')}<//>` };
}
