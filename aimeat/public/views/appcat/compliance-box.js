/**
 * @file public/views/appcat/compliance-box.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the law still asks of the person's own apps, where they meet it in the list
 *   (wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks):
 *   - ComplianceBox, the first thing under the masthead of Your apps, in the attention colour: how
 *     many apps have a matter a law requires and how many only recommended ones, each a press that
 *     filters the list, and the prompt that asks the person's own AI to go through them all;
 *   - ComplianceMark, after an own app's name: how many matters a law requires of it, as a small count
 *     with the words in its title;
 *   - ComplianceLine, in an own app's open row: the matters by name. The row's Details button opens
 *     the app's page, where the first section words each one.
 *   The node decides what is open (GET /v1/compliance/apps, services/app/internal/compliance-check.ts); the
 *   store keeps it as `compliance` (store.js). Own apps only.
 * @structure ComplianceBox({ active, onPick }) · ComplianceMark({ sa }) · ComplianceLine({ sa })
 * @usage html`<${ComplianceBox} active=${stateFilter} onPick=${chooseState} />`
 * @version-history
 *   v1.2.0 — 2026-12-24 — The box names the apps that could not be checked in full (security review
 *     portion 52, F-7e88f1e0c8).
 *   v1.1.0 — 2026-12-09 — The open row's line has no button of its own: "Open the details" opened the
 *     same page as the row's Details button beside it.
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Mark } from '/components/Mark.js';
import { Action } from '/components/Action.js';
import { HelpTip } from '/components/HelpTip.js';
import { x, xn } from '/views/appcat/i18n.js';
import { useCatalog, complianceOf, notice } from '/views/appcat/store.js';

const html = htm.bind(h);
const X = (key, vars) => x('compliance.' + key, vars);

/** How many apps that could not be checked the box names; the rest are a number. */
const UNREAD_NAMED = 10;

/**
 * The box over Your apps. Draws nothing until the matters are read, nor when no own app has one
 * open (each app's page says that it is clear) and every app could be checked.
 * @param {{ active: string|null, onPick: (key: string) => void }} props
 */
export function ComplianceBox({ active, onPick }) {
  const cat = useCatalog();
  const c = cat.compliance;
  if (!c) return null;
  const unread = c.unread || [];
  if (!c.withRequired && !c.withRecommended && !unread.length) return null;
  const title = X('title');
  const name = html`${title} <${HelpTip} term="concept.appCompliance" label=${title} />`;
  const doors = html`
    ${c.withRequired ? html`<${Action} small pressed=${active === 'lawMust'} onClick=${() => onPick('lawMust')}>${X('box.must')}: ${xn('mast.count', c.withRequired)}<//>` : null}
    ${c.withRecommended ? html`<${Action} small pressed=${active === 'lawShould'} onClick=${() => onPick('lawShould')}>${X('box.should')}: ${xn('mast.count', c.withRecommended)}<//>` : null}
    ${c.prompt ? html`<${Action} small copy=${c.prompt} copiedLabel=${X('copied')} onCopied=${() => notice(X('copiedNotice'), 'success')}>${X('askAll')}<//>` : null}`;
  return html`<${Box} tone=${c.withRequired ? 'attention' : 'waiting'} name=${name} doors=${doors}>
    <${Note} kind="hint">${X('box.lead')}<//>
    ${unread.length ? html`<${Note} kind="hint">${X('box.unread', { apps: unread.slice(0, UNREAD_NAMED).join(', ') + (unread.length > UNREAD_NAMED ? ` (+${unread.length - UNREAD_NAMED})` : '') })}<//>` : null}
  <//>`;
}

/**
 * After an own app's name: how many matters a law requires of it, as the small count in the colour
 * of something that waits for the person, with the words in its title. A word mark took half the
 * name's width at 1280 px; the recommended ones are left to the box and the open row.
 */
export function ComplianceMark({ sa }) {
  const v = complianceOf(sa);
  if (!v || !v.must) return null;
  const words = xn('compliance.mark.must', v.must) + '. ' + X('mark.mustHint');
  return html` <${Mark} kind="count" tone="waiting" title=${words}>${v.must}<//>`;
}

/**
 * In an own app's open row: the matters by name, and the way to the app's page. A missing data map
 * is left out here: the row's "Something missing" line under it names it already.
 */
export function ComplianceLine({ sa }) {
  useCatalog();
  const v = complianceOf(sa);
  const shown = v && Array.isArray(v.matters) ? v.matters.filter((m) => m.id !== 'data_map') : [];
  if (!shown.length) return null;
  const names = shown.map((m) => X('m.' + m.id + '.title') + (m.level === 'must' ? ' (' + X('level.must') + ')' : '')).join(' · ');
  // The row's own Details button opens the same page, so the line has no button of its own.
  return html`<${Note} kind="hint">${X('rowLead')} ${names}<//>`;
}
