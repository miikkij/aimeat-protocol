/**
 * @file public/components/ConversationPane.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The messenger's frame (component plan C2, "Thread and Composer"): the two panes (the
 *   list of conversations beside the open one, one at a time on a phone with a way back, and over the
 *   whole screen while one is open), the open pane's column, its head (who, their presence, the
 *   subject, "sent by your agent", the address kept for a screen reader, and the head's ways on),
 *   the "replying to" bar over the composer, the line that says a conversation is read only, the
 *   compose fields, a scrolling part of a pane, and a strip across the pane (an agent's commands, a
 *   command to fill in, an agent's schedule). A page passes words and what a press does; it never
 *   writes a class. The look is css/components/conversation-pane.css.
 *
 *   The heights are measured, not guessed: the page's hook publishes the distance from the panes'
 *   top edge to the window's bottom as --conversation-desk-avail (views/profile/inbox-tab/
 *   use-thread-ux.js), and on a phone the open pane is pinned to the visible area, --vv-top and
 *   --vv-height (js/visual-viewport.js).
 * @structure Panes({ open, backLabel, onBack, side, head, label, framed, folded, unfold, width, marks, wider, narrower, children }) · Pane({ empty, page, children }) ·
 *   PaneHead({ picture, name, nameTitle, presence, subject, via, address, before, children }) ·
 *   PaneDoor({ mark, label, title, pressed, onClick }) · PaneFields({ children }) ·
 *   ReplyBar({ label, text, onJump, cancelLabel, onCancel }) · PaneNote({ children }) ·
 *   PaneScroll({ gap, children }) · PaneStrip({ grey, children })
 * @usage html`<${Panes} open=${mode !== 'idle'} backLabel=${t('inbox.back')} onBack=${goIdle} side=${list}>
 *          <${Pane}><${PaneHead} picture=${peer} name=${name} presence=${peer} subject=${s} address=${peer}>
 *            <${PaneDoor} label=${t('inbox.ai.replyWithAi')} onClick=${…} /><//>…<//><//>`
 *   `Pane page`: the pane as a page's column (the broadcast form, tracked responses, results): its
 *   height follows its words and its head is left out, as the page head already says it.
 *   A PaneDoor's words hide when the pane is narrow (below 620px of pane), its mark stays.
 *   `Panes framed`: the same two panes on a page, in one frame (a list with its `head` beside the
 *   thing opened from it; `label` names the list): html`<${Panes} framed label=${x('find')}
 *     head=${searchAndFilters} side=${rows}>${editor}<//>`
 * @version-history
 *   v1.3.0 — 2026-11-30 — Panes `width` ('full' | 'marks' | 'hidden'), `marks`, `wider`, `narrower`:
 *     the list has three widths on a wide screen, the middle one a column of pictures
 *     (ConversationMarks) under the two width controls. `folded` + `unfold` still draw the bare strip.
 *   v1.2.1 — 2026-11-27 — The reply bar's cancel draws the close Glyph instead of the ✕ letter.
 *   v1.2.0 — 2026-11-27 — Panes `folded` + `unfold`: on a wide screen the list folds to a narrow
 *     strip with the control that opens it again, so the open conversation gets the width.
 *   v1.1.0 — 2026-09-27 — `Panes framed` + `head` + `label`: the admin System Prompts page's list beside
 *     the open prompt (components/Panes.js, admin page group G3, folded in: one component for a list
 *     beside the thing opened from it). Its look moved from panes.css into conversation-pane.css; the
 *     messenger's panes draw as before.
 *   v1.0.0 — 2026-09-26 — Initial, moved with their values from css/views/inbox.css and
 *     inbox-poster.css (.inbox-body, .inbox-back, .inbox-side, .inbox-panel, .inbox-thread-head and
 *     its id, name, subject, via and address, .inbox-replybar*, .inbox-announce-note,
 *     .inbox-compose-fields, .inbox-tracked-list / .inbox-results, .inbox-cmdbar / -cmdfill / -sched
 *     strips, .inbox-empty, the phone's one-pane and full-screen rules and the pane's container query).
 */
import { h } from 'preact';
import htm from 'htm';
import { Avatar } from '/components/Avatar.js';
import { PresenceDot } from '/components/PresenceDot.js';
import { Action, Icon, Chevron, Glyph } from '/components/Action.js';

const html = htm.bind(h);
const cx = (...parts) => parts.filter(Boolean).join(' ');

/** The two panes: the list (`side`) beside the open one (children). On a phone one at a time, the way
 *  back over the open one, and the open one over the whole screen.
 *  `framed` (added by admin page group G3's merge): a long list beside the one thing opened from it
 *  in one frame, on a page rather than a messenger (the operator's System Prompts): `head` stands
 *  over the list and does not scroll, the rows (`side`) scroll inside their pane, the opened thing
 *  (children) scrolls on its own; `label` names the list pane for a screen reader. Under a wide
 *  desktop (1400px) the list stands over the opened thing and is kept short; both stay in sight. */
