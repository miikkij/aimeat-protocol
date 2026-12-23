/**
 * @file public/views/profile/learned-rules/view.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The render of the Rules for your AI page (learned-rules-tab.js holds the state and the
 *   calls), in this order: what waits for the person's decision (a rule an AI proposed, a rule that may
 *   no longer hold), the rules in force, the person's own work that somebody returned and that no rule
 *   came from yet, and the rules they said no to.
 *
 *   A rule's words are drawn as written, never as Markdown. How a rule was tried is what each AI said
 *   of itself, and the page says so.
 * @structure renderLearnedRulesView · stripPart · decidePart · proposalBox · lookBox · inForcePart · ruleRow ·
 *   correctionsPart · declinedPart · RuleStory
 * @usage return renderLearnedRulesView(ctx);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { date, num } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { List, Row, Name, Doors, RowOpen } from '/components/List.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Box, BoxList, BoxLine } from '/components/Box.js';
import { Stack } from '/components/Layout.js';
import { x, api, said, nameOf, triedWords, allRules, tryPrompt, crumb } from './frame.js';
import { RuleForm, DeclineForm } from './forms.js';

const html = htm.bind(h);

export function renderLearnedRulesView(ctx) {
  let body;
  if (ctx.failed && !ctx.list) body = html`<${Note} kind="quiet">${x('loadFailed')} <${Action} small soft onClick=${() => ctx.reload()}>${x('retry')}<//><//>`;
  else if (!ctx.list) body = html`<${Note} kind="loading" />`;
  else body = html`${decidePart(ctx)}${inForcePart(ctx)}${correctionsPart(ctx)}${declinedPart(ctx)}`;
  return html`
    <${SettingsPage} name="lr" crumb=${crumb()} title=${t('profile.tabs.learnedRules')} help="concept.learned-rules"
      desc=${x('lede')} strip=${stripPart(ctx)} start=${html`<${PageStart} id="learned-rules" />`} after=${html`<${ctx.ConfirmUI} />`}>
      ${body}
    <//>`;
}

function stripPart(ctx) {
  if (ctx.failed && !ctx.list) return null;
  if (!ctx.list) return html`<${FigureStrip} loading=${2} />`;
  const waiting = ctx.proposed.length + ctx.look.length;
  return html`<${FigureStrip} wrap hideZeros items=${[
    { key: 'waiting', n: waiting, label: x('stripWaiting'), tone: waiting ? 'notice' : undefined },
    { key: 'force', n: ctx.inForce.length, label: x('stripInForce') },
  ]} />`;
}

/* ── What waits for the person ────────────────────────────────────────────────────────────────── */

function decidePart(ctx) {
  if (!ctx.proposed.length && !ctx.look.length) return null;
  return html`
    <${PageSection} id="lr-decide" title=${x('decideTitle')} first>
      <${Stack} gap="medium">
        ${ctx.proposed.map((r) => proposalBox(ctx, r))}
        ${ctx.look.map((r) => lookBox(ctx, r))}
      <//>
    <//>`;
}

/** What a rule applies to and where it came from, as facts. */
function factsOf(ctx, r) {
  const tried = triedWords(r);
  const old = r.replaces ? ctx.inForce.find((k) => k.id === r.replaces) : null;
  const uses = r.in_use.followed + r.in_use.missed + r.in_use.did_not_fit;
  return [
    r.why ? { key: 'why', k: x('factWhy'), v: r.why, pre: true } : null,
    old ? { key: 'old', k: x('factReplaces'), v: said(old) } : null,
    tried ? { key: 'tried', k: x('factTried'), v: tried, sub: x('triedNote') } : null,
    uses ? { key: 'use', k: x('factUse'), v: x('useWords', { followed: num(r.in_use.followed), missed: num(r.in_use.missed), misfit: num(r.in_use.did_not_fit) }) } : null,
  ].filter(Boolean);
}

