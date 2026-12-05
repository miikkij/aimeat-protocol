/**
 * @file public/views/profile/mcp/tools.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two parts of the MCP page that come from the people who run the service (design
 *   canvas "Omistaja: Pääsy ja turvallisuus, Yhdistä tekoälysi", feature 15).
 *
 *   The invitations: the operator asked this person to connect a program to their account. One row
 *   per program, with the way to the connect steps and the way to wave it away. It stands first on
 *   the page while there is one, because it waits for the person.
 *
 *   The question "which AI tools do you use at work", which the team onboarding asks: one block per
 *   team the person is in. It says what is kept of the answer before the person answers (only that
 *   they answered, or also the tool names when the team lead asked for names), takes the tools as
 *   tags, and says when it was answered. An answer is given once per team.
 *
 *   Pure render over the ctx bag, made of the component kit: the page passes data and never a class.
 * @structure secInvites(ctx, n, first, openConnect) · secTools(ctx, n)
 * @usage import { secInvites, secTools } from './tools.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { Section } from '/components/Section.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Marks, Mark } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { TagInput } from '/components/TagInput.js';
import { Stack } from '/components/Layout.js';
import { m, day } from './frame.js';

/** The operator's invitations to connect a program. */
export function secInvites(ctx, n, first, openConnect) {
  const invitations = ctx.toolsQ?.invitations || [];
  return html`
    <${Section} id="mcp-invites" num=${n} title=${m('invitesTitle')} count=${invitations.length} first=${first}>
      <${Note} kind="lead">${m('invitesLead')}<//>
      <${List} cols="name-desc-doors" head=${[m('invitesColProgram'), m('invitesColAsked'), '']}>
        ${invitations.map((i) => html`
          <${Row} key=${i.program}>
            <${Name}>${i.name}<//>
            <${Desc}>${m('invitesAsked', { date: day(i.invited_at) })}<//>
            <${Doors}>
              <${Action} small row onClick=${() => openConnect(true)}>${m('invitesConnect')}<//>
              <${Action} small row soft disabled=${ctx.toolBusy === i.program} onClick=${() => ctx.dismissInvite(i)}>${m('invitesDismiss')}<//>
            <//>
          <//>`)}
      <//>
      <${Note}>${m('invitesHint')}<//>
    <//>`;
}

/** One team's question: what is kept, then the answer or the field for it. */
function teamBlock(ctx, team) {
  const kept = team.tool_names_kept ? m('toolsKeptNames') : m('toolsKeptSum');
  if (team.answered_at) {
    return html`
      <${Stack} gap="small" key=${team.organism_id}>
        <${SubHeading}>${team.name}<//>
        <${Note}>${m('toolsAnsweredOn', { date: day(team.answered_at) })} ${kept}<//>
        ${team.ai_tools ? html`<${Marks}>${team.ai_tools.length
          ? team.ai_tools.map((tool) => html`<${Mark} key=${tool}>${tool}<//>`)
          : html`<${Mark} tone="dim">${m('toolsNone')}<//>`}<//>` : null}
      <//>`;
  }
  const draft = ctx.toolDrafts[team.organism_id] || [];
  const busy = ctx.toolBusy === team.organism_id;
  return html`
    <${Stack} gap="small" key=${team.organism_id}>
      <${SubHeading}>${team.name}<//>
      <${Note}>${kept}<//>
      <${TagInput} adder label=${m('toolsField')} hint=${m('toolsFieldHint')} tags=${draft}
        onChange=${(tags) => ctx.setToolDraft(team.organism_id, tags)} placeholder=${m('toolsPlaceholder')} removeLabel=${m('toolsRemove')} />
      <${Actions}>
        <${Loud} control disabled=${busy || !draft.length} onClick=${() => ctx.answerTools(team, draft)}>${m('toolsSave')}<//>
        <${Action} small soft disabled=${busy} onClick=${() => ctx.answerTools(team, [])}>${m('toolsSaveNone')}<//>
      <//>
    <//>`;
}

/** The question about AI tools, one block per team that asks it. */
export function secTools(ctx, n) {
  const teams = ctx.toolsQ?.teams || [];
  const open = teams.filter((team) => !team.answered_at).length;
  return html`
    <${Section} fold id="mcp-tools" num=${n} title=${m('toolsTitle')} sub=${open ? m('toolsWaiting') : m('toolsAnswered')}
      open=${ctx.folds.tools} onToggle=${() => ctx.setFold('tools', !ctx.folds.tools)}>
      <${Note} kind="lead">${m('toolsLead')}<//>
      <${Stack} gap="large">${teams.map((team) => teamBlock(ctx, team))}<//>
      <${Note}>${m('toolsHint')}<//>
    <//>`;
}
