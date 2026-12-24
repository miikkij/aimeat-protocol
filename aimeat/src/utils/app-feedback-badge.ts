/**
 * @file src/utils/app-feedback-badge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The feedback mark on a served app: a round 34px button on the node's row of marks,
 *   after the app-info mark, that opens a panel above itself with one link to the app's feedback page,
 *   in a new tab. Shown only when the app's owner set the feedback channel to `on`
 *   (services/app/feedback.ts); `hidden` takes feedback without this mark (Jouni, 2026-12-12).
 *
 *   Drawn like the "Use with your AI" mark (utils/app-ai-use-badge.ts): static markup and a scoped
 *   `<style>`, every declaration `!important` so app CSS cannot restyle it, a hidden checkbox so a
 *   tap opens the panel on a touch screen, and an opaque surface so its contrast is the same on every
 *   app. Its script closes the other marks' panels when this one opens and adds the page the person
 *   is on to the link, so the feedback says where they were. The mark works without the script.
 *
 *   ITS PLACE ON THE ROW. Fifth, after the AI label, the bolt, the plug and the app-info mark; it
 *   declares its own room as --aimeat-mark-feedback-w, which the cookie mark and the install button
 *   add to their own positions.
 *
 *   The words come in translated (services/app/serve-marks.ts asks the locale), and every non-ASCII
 *   character is written as an entity, because a served app often declares no charset.
 * @structure FEEDBACK_MARK; FEEDBACK_WIDTH_VAR; FeedbackBadgeSpec; feedbackBadgeSnippet(spec)
 * @usage parts.push(feedbackBadgeSnippet({ url, title, text, link, open }));  // via applyServeMarks
 * @version-history
 *   v1.0.2 — 2026-12-24 — The panel's link shows the keyboard's focus also in an app that resets
 *     outlines (WCAG 2.4.7).
 *   v1.0.1 — 2026-12-20 — The <label> carries no aria-label (a label may not, aria-prohibited-attr);
 *     the toggle it points at keeps the name.
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { escapeHtml } from './html-escape.js';

/** The idempotency marker, and the opening the publish strip recognises (app-serve-marks-strip.ts). */
export const FEEDBACK_MARK = 'id="aimeat-feedback"';

/** The room this mark takes on the row, for the marks after it. */
export const FEEDBACK_WIDTH_VAR = '--aimeat-mark-feedback-w';

/** 34px button plus the 8px gap to the next mark. */
const ROW_PX = 42;

export interface FeedbackBadgeSpec {
  /** The app's feedback page (services/app/feedback-notice.ts feedbackPageUrl). */
  url: string;
  /** The panel's first line: "Give feedback on this app". */
  title: string;
  /** The line under it: where the words go and where the answer comes. */
  text: string;
  /** The link's words: "Give feedback". */
  link: string;
  /** The button's accessible name: "Feedback on this app: show". */
  open: string;
}

/** Every character outside printable ASCII as a numeric entity, after HTML escaping. */
function entities(s: string): string {
  return escapeHtml(s).replace(/[^ -~]/g, (c) => `&#${c.codePointAt(0)};`);
}

/**
 * A speech bubble with a line of text, drawn. Sized in ems so the button's font-size sets it. The
 * house rule is no emoji in the interface, and an inline SVG is a graphic, which owes 3:1.
 */
const BUBBLE = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" '
  + 'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 10h8"/></svg>';

