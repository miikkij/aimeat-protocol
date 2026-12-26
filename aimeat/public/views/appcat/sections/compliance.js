/**
 * @file public/views/appcat/sections/compliance.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Laws and obligations", first on the person's own app: what the law
 *   still asks of the app, each matter with whether a law requires it or it is recommended, which law,
 *   why it applies, and two ways to act: copy the prompt that asks the person's own AI to do it, or go
 *   to the section of this page that holds the controls. The prompt for every matter at once stands
 *   above them. The node decides what is open (services/app/internal/compliance-check.ts); this section words
 *   it. The view is read once by the detail (detail.js, GET /v1/apps/:owner/:filename/compliance) and
 *   passed as d.compliance, because the masthead and the rail read it too.
 *   (wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks)
 * @structure meta · ComplianceSection({ d }) · MatterBox · factsLine
 * @usage const mod = await import('./sections/compliance.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   v1.1.0 — 2026-12-24 — A part the server could not read is said, and nothing is called clear then
 *     (security review portion 52, F-7e88f1e0c8).
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { tOr } from '/js/i18n.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { Box } from '/components/Box.js';
import { Stack } from '/components/Layout.js';
import { HelpTip } from '/components/HelpTip.js';
import { x, xn } from '/views/appcat/i18n.js';

const html = htm.bind(h);
const X = (key, vars) => x('compliance.' + key, vars);

/** The page's explanation of the whole matter (explain.concept.appCompliance.*). */
export const COMPLIANCE_CONCEPT = 'concept.appCompliance';

export const meta = { id: 'compliance', title: 'compliance.sectionTitle', show: (d) => !!(d && d.isOwnPublished) };

/** The facts of one matter in the page's words: the pages, the gaps, the open questions, the sale lines. */
export function factsLine(m) {
  const f = (m && m.facts) || {};
  if (Array.isArray(f.pages) && f.pages.length) return X('facts.pages', { pages: f.pages.map((k) => x('legal.kind.' + k)).join(', ') });
  if (Array.isArray(f.gaps) && f.gaps.length) return f.gaps.map((k) => tOr('admin.compliance.records.kind.' + k, k)).join(' · ');
  if (typeof f.open === 'number' && f.open > 0) return xn('compliance.facts.open', f.open);
  if (Array.isArray(f.lines) && f.lines.length) return f.lines.map((id) => X('saleLine.' + id)).join(' · ');
  return '';
}

/** Copy a prompt, and say so in the page's notice. */
function CopyAi({ prompt, loud, d, children }) {
  const Btn = loud ? Loud : Action;
  return html`<${Btn} small=${!loud} copy=${prompt} copiedLabel=${X('copied')}
    onCopied=${() => d.notice(X('copiedNotice'), 'success')}>${children}<//>`;
}

/** One matter: its name, whether a law requires it, the law, why, the facts, and the two ways to act. */
function MatterBox({ m, d }) {
  const must = m.level === 'must';
  const facts = factsLine(m);
  return html`
    <${Box} tone=${must ? 'attention' : 'waiting'} name=${X('m.' + m.id + '.title')}
      marks=${html` <${Mark} kind="status" tone=${must ? 'danger' : 'attention'}>${X('level.' + m.level)}<//> <${Mark}>${X('law.' + m.law)}<//>`}
      doors=${html`
        <${CopyAi} prompt=${m.prompt} d=${d}>${X('askOne')}<//>
        <${Action} small onClick=${() => d.scrollTo(m.section)}>${X('goTo')}<//>`}>
      <${Note} kind="hint">${X('m.' + m.id + '.why')}<//>
      ${facts ? html`<${Note} kind="quiet" size="small">${facts}<//>` : null}
    <//>`;
}

export default function ComplianceSection({ d }) {
  const view = d.compliance;
  if (d.complianceError) return html`<${Note} kind="hint" chapter>${d.complianceError}<//>`;
  if (!view) return html`<${Note} kind="hint" chapter>${X('loading')}<//>`;
  const title = X('title');
  const lead = html`<${Note} kind="lead" chapter>${X('lead')} <${HelpTip} term=${COMPLIANCE_CONCEPT} label=${title} /><//>`;
  // A part the server could not read: the list is not the whole of it, and nothing here is "clear".
  const unread = (view.unread || []).length ? html`<${Note} kind="state" tone="attention">${X('unread')}<//>` : null;
  if (!view.matters.length) {
    return html`${lead}${unread || html`<${Note} kind="state" tone="fine">${X('clear')}<//>`}`;
  }
  return html`
    ${lead}
    ${unread}
    <${Note} kind="state" tone=${view.must ? 'danger' : 'attention'}>${X('summary.' + (view.must ? (view.should ? 'both' : 'must') : 'should'), { must: view.must, should: view.should })}<//>
    <${Actions} chapter><${CopyAi} loud prompt=${view.prompt} d=${d}>${X('askAll')}<//><//>
    <${Note} kind="aside" size="small" chapter>${X('askHint')}<//>
    <${Stack} gap="medium">${view.matters.map((m) => html`<${MatterBox} key=${m.id} m=${m} d=${d} />`)}<//>`;
}