export function Panes({ open, backLabel, onBack, side, head, label, framed, folded, unfold, width, marks, wider, narrower, children }) {
  if (framed) {
    return html`
      <div class="conversation-panes-framed">
        <div class="conversation-panes-framed-list" role="region" aria-label=${label}>
          ${head ? html`<div class="conversation-panes-framed-head">${head}</div>` : null}
          <div class="conversation-panes-framed-rows">${side}</div>
        </div>
        <div class="conversation-panes-framed-open">${children}</div>
      </div>`;
  }
  // The list's width (a wide screen only; a phone shows one pane at a time anyway): 'full' the list,
  // 'marks' a narrow column (`marks`, the pictures) under the two width controls, 'hidden' a bare
  // strip with the control that widens it. `wider` and `narrower` are { label, onClick }; the full
  // list carries its own narrower control. `folded` + `unfold` is the older two-width form.
  const shown = width || (folded ? 'hidden' : 'full');
  const widen = wider || unfold;
  const strip = shown === 'full' ? null : html`
    <div class="conversation-panes-strip">
      <div class="conversation-panes-widths">
        ${shown === 'marks' && narrower ? html`<${Icon} small label=${narrower.label} onClick=${narrower.onClick}><${Chevron} left /><//>` : null}
        ${widen ? html`<${Icon} small label=${widen.label} onClick=${widen.onClick}><${Chevron} /><//>` : null}
      </div>
      ${shown === 'marks' ? marks : null}
    </div>`;
  return html`
    <div class=${cx('conversation-panes', 'poster-row--thing', open && 'conversation-panes--open', shown !== 'full' && `conversation-panes--${shown === 'marks' ? 'marks' : 'folded'}`)}>
      <button type="button" class="conversation-panes-back" onClick=${onBack}>← ${backLabel}</button>
      ${strip}
      <div class="conversation-panes-side">${side}</div>
      ${children}
    </div>`;
}

/** The open pane's column. `empty`: nothing is open, the words say what to do. `page`: the pane as a
 *  page's column. */
export function Pane({ empty, page, children }) {
  if (empty) {
    return html`<div class="conversation-pane conversation-pane--empty"><div class="conversation-pane-empty"><div>${children}</div></div></div>`;
  }
  return html`<div class=${cx('conversation-pane', page && 'conversation-pane--page')}>${children}</div>`;
}

/** The pane's head: who (a picture, the name with its presence word; the address is its tooltip and
 *  a line kept for a screen reader), the subject, "sent by your agent", and the head's ways on. */
export function PaneHead({ picture, name, nameTitle, presence, subject, via, address, before, children }) {
  return html`
    <div class="conversation-head">
      ${before}
      ${picture ? html`<${Avatar} seed=${picture} />` : null}
      <div class="conversation-head-id">
        <div class="conversation-head-name" title=${nameTitle}>${name}${presence ? html` <${PresenceDot} ghii=${presence} label=${true} />` : null}</div>
        ${subject ? html`<div class="conversation-head-subject">${subject}</div>` : null}
        ${via ? html`<div class="conversation-head-via">${via}</div>` : null}
        ${address ? html`<div class="conversation-head-address">${address}</div>` : null}
      </div>
      ${children}
    </div>`;
}

/** A way on in the pane's head: the small action link of a row; its words go when the pane is narrow,
 *  its mark (🔊) stays. */
export function PaneDoor({ mark, label, title, pressed, onClick }) {
  return html`<span class="conversation-head-door"><${Action} small row pressed=${pressed} title=${title} ariaLabel=${title || label} onClick=${onClick}>
    ${mark ? html`<span class="conversation-head-mark" aria-hidden="true">${mark}</span>` : null}<span class="conversation-head-word">${label}</span>
  <//></span>`;
}

/** The fields over a composer (to whom, the subject; a broadcast's choices). */
export function PaneFields({ children }) {
  return html`<div class="conversation-fields">${children}</div>`;
}

/** "Replying to …" over the composer while a quoted reply is written: a press on it jumps to the
 *  quoted message, ✕ drops the quote. */
export function ReplyBar({ label, text, onJump, cancelLabel, onCancel }) {
  return html`
    <div class="conversation-replybar">
      <button type="button" class="conversation-replybar-main" onClick=${onJump}>
        <span class="conversation-replybar-label">${label}</span>
        <span class="conversation-replybar-text">${text}</span>
      </button>
      <${Icon} small label=${cancelLabel} onClick=${onCancel}><${Glyph} name="close" /><//>
    </div>`;
}

/** The line in the composer's place when a conversation is read only (an announcement, a
 *  conversation your agent had). */
export function PaneNote({ children }) {
  return html`<div class="conversation-pane-note">${children}</div>`;
}

/** A part of the pane that scrolls (tracked responses, a broadcast's results). */
export function PaneScroll({ children }) {
  return html`<div class="conversation-pane-scroll">${children}</div>`;
}

/** A strip across the pane under a hairline (an agent's commands); `grey` on the grey ground (a
 *  command to fill in, an agent's schedule). */
export function PaneStrip({ grey, children }) {
  return html`<div class=${cx('conversation-strip', grey && 'conversation-strip--grey')}>${children}</div>`;
}

export default Panes;