export function feedbackBadgeSnippet(spec: FeedbackBadgeSpec): string {
  const id = 'aimeat-feedback';
  const left = 'calc(12px + var(--aimeat-mark-ai-w,0px) + var(--aimeat-mark-badge-w,0px) '
    + '+ var(--aimeat-mark-aiuse-w,0px) + var(--aimeat-mark-info-w,0px))';
  const surface = 'background:#14141c!important;box-shadow:0 4px 16px rgba(0,0,0,.28)!important;'
    + 'border:1px solid rgba(255,255,255,.14)!important;';
  const font = 'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif!important;';
  const css =
    `:root{${FEEDBACK_WIDTH_VAR}:${ROW_PX}px}`
    + `#${id}{display:contents!important}`
    // The toggle: visually hidden, never display:none, so the keyboard reaches it.
    + `#${id} input{position:fixed!important;left:${left}!important;right:auto!important;bottom:20px!important;`
    + 'width:1px!important;height:1px!important;margin:0!important;opacity:0!important;'
    + 'pointer-events:none!important;z-index:2147483647!important}'
    + `#${id} svg{width:1em!important;height:1em!important;display:block!important;flex:none!important}`
    // The round button.
    + `#${id} label{display:flex!important;position:fixed!important;left:${left}!important;right:auto!important;`
    + 'bottom:12px!important;top:auto!important;z-index:2147483647!important;width:34px!important;height:34px!important;'
    + 'box-sizing:border-box!important;margin:0!important;padding:0!important;align-items:center!important;'
    + 'justify-content:center!important;border-radius:50%!important;color:#7FD4A8!important;'
    + `font:600 17px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif!important;cursor:pointer!important;`
    + `user-select:none!important;-webkit-user-select:none!important;${surface}}`
    // The panel opens above the button, left edges in line; the button never moves.
    + `#${id}>span{display:none!important;position:fixed!important;left:${left}!important;right:auto!important;`
    + 'bottom:52px!important;top:auto!important;z-index:2147483647!important;flex-direction:column!important;'
    + 'gap:4px!important;box-sizing:border-box!important;margin:0!important;padding:10px 14px!important;'
    + `max-width:min(320px,calc(100vw - 12px - ${left}))!important;border-radius:14px!important;color:#fff!important;${surface}`
    + `font-size:13px!important;line-height:1.35!important;${font}text-align:left!important}`
    // The 8px between panel and button, made hoverable, so the pointer reaches the link.
    + `#${id}>span::after{content:""!important;position:absolute!important;left:0!important;right:0!important;`
    + 'top:100%!important;height:10px!important}'
    + `#${id}:hover>span,#${id}:focus-within>span,#${id} input:checked~span{display:flex!important}`
    + `#${id} b{font-weight:600!important;color:#fff!important}`
    + `#${id} small{font-size:12px!important;opacity:.75!important;font-weight:500!important}`
    + `#${id} a{color:#7FD4A8!important;text-decoration:underline!important;font-weight:600!important;font-size:13px!important}`
    // The toggle's outline is on its label; the panel's own controls carry it themselves, because an
    // app's `*{outline:none}` reset takes the browser's away.
    + `#${id} input:focus-visible~label,#${id} a:focus-visible{outline:2px solid #7FD4A8!important;outline-offset:2px!important}`;

  // Opening this panel closes the other marks' panels, opening one of theirs closes this one, a tap
  // outside closes this one, and the link carries the page the person is on. Only checkboxes and
  // the link's address change, so nothing re-renders.
  const script = '(function(){var M="aimeat-feedback-open",O=["aimeat-ai-label-open","aimeat-app-badge-open","aimeat-ai-use-open","aimeat-app-info-open"];'
    + 'function g(i){return document.getElementById(i);}'
    + 'document.addEventListener("change",function(v){var t=v.target;if(!t||!t.checked)return;'
    + 'if(t.id===M){O.forEach(function(i){var x=g(i);if(x)x.checked=false;});}'
    + 'else if(O.indexOf(t.id)>=0){var m=g(M);if(m)m.checked=false;}},true);'
    + 'document.addEventListener("pointerdown",function(v){var m=g(M),w=g("aimeat-feedback");'
    + 'if(m&&m.checked&&w&&!w.contains(v.target))m.checked=false;},true);'
    + 'var a=document.querySelector("#aimeat-feedback a");'
    + 'if(a)a.addEventListener("click",function(){try{var u=new URL(a.href);'
    + 'u.searchParams.set("from",(location.pathname+location.search+location.hash).slice(0,300));'
    + 'a.href=u.toString();}catch(e){}});})();';

  // A span, never a div, inside the block: the publish strip ends this block at its first `</div>`.
  return `<div ${FEEDBACK_MARK}>`
    + `<style>${css}</style>`
    + `<input type="checkbox" id="${id}-open" aria-label="${entities(spec.open)}">`
    + `<label for="${id}-open" title="${entities(spec.title)}">${BUBBLE}</label>`
    + `<span role="group"><b>${entities(spec.title)}</b><small>${entities(spec.text)}</small>`
    + `<a href="${escapeHtml(spec.url)}" target="_blank" rel="noopener">${entities(spec.link)}</a></span>`
    + `<script>${script}</script>`
    + '</div>';
}
