/**
 * @file public/views/profile/past-chats/view.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The render of the Past conversations page (past-chats-tab.js holds the state and the
 *   calls), in this order: what was found and is still open, the three ways to look through past
 *   conversations with the parts of the chosen one, what is kept for the person's AI, and what has
 *   been finished. Before anything has been found, the ways stand first.
 *
 *   A title or a line out of a conversation is drawn as text, never as Markdown.
 * @structure renderPastChatsView · foundPart · foundBox · bringPart · searchWay · fileWay · pasteWay ·
 *   keptPart · finishedPart
 * @usage return renderPastChatsView(ctx);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { date, num } from '/js/format.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { FileDrop } from '/components/FileDrop.js';
import { PasteBox } from '/components/PasteBox.js';
import { PromptCard } from '/components/PromptCard.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Box, BoxList, BoxLine } from '/components/Box.js';
import { Stack } from '/components/Layout.js';
import { x, xn, crumb, chatSentence, matterHref } from './frame.js';
import { MATERIAL_DAYS } from './material.js';
import { buildPastPrompt, buildPastPastePrompt } from './prompts.js';

const html = htm.bind(h);

const WAYS = ['search', 'file', 'paste'];
const RANGES = [30, 90, 365, 0];
/** At most this many conversations have a tick of their own on the page; the period chooses the rest. */
const LISTED_MAX = 300;

export function renderPastChatsView(ctx) {
  let body;
  if (ctx.failed && !ctx.found) body = html`<${Note} kind="quiet">${x('loadFailed')} <${Action} small soft onClick=${() => ctx.reload()}>${x('retry')}<//><//>`;
  else if (!ctx.found) body = html`<${Note} kind="loading" />`;
  else {
    body = html`
      ${ctx.found.length ? foundPart(ctx) : null}
      ${bringPart(ctx, !ctx.found.length)}
      ${ctx.material ? keptPart(ctx) : null}
      ${ctx.finished.length ? finishedPart(ctx) : null}`;
  }
  return html`
    <${SettingsPage} name="pc" crumb=${crumb()} title=${t('profile.tabs.pastChats')} help="concept.past-chats"
      desc=${x('lede')} start=${html`<${PageStart} id="pastChats" />`} after=${html`<${ctx.ConfirmUI} />`}>
      ${body}
    <//>`;
}

/* ── What was found ───────────────────────────────────────────────────────────────────────────── */

function foundPart(ctx) {
  return html`
    <${PageSection} id="pc-found" title=${x('foundTitle')} count=${ctx.found.length} first>
      <${Note}>${x('foundHint')}<//>
      <${Stack} gap="medium">${ctx.found.map((i) => foundBox(ctx, i))}<//>
    <//>`;
}

