/**
 * @file compliance-tab.ai-act.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 14 of the operator's Compliance page: the AI Act status of the whole server as
 *   one table of obligation, evidence and gap (report.ai_act, services/compliance/ai-act-status.ts).
 *   Each row names its article, says what the server holds as evidence and what is missing, and its
 *   button opens the admin page where the gap is fixed. The section prints alone as a PDF, and it is
 *   part of the page's whole printout (compliance-tab.print.js).
 *
 *   COUNTS ONLY. The operator learns how many people have no recorded AI onboarding and in which
 *   team, never who: the dialog lists the teams with their counts and the people in no team as one
 *   count. A team lead sees the names of their own team (aimeat_team_status).
 *
 *   Made of the component kit: it passes data and never a class.
 * @structure AiActSection (default) · MissingDialog
 * @usage html`<${AiActSection} aiAct=${report.ai_act} switchPage=${switchPage} onPrint=${printAiAct} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-ai-act-tila-yhdell-sivulla-velvoitteet-todisteet-ja-puutteet).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { Section } from '/components/Section.js';
import { Note } from '/components/Note.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Modal } from '/components/Modal.js';
import { List, Row, Name, Num } from '/components/List.js';
import { AiActTable, AiActNote, tabOfFix } from '../ai-act-table.js';

const html = htm.bind(h);
const A = (key, vars) => t('aiAct.' + key, vars);

/** Where onboardings are missing: one line per team and one for the people in no team. Counts only. */
function MissingDialog({ open, onClose, literacy }) {
  const e = literacy?.evidence || {};
  const teams = e.by_team || [];
  const outsideAll = (e.missing_outside_teams || 0) + (e.recorded_outside_teams || 0);
  return html`
    <${Modal} open=${open} onClose=${onClose} title=${A('missing.title')} size="md"
      footer=${html`<${Action} onClick=${onClose}>${A('missing.close')}<//>`}>
      <${Note} kind="caption">${A('missing.lead')}<//>
      <${List} cols="name-n-n" keepCols head=${[A('missing.col.team'), A('missing.col.recorded'), A('missing.col.missing')]}>
        ${teams.map((team) => html`<${Row} key=${team.organism_id}>
          <${Name}>${team.names?.[getLocale()] || team.name}<//>
          <${Num}>${`${team.recorded}/${team.members}`}<//>
          <${Num} strong=${team.members - team.recorded > 0}>${String(team.members - team.recorded)}<//>
        <//>`)}
        <${Row} key="outside">
          <${Name}>${A('missing.outside')}<//>
          <${Num}>${`${e.recorded_outside_teams || 0}/${outsideAll}`}<//>
          <${Num} strong=${(e.missing_outside_teams || 0) > 0}>${String(e.missing_outside_teams || 0)}<//>
        <//>
      <//>
      ${teams.length === 0 ? html`<${Note} kind="quiet">${A('missing.none')}<//>` : null}
    <//>`;
}

export default function AiActSection({ aiAct, switchPage, onPrint }) {
  const [missingOpen, setMissingOpen] = useState(false);
  if (!aiAct) return null;
  const literacy = (aiAct.rows || []).find((r) => r.code === 'ai-literacy');
  // A row's button: the admin page that fixes the gap, or the section of this page it names.
  const openFix = (fix) => {
    const to = tabOfFix(fix);
    if (!to) return;
    if (to.tab === 'compliance') { document.getElementById(to.anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    switchPage?.(to.tab);
  };
  return html`
    <${Section} id="adm-cmp-14" num="14" title=${A('title')}>
      <${Note} kind="lead">${A('lead.node')}<//>
      <${AiActTable} status=${aiAct} onDoor=${openFix} />
      <${Actions} under>
        <${Loud} control onClick=${onPrint}>${A('print')}<//>
        <${Action} small onClick=${() => setMissingOpen(true)}>${A('showMissing')}<//>
      <//>
      <${AiActNote} status=${aiAct} />
      ${missingOpen ? html`<${MissingDialog} open=${missingOpen} onClose=${() => setMissingOpen(false)} literacy=${literacy} />` : null}
    <//>`;
}