function proposalBox(ctx, r) {
  const form = ctx.form?.id === r.id ? ctx.form.what : '';
  const doors = form ? null : html`
    <${Loud} control disabled=${ctx.busy} onClick=${() => ctx.act(r.id, 'approve', {}, x('approved'))}>${x('approve')}<//>
    <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm({ id: r.id, what: 'words' })}>${x('changeWords')}<//>
    <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm({ id: r.id, what: 'decline' })}>${x('decline')}<//>`;
  return html`
    <${Box} key=${r.id} id=${'lr-' + r.id} tone="decide" name=${said(r)} doors=${doors}>
      <${Stack} gap="medium">
        <${Note}>${x(r.proposed.ai ? 'proposedBy' : 'proposedYou', { name: nameOf(r.proposed), date: date(r.created_at) })}<//>
        <${Facts} wide rows=${factsOf(ctx, r)} />
        ${r.case_count ? html`<${RuleStory} rule=${r} copied=${ctx.copied} />` : null}
        ${form === 'words' ? html`<${RuleForm} from=${r} busy=${ctx.busy} send=${(body) => ctx.actAndClose(r.id, 'approve', body, x('approved'))} onCancel=${() => ctx.setForm(null)} />` : null}
        ${form === 'decline' ? html`<${DeclineForm} busy=${ctx.busy} send=${(body) => ctx.actAndClose(r.id, 'decline', body, x('declined'))} onCancel=${() => ctx.setForm(null)} />` : null}
      <//>
    <//>`;
}

/** A rule in force that is old, or that did not suit the work: does it still hold? */
function lookBox(ctx, r) {
  const form = ctx.form?.id === r.id && ctx.form.what === 'look';
  const doors = form ? null : html`
    <${Loud} control disabled=${ctx.busy} onClick=${() => ctx.act(r.id, 'confirm', {}, x('confirmed'))}>${x('confirm')}<//>
    <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm({ id: r.id, what: 'look' })}>${x('changeWords')}<//>
    <${Action} small control tone="danger" disabled=${ctx.busy} onClick=${() => ctx.remove(r)}>${x('remove')}<//>`;
  return html`
    <${Box} key=${'look' + r.id} id=${'lr-' + r.id} tone="decide" name=${said(r)} doors=${doors}>
      <${Stack} gap="medium">
        <${Note}>${x('lookTitle')} ${r.look_again === 'misfits' ? x('lookMisfits') : x('lookOld', { date: date(r.confirmed_at) })}<//>
        ${form ? html`<${RuleForm} from=${r} busy=${ctx.busy} send=${(body) => ctx.actAndClose(r.id, 'approve', body, x('saved'))} onCancel=${() => ctx.setForm(null)} />` : null}
      <//>
    <//>`;
}

/**
 * The cases a rule is tried on, read when the person asks for them: what was asked, what the AI did and
 * what the person wanted; and the sentence that has their own AI try the rule.
 */
function RuleStory({ rule, copied }) {
  const [open, setOpen] = useState(false);
  const [whole, setWhole] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    let gone = false;
    api.read(rule.id).then((r) => { if (!gone) { setWhole(r); setFailed(false); } })
      .catch((e) => { swallowed('learned-rules: read', e); if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [open, rule.id, rule.updated_at]);
  return html`
    <${Stack}>
      <${Actions}>
        <${Action} small soft control expanded=${open} onClick=${() => setOpen((o) => !o)}>${x(open ? 'casesHide' : 'casesShow')}<//>
        <${Action} small soft control copy=${tryPrompt(rule)} onCopied=${copied}>${x('try')}<//>
      <//>
      ${!open ? null : failed ? html`<${Note} kind="quiet">${x('loadFailed')}<//>` : !whole ? html`<${Note} kind="loading" />`
        : whole.cases.map((c) => html`<${Facts} key=${c.id} wide rows=${[
          { key: 'asked', k: x('caseAsked'), v: c.asked, pre: true },
          { key: 'wrong', k: x('caseWrong'), v: c.wrong, pre: true },
          { key: 'right', k: x('caseRight'), v: c.right, pre: true },
        ]} />`)}
    <//>`;
}

/* ── The rules in force ───────────────────────────────────────────────────────────────────────── */