function foundBox(ctx, item) {
  const repeats = item.kind === 'workflow';
  return html`
    <${Box} key=${item.id} name=${item.title}
      marks=${repeats ? html`<${Mark}>${x('repeats')}<//>` : undefined}
      doors=${html`
        <${Action} small control copy=${chatSentence(item)} copiedLabel=${x('copied')} onCopied=${() => ctx.copied()}>${t('common.copyForAi')}<//>
        ${repeats ? null : html`<${Action} small control href=${matterHref(item)}>${x('withSomeone')}<//>`}
        <${Action} small soft control disabled=${ctx.busy} onClick=${() => ctx.off(item)}>${x('off')}<//>`}>
      ${item.detail ? html`<${Note}>${item.detail}<//>` : null}
    <//>`;
}

/* ── The three ways ───────────────────────────────────────────────────────────────────────────── */

function bringPart(ctx, first) {
  const parts = { search: searchWay, file: fileWay, paste: pasteWay };
  return html`
    <${PageSection} id="pc-bring" title=${x('bringTitle')} first=${first}>
      <${Stack} gap="medium">
        <div role="radiogroup" aria-label=${x('bringTitle')}>
          ${WAYS.map((w) => html`<${Check} key=${w} radio name="pc-way" checked=${ctx.way === w} hint=${x(`way.${w}Hint`)}
            onChange=${() => ctx.setWay(w)}>${x(`way.${w}`)}<//>`)}
        </div>
        ${parts[ctx.way](ctx)}
      <//>
    <//>`;
}

function connectedPrompt(ctx, material) {
  return html`<${PromptCard} loud showPrompt=${false} label=${x('promptLabel')} copiedLabel=${t('common.copied')}
    prompt=${buildPastPrompt(window.location.origin, ctx.session?.owner || '', { material })} />`;
}

function searchWay(ctx) {
  return html`
    <${Note}>${x('searchText')}<//>
    ${connectedPrompt(ctx, false)}`;
}

function fileWay(ctx) {
  const { file } = ctx;
  if (file.state !== 'read') {
    return html`
      <${Note}>${x('fileText')}<//>
      <${FileDrop} ink accept=".zip,.json,.csv" disabled=${file.state === 'reading'} mark="↑" chosen=""
        dropLabel=${x(file.state === 'reading' ? 'fileReading' : 'fileDrop')} orLabel=${null} ariaLabel=${x('fileDrop')}
        browseLabel=${x('fileBrowse')} onFiles=${ctx.readFile} />
      ${file.state === 'failed' ? html`<${Note} error role="alert">${x(`fileError.${file.error}`)}<//>` : null}
      ${ctx.material ? connectedPrompt(ctx, true) : null}`;
  }
  const { chosen, inRange, plan } = ctx;
  return html`
    <${Note}>${xn('fileFound', file.conversations.length, { app: file.app })}<//>
    <${Select} label=${x('range')} value=${ctx.days} fit onChange=${(v) => ctx.setDays(Number(v))}
      options=${RANGES.map((d) => [d, x(`rangeOf.${d}`)])} />
    ${inRange.length ? html`
      <${FoldSection} id="pc-choose" inner title=${xn('chosen', chosen.length)} open=${ctx.open.choose} onToggle=${() => ctx.toggleOpen('choose')}>
        <${Note}>${x('chooseHint')}<//>
        <${Box} scroll>
          ${inRange.slice(0, LISTED_MAX).map((c, i) => html`<${Check} key=${i} checked=${!ctx.skipped.has(c)} hint=${date(c.last)}
            onChange=${() => ctx.toggleSkipped(c)}>${c.title}<//>`)}
        <//>
        ${inRange.length > LISTED_MAX ? html`<${Note}>${x('chooseMore', { n: num(LISTED_MAX) })}<//>` : null}
      <//>` : html`<${Note} kind="quiet">${x('rangeEmpty')}<//>`}
    <${Note}>${x('keepText', { days: MATERIAL_DAYS })}${plan.leftOut ? ` ${xn('leftOut', plan.leftOut)}` : ''}<//>
    <${Actions}>
      <${Loud} control disabled=${ctx.busy || !chosen.length} onClick=${() => ctx.keep()}>${x('keep')}<//>
    <//>`;
}

function pasteWay(ctx) {
  const { listed, unticked } = ctx;
  return html`
    <${Note}>${x('pasteText')}<//>
    <${PromptCard} loud=${!ctx.answer} quiet=${!!ctx.answer} showPrompt=${false} label=${x('promptLabel')} copiedLabel=${t('common.copied')} prompt=${buildPastPastePrompt()} />
    <${PasteBox} id="pc-answer" label=${x('pasteLabel')} rows="6" value=${ctx.answer} onInput=${(e) => ctx.setAnswer(e.currentTarget.value)} />
    ${listed === null ? html`
      <${Actions}><${Loud} control quiet=${!ctx.answer.trim()} disabled=${!ctx.answer.trim()} onClick=${() => ctx.readAnswer()}>${x('pasteRead')}<//><//>` : null}
    ${listed && !listed.length ? html`<${Note} error role="alert">${x('pasteNothing')}<//>` : null}
    ${listed?.length ? html`
      <${Note}>${x('pasteFound')}<//>
      <div>${listed.map((i, n) => html`<${Check} key=${n} checked=${!unticked.has(i)} hint=${i.detail || undefined}
        onChange=${() => ctx.toggleListed(i)}>${i.title}<//>`)}</div>
      <${Actions}><${Loud} control disabled=${ctx.busy || unticked.size === listed.length} onClick=${() => ctx.addListed()}>${x('add')}<//><//>` : null}`;
}

/* ── What is kept, and what is done ───────────────────────────────────────────────────────────── */

function keptPart(ctx) {
  const m = ctx.material;
  const until = new Date(Date.parse(m.at) + MATERIAL_DAYS * 86_400_000);
  return html`
    <${PageSection} id="pc-kept" title=${x('keptTitle')}>
      <${Facts} wide rows=${[
        { key: 'what', k: x('keptWhat'), v: xn('keptCount', m.total, { app: m.app }), sub: m.oldest ? x('keptSpan', { from: date(m.oldest), to: date(m.newest) }) : undefined },
        { key: 'who', k: x('keptWho'), v: x('keptWhoText') },
        { key: 'until', k: x('keptUntil'), v: date(until.toISOString()) },
      ]} />
      <${Actions}><${Action} small control disabled=${ctx.busy} onClick=${() => ctx.forget()}>${x('forget')}<//><//>
    <//>`;
}

function finishedPart(ctx) {
  return html`
    <${FoldSection} id="pc-finished" title=${xn('finishedTitle', ctx.finished.length)} open=${ctx.open.finished} onToggle=${() => ctx.toggleOpen('finished')}>
      <${BoxList}>${ctx.finished.slice(0, 50).map((i) => html`<${BoxLine} key=${i.id} name=${i.title} meta=${date(i.closedAt)} />`)}<//>
    <//>`;
}
