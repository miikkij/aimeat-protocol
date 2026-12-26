/**
 * @file public/views/appcat/rows.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One row per app, for every list of the catalogue (features.md F33–F39, F46–F47,
 *   F113–F115, F118): the number, the icon, the name with its star and markers and the line under it,
 *   what it does, its state, how often it was opened, the arrow. Pressing a row opens its panel under
 *   it: the doors (Open, the draft, Details; on another person's app Fork and Agent) and one line about
 *   where the work is. An own app's row and another person's row differ only in what the row says and
 *   which doors it has, as in the old rows.js. Drawn with the List family (cut
 *   n-mark-name-desc-state-n-arrow, index tone); no class here.
 * @structure AppRow({ sa, i, own, open, onToggle, starred }) · openApp(sa) · openDraft(sa)
 * @usage html`<${AppRow} key=${ref} sa=${sa} i=${i} own open=${ref === openRef} onToggle=${…} starred=${favs.has(ref)} />`
 * @version-history
 *   v1.10.0 — 2026-12-26 — An own app only its owner opens says so in the state column and in its line.
 *   v1.9.0 — 2026-12-24 — A row says when teams use the app (team_use, for a signed-in reader).
 *   v1.8.0 — 2026-12-08 — A row of an organism's app carries the Organisation app mark, and the wait for
 *     a responsible person (app space phase 4).
 *   v1.7.0 — 2026-12-02 — An own row names what the law still asks of the app: a mark after the name
 *     and the matters in the open row (compliance-box.js).
 *   v1.6.1 — 2026-11-28 — No star for a signed-out visitor: the stars are the signed-in person's,
 *     kept on the node, and a visitor's star filled, saved nothing and was gone on reload.
 *   v1.6.0 — 2026-11-28 — Usability review: the count of opens says what it counts ("8 opens"), and
 *     the listing state stands on the person's own rows only; on somebody else's row it said Listed
 *     to a visitor, which is the owner's fact and asks nothing of them.
 *   v1.5.0 — 2026-11-23 — An own app's open row says what the app is missing, each condition with
 *     its question mark, and offers the prompt that asks the person's AI to fix it (gaps.js GapLine).
 *   v1.4.0 — 2026-11-15 — Fork on another person's app behind an access code opens the fork dialog
 *     with the code field (needsCode), except for the operator, who forks without it (E2E audit M093).
 *   v1.3.0 — 2026-11-12 — An app that brings an agent is marked with the word (card.agent) in the
 *     tag the AI marker uses, in place of the robot emoji.
 *   v1.2.0 — 2026-10-12 — A community app's row is List `members`: its icon has a double edge.
 *   v1.1.0 — 2026-10-12 — The state column and the line say Community for an app listed to signed-in
 *     members only, on the owner's row and on another person's; only an unlisted row is faded.
 *   v1.0.0 — 2026-09-27 — Initial (appcat, the shell).
 */
import { h, Fragment } from 'preact';
import htm from 'htm';
import { Row, Name, Desc, Num, Cell, Lead, Panel } from '/components/List.js';
import { Loud, Action, Actions } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { StarToggle } from '/components/StarToggle.js';
import { getSession } from '/js/services/auth.js';
import { x, xn } from '/views/appcat/i18n.js';
import { notice, openDetail, toggleFavourite, appRef } from '/views/appcat/store.js';
import { openDialog } from '/views/appcat/dialogs/host.js';
import { openPublished, openDraftPreview, appUrl, isOperator } from '/views/appcat/dialogs/app-io.js';
import { appName, appIcon, appDesc, shipsAgents, fmtKb, fmtDate, stateOf, openToOf } from '/views/appcat/model.js';
import { GapLine } from '/views/appcat/gaps.js';
import { ComplianceMark, ComplianceLine } from '/views/appcat/compliance-box.js';

const html = htm.bind(h);

/** The state column's word for each listing. */
const STATUS_KEY = { listed: 'status.published', community: 'status.community', unlisted: 'status.parked' };

/**
 * Open a published app in a new tab, top level, never framed (F113, F118, F294): the node serves it
 * inline or sends it on to the app origin. The owner's own access-coded app carries its code (F113).
 */
export function openApp(sa) { openPublished(appUrl(sa.owner, sa.filename) + '?mode=inline', sa); }

/** Open the saved draft on its real address in a new tab (F114). */
export function openDraft(sa) {
  if (!getSession()) { notice(x('detail.draftNeedsSignin')); return; }
  openDraftPreview(sa.owner, sa.filename).catch((err) => notice((err && err.message) || x('row.draftPreviewFailed'), 'error'));
}

/** The markers after the name (F36, F46): agents, AI that generates and unlabelled AI (own rows),
 *  and the forks (other people's rows). */