function inForcePart(ctx) {
  const rules = ctx.inForce;
  const writing = ctx.form?.what === 'new';
  return html`
    <${PageSection} id="lr-in-force" title=${x('inForceTitle')} first=${!ctx.proposed.length && !ctx.look.length}>
      <${Stack} gap="medium">
        ${rules.length ? html`<${Note}>${x('inForceText')}<//>` : null}
        <${List} cols="name-doors" empty=${x('empty')}>${rules.map((r) => ruleRow(ctx, r))}<//>
        ${writing ? html`
          <${Box}>
            ${ctx.form.about ? html`<${Note}>${x('fromWork', { title: ctx.form.about })}<//>` : null}
            <${RuleForm} busy=${ctx.busy} send=${ctx.write} onCancel=${() => ctx.setForm(null)} />
          <//>` : html`
          <${Actions}>
            <${Action} small control onClick=${() => ctx.setForm({ what: 'new' })}>${x('write')}<//>
            ${rules.length ? html`<${Action} small control copy=${allRules(rules)} onCopied=${ctx.copied}>${x('copyAll')}<//>` : null}
          <//>`}
        ${rules.length ? html`<${Note} kind="hint">${x('copyHint')}<//>` : null}
      <//>
    <//>`;
}

function ruleRow(ctx, r) {
  const open = ctx.opened.has(r.id);
  const changing = ctx.form?.id === r.id && ctx.form.what === 'change';
  const by = x(r.approved?.ai ? 'approvedByAi' : 'approvedByYou', { name: nameOf(r.approved), date: date(r.approved?.at) });
  const panel = changing
    ? html`<${RuleForm} from=${r} busy=${ctx.busy} send=${(body) => ctx.actAndClose(r.id, 'approve', body, x('saved'))} onCancel=${() => ctx.setForm(null)} />`
    : html`<${Stack} gap="medium">
        <${Facts} wide rows=${[...factsOf(ctx, r), { key: 'by', k: x('factApproved'), v: html`<${FactLine}>${by}<//>`,
          sub: r.confirmed_at && r.confirmed_at !== r.approved?.at ? x('confirmedOn', { date: date(r.confirmed_at) }) : undefined }]} />
        ${r.case_count ? html`<${RuleStory} rule=${r} copied=${ctx.copied} />` : null}
      <//>`;
  return html`
    <${Row} key=${r.id} id=${r.look_again ? undefined : 'lr-' + r.id} open=${open} onToggle=${() => ctx.toggle(r.id)} panel=${open ? panel : null}
      panelDoors=${changing ? null : html`
        <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm({ id: r.id, what: 'change' })}>${x('changeWords')}<//>
        <${Action} small control tone="danger" disabled=${ctx.busy} onClick=${() => ctx.remove(r)}>${x('remove')}<//>`}>
      <${Name} meta=${r.when || x('always')} tag=${r.look_again ? html`<${Mark} kind="status" tone="attention">${x('lookMark')}<//>` : undefined}>${r.text}<//>
      <${Doors}><${RowOpen} open=${open} /><//>
    <//>`;
}

/* ── Returned work, and the rules the person said no to ───────────────────────────────────────── */

function correctionsPart(ctx) {
  const list = ctx.list.corrections;
  if (!list.length) return null;
  return html`
    <${PageSection} id="lr-returned" title=${x('returnedTitle')}>
      <${Note}>${x('returnedText')}<//>
      <${BoxList} apart>${list.map((c) => html`
        <${BoxLine} key=${c.matter} name=${c.title} meta=${[t('matters.why.' + c.why), date(c.at)]}
          doors=${html`<${Action} small control onClick=${() => ctx.setForm({ what: 'new', matter: c.matter, about: c.title })}>${x('makeRule')}<//>`} />`)}<//>
    <//>`;
}

function declinedPart(ctx) {
  const list = ctx.declined;
  if (!list.length) return null;
  return html`
    <${FoldSection} id="lr-declined" title=${x('declinedTitle')} sub=${num(list.length)} open=${ctx.declinedOpen} onToggle=${ctx.toggleDeclined}>
      <${Stack} gap="medium">
        <${Note}>${x('declinedText')}<//>
        <${BoxList}>${list.map((r) => html`
          <${BoxLine} key=${r.id} name=${said(r)} meta=${[date(r.declined?.at), r.declined?.reason]}
            doors=${html`
              <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.act(r.id, 'approve', {}, x('approved'))}>${x('approveAfterAll')}<//>
              <${Action} small control tone="danger" disabled=${ctx.busy} onClick=${() => ctx.remove(r)}>${x('remove')}<//>`} />`)}<//>
      <//>
    <//>`;
}