function markers(sa, own) {
  const out = [];
  // What the law still asks of an own app stands first: it is the one marker that can be a duty.
  if (own) out.push(html`<${ComplianceMark} key="law" sa=${sa} />`);
  // An organism's app, and one that waits for a responsible person (app space phase 4).
  if (sa.organism) out.push(html`<${Fragment} key="org"> <${Mark} tone="dim" title=${sa.organism.name}>${x('organismApp.rowMark')}<//><//>`);
  if (sa.custody === 'organism') out.push(html`<${Fragment} key="custody"> <${Mark} kind="status" tone="attention">${x('organismApp.waitsMark')}<//><//>`);
  // Only once a team uses it: on most rows of a public node there is nothing to say.
  const use = sa.team_use;
  if (use && use.state !== 'none') out.push(html`<${Fragment} key="use"> <${Mark} tone="dim" title=${x('teamUse.hint')}>${use.state === 'everyone' ? x('teamUse.everyone') : xn('teamUse.team', use.teams)}<//><//>`);
  if (shipsAgents(sa)) out.push(html`<${Fragment} key="agent"> <${Mark} tone="dim" title=${x('card.agentHint')}>${x('card.agent')}<//><//>`);
  // The AI markers are the own list's only: the old community and favourites rows
  // (server-io.js publishedRowHtml) never drew them.
  const p = own ? sa.ai_posture : null;
  if (p && Array.isArray(p.generates) && p.generates.length) out.push(html`<${Fragment} key="gen"> <${Mark} tone="dim" title=${x('card.aiGenerativeHint')}>${x('card.aiGenerative')}<//><//>`);
  if (p && p.gap) out.push(html`<${Fragment} key="gap"> <${Mark} kind="status" tone="attention" title=${x('card.aiUnlabelledHint')}>${x('card.aiUnlabelled')}<//><//>`);
  if (!own && sa.forks > 0) {
    const lineage = (e) => { e.stopPropagation(); openDialog('lineage', { owner: sa.owner, filename: sa.filename }); };
    const key = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lineage(e); } };
    // The old row drew the fork count in the name's own letters (an unstyled .pcb-forks), pressed to
    // open the lineage; here it can also be reached with the keyboard.
    out.push(html`<span key="forks" role="button" tabIndex="0" title=${x('card.forksHint')} onClick=${lineage} onKeyDown=${key}>⑂ ${sa.forks}</span>`);
  }
  return out;
}

/**
 * @param {{ sa: any, i: number, own: boolean, open: boolean, onToggle: () => void, starred: boolean }} props
 */
export function AppRow({ sa, i, own, open, onToggle, starred }) {
  const m = sa.manifest || {};
  const ref = appRef(sa);
  const when = fmtDate(sa.created_at);
  const v = sa.version_number ? 'v' + sa.version_number : '';
  const author = m.authorDisplay || sa.owner || '';
  const meta = own ? [v, when, fmtKb(sa.size)].filter(Boolean).join(' · ') : [author, v, when].filter(Boolean).join(' · ');
  const draft = own && !!sa.has_draft;
  const listing = stateOf(sa);
  // The listing state is the owner's to read and to change; another person's row leaves it out.
  // An app only its owner opens is in nobody else's list, whatever its listing says.
  const ownerOnly = own && openToOf(sa) === 'owner';
  const state = own ? x(ownerOnly ? 'manage.openTo.owner' : STATUS_KEY[listing]) + (draft ? ' · ' + x('state.draftShort') : '') : '';
  const count = own ? (sa.downloads || 0) : (typeof sa.downloads === 'number' ? sa.downloads : null);
  const opens = count === null ? '' : xn('row.opensN', count);
  const n = String(i + 1).padStart(2, '0');
  // The stars are kept on the node, under the signed-in person: a visitor's press saved nothing and
  // was gone on reload, so the star is drawn only for a signed-in person.
  const star = sa.filename && getSession() ? html`<${StarToggle} bright on=${starred} title=${starred ? x('fav.remove') : x('fav.add')}
    onClick=${(e) => { e.stopPropagation(); toggleFavourite(ref); }} />` : null;
  const line = own
    ? (draft ? x('row.lineDraft') : ownerOnly ? x('openTo.owner') : listing === 'unlisted' ? x('row.lineUnlisted')
      : listing === 'community' ? x('row.lineCommunity') : x('row.linePublished', { v, date: when }))
    : x('row.lineBy', { owner: author, date: when });
  const doors = own
    ? html`
      <${Loud} title=${draft ? x('card.openReleasedHint') : x('card.openHint')} onClick=${() => openApp(sa)}>${x('card.open')}<//>
      ${draft ? html`<${Action} title=${x('card.openStagingHint')} onClick=${() => openDraft(sa)}>${x('card.openDraft')}<//>` : null}
      <${Action} title=${x('ctx.details')} onClick=${() => openDetail(sa)}>${x('card.details')}<//>`
    : html`
      <${Loud} onClick=${() => openApp(sa)}>${x('card.view')}<//>
      ${sa.forkable ? html`<${Action} title=${x('card.forkHint')} onClick=${() => openDialog('fork', { owner: sa.owner, filename: sa.filename, version: sa.version_number || 0, needsCode: !!sa.protected && !isOperator() })}>${x('card.fork')}<//>` : null}
      ${shipsAgents(sa) ? html`<${Action} title=${x('card.agentHint')} onClick=${() => openDialog('agents', { owner: sa.owner, filename: sa.filename })}>${x('card.agent')}<//>` : null}
      <${Action} title=${x('ctx.details')} onClick=${() => openDetail(sa)}>${x('card.details')}<//>`;
  return html`<${Row} order=${i} open=${open} onToggle=${onToggle} faded=${listing === 'unlisted'} members=${listing === 'community'}>
    <${Cell} sign>${n}<//>
    <${Lead} text=${appIcon(sa)} />
    <${Name} before=${star} after=${markers(sa, own)} meta=${meta}>${appName(sa)}<//>
    <${Desc} clip>${appDesc(sa)}<//>
    <${Cell}>${state}<//>
    <${Num}>${opens}<//>
    <${Cell}>${open ? '↓' : '→'}<//>
    ${open ? html`<${Panel}><${Actions}>${doors}<//><${Note} kind="hint">${line}<//>${own ? html`<${ComplianceLine} sa=${sa} /><${GapLine} sa=${sa} />` : null}<//>` : null}
  <//>`;
}

export default AppRow;
