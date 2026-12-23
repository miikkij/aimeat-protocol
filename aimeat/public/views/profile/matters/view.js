/**
 * @file public/views/profile/matters/view.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The render of the Shared matters page (matters-tab.js holds the state and the calls):
 *   the list of matters beside the chosen one. The chosen matter shows, in this order: what it is
 *   about, the decision that waits for the person with its buttons, the agreement and its tasks, the
 *   sentence that takes the matter to the person's own AI, what has been said with the forms to answer
 *   and write, the person's private note, and the way to end it.
 *
 *   Every word another person wrote is drawn as written (Message `plain`, a Box's text), never as
 *   Markdown: it comes from outside the account.
 *   Work one person hands to the other is drawn by matters/work.js in the place of a proposal.
 * @structure renderMattersView · stripPart · startPart · handPart · listPart · matterRow · detailPart · headPart ·
 *   invitationPart · proposalPart · agreementPart · termsPart · chatPart · talkPart · notePart · endPart
 * @usage return renderMattersView(ctx);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { ago, date, dateTime, num } from '/js/format.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { ConversationList, ConversationRows, ConversationSection, ConversationRow } from '/components/ConversationList.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Mark, Marks } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Box, BoxList, BoxLine } from '/components/Box.js';
import { Message, Thread, ThreadTop, flashMessage } from '/components/Message.js';
import { Beside, Stack } from '/components/Layout.js';
import { x, xn, nameOf, waitWords, chatSentence, crumb } from './frame.js';
import { StartForm, SayForm, AnswerForm, ReturnForm, ProposeForm, NoteForm } from './forms.js';
import { HandForm, WorkWords, workPart } from './work.js';

const html = htm.bind(h);

const STATE_TONE = { draft: 'attention', open: 'attention', agreed: 'fine', done: 'fine', ended: 'off' };
const live = (m) => m.state !== 'done' && m.state !== 'ended';
/** The other person of a matter; `you` is the reader's own account address. */
const otherOf = (m) => m.people.find((p) => p.account !== m.you) || null;
const waits = (m, what) => m.waits_for_you.some((w) => w.what === what);

export function renderMattersView(ctx) {
  const all = ctx.list?.matters || [];
  let body;
  if (ctx.failed && !ctx.list) body = html`<${Note} kind="quiet">${x('loadFailed')} <${Action} small soft onClick=${() => ctx.reload()}>${x('retry')}<//><//>`;
  else if (!ctx.list) body = html`<${Note} kind="loading" />`;
  else if (ctx.starting === 'hand') body = handPart(ctx);
  else if (ctx.starting) body = startPart(ctx);
  else if (!all.length) body = listPart(ctx);
  else body = html`<${Beside} start narrow side=${listPart(ctx)}>${detailPart(ctx)}<//>`;
  // The page's guidance is the standard parts (.claude/rules/page-guidance.md): the head's paragraph,
  // the question mark on the title, PageStart and the list's own empty line.
  return html`
    <${SettingsPage} name="mt" crumb=${crumb()} title=${t('profile.tabs.matters')} help="concept.shared-matter"
      desc=${x('lede')} strip=${stripPart(ctx)} start=${html`<${PageStart} id="matters" />`} after=${html`<${ctx.ConfirmUI} />`}>
      ${body}
    <//>`;
}

/** How many wait for the person, how many are open, how many are agreed with tasks left. */
function stripPart(ctx) {
  if (ctx.failed && !ctx.list) return null;
  if (!ctx.list) return html`<${FigureStrip} loading=${3} />`;
  const count = (test) => ctx.active.filter(test).length;
  // The same count as the menu's badge and the home (services/home/waiting.ts): a task waits from its due day on.
  const today = new Date().toISOString().slice(0, 10);
  const waiting = count((m) => m.waits_for_you.some((w) => w.what !== 'task' || (!!w.due && w.due <= today)));
  return html`<${FigureStrip} wrap hideZeros items=${[
    { key: 'waiting', n: waiting, label: x('stripWaiting'), tone: waiting ? 'notice' : undefined },
    { key: 'open', n: count((m) => m.state === 'open'), label: x('stripOpen') },
    { key: 'agreed', n: count((m) => m.state === 'agreed'), label: x('stripAgreed') },
  ]} />`;
}

function startPart(ctx) {
  return html`
    <${PageSection} id="mt-start" title=${x('startTitle')} first>
      <${StartForm} named=${ctx.startNamed} busy=${ctx.busy} send=${ctx.start} onCancel=${() => ctx.setStarting(false)} />
    <//>`;
}

function handPart(ctx) {
  return html`
    <${PageSection} id="mt-hand" title=${x('handTitle')} first>
      <${HandForm} busy=${ctx.busy} send=${ctx.start} onCancel=${() => ctx.setStarting(false)} />
    <//>`;
}

/* ── The list ─────────────────────────────────────────────────────────────────────────────────── */

function listPart(ctx) {
  const none = !ctx.active.length;
  return html`
    <${Stack} gap="medium">
      <${Actions}>
        <${Action} small control onClick=${() => ctx.setStarting(true)}>${x('start')}<//>
        <${Action} small control onClick=${() => ctx.setStarting('hand')}>${x('hand')}<//>
      <//>
      <${ConversationList} empty=${none ? x(ctx.closed.length ? 'noOpen' : 'empty') : undefined}>
        <${ConversationRows}>${ctx.active.map((m) => matterRow(ctx, m))}<//>
      <//>
      ${ctx.closed.length ? html`
        <${ConversationSection} kind="archive" label=${x('closedGroup')} count=${num(ctx.closed.length)}
          open=${ctx.closedOpen} onToggle=${() => ctx.toggleClosed()}>
          ${ctx.closed.map((m) => matterRow(ctx, m))}
        <//>` : null}
    <//>`;
}

/** What a row says last: what waits for the person, else whom it waits for, else that it is quiet. */
function rowWhy(m) {
  if (!live(m)) return x('state.' + m.state);
  return waitWords(m) || (m.quiet ? x('quiet') : '')
    || (m.waits_for_them ? x('waitsThem', { name: nameOf(m.with) }) : '');
}

function matterRow(ctx, m) {
  return html`<${ConversationRow} key=${m.id} title=${m.title} date=${ago(m.updated_at)} dateTitle=${dateTime(m.updated_at)}
    preview=${x('with', { name: nameOf(m.with) })} why=${rowWhy(m) || undefined} unread=${m.waiting_count}
    active=${ctx.currentId === m.id} onOpen=${() => ctx.select(m.id)} />`;
}

/* ── The chosen matter ────────────────────────────────────────────────────────────────────────── */

function detailPart(ctx) {
  const m = ctx.matter;
  if (!m) return ctx.currentId ? html`<${Note} kind="loading" />` : null;
  const other = otherOf(m);
  const who = { m, other, name: nameOf(other) };
  // An invited person first says yes or no: until then the matter has nothing they can write to.
  const invited = waits(m, 'join');
  // Work that was not sent has no other side yet: nothing to say to them and nothing to end.
  const draft = m.state === 'draft';
  return html`
    <div id="mt-detail" key=${m.id}>
      ${headPart(ctx, who)}
      ${invited ? invitationPart(ctx, who) : proposalPart(ctx, who)}
      ${agreementPart(ctx, who)}
      ${chatPart(ctx, who)}
      ${draft && !m.points.length ? null : talkPart(ctx, who, invited || draft)}
      ${invited ? null : notePart(ctx, who)}
      ${invited || draft || !live(m) ? null : endPart(ctx)}
    </div>`;
}

/** Why a matter ended, in words. */
function endedWords(m) {
  const { by, reason } = m.ended;
  if (reason === 'account-removed') return x('endedGone');
  const when = date(by.at);
  if (by.person === m.you) return x('endedYou', { date: when });
  return `${x('endedBy', { name: nameOf(m.people.find((p) => p.account === by.person)), date: when })}${reason ? ` ${reason}` : ''}`;
}

function headPart(ctx, { m, other, name }) {
  return html`
    <${PageSection} id="mt-head" title=${m.title} first>
      <${Note} kind="lead">${m.goal}<//>
      ${m.ended ? html`<${Note} kind="quiet">${endedWords(m)}<//>` : null}
      <${Facts} wide rows=${[
        { key: 'with', k: x('factWith'), v: name, sub: other?.state === 'invited' && m.state !== 'draft' ? x('notJoined') : undefined },
        { key: 'state', k: x('factState'),
          v: html`<${Marks}><${Mark} kind="status" tone=${STATE_TONE[m.state]}>${x('state.' + m.state)}<//><//>`,
          sub: live(m) && m.waits_for_them.length && !m.waits_for_you.length ? x('waitsThem', { name }) : undefined },
        { key: 'changed', k: x('factChanged'), v: ago(m.updated_at) },
      ]} />
    <//>`;
}

/** The sentence that takes the matter to the person's own AI. After the decision, which comes first. */
function chatPart(ctx, { m }) {
  if (!live(m)) return null;
  const sentence = chatSentence(m);
  return html`
    <${PageSection} id="mt-chat" title=${x('chatTitle')}>
      <${Actions}>
        <${Action} small control copy=${sentence} copiedLabel=${x('copied')} onCopied=${() => ctx.copied()}>${t('common.copyForAi')}<//>
      <//>
      <${Note} kind="hint">${x('chatHint', { sentence })}<//>
    <//>`;
}

function invitationPart(ctx, { name }) {
  return html`
    <${Box} tone="decide" name=${x('joinTitle', { name })} doors=${html`
      <${Loud} control disabled=${ctx.busy} onClick=${() => ctx.act('join', {}, x('joined'))}>${x('join')}<//>
      <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.leave('invited')}>${x('decline')}<//>`}>
      <${Note}>${x('joinText')}<//>
    <//>`;
}

/**
 * The words of a proposal or an agreement: the summary, the decisions, and who does what. `act` puts
 * the person's own way to mark a task on their tasks (the agreement in force only).
 */
function termsPart(ctx, { m }, terms, act) {
  const whoOf = (account) => (account === m.you ? x('you') : nameOf(m.people.find((p) => p.account === account)));
  // With work, the summary says what the receiver is to do with it: the goal over the box, unless it changed.
  const rows = [
    terms.work ? null : { key: 'summary', k: x('proposeSummary'), v: terms.summary, pre: true },
    terms.decisions?.length ? { key: 'decisions', k: x('decisions'),
      v: terms.decisions.map((d, i) => html`<${FactLine} key=${i}>${d}<//>`) } : null,
  ].filter(Boolean);
  return html`
    <${Stack} gap="medium">
      ${terms.work && terms.summary !== m.goal ? html`<${Note} kind="lead">${terms.summary}<//>` : null}
      ${terms.work ? html`<${WorkWords} work=${terms.work} />` : null}
      ${rows.length ? html`<${Facts} wide rows=${rows} />` : null}
      ${terms.tasks?.length ? html`
        <${Note} kind="caption">${x('tasks')}<//>
        <${BoxList}>${terms.tasks.map((k) => html`
          <${BoxLine} key=${k.id} name=${k.what}
            meta=${[whoOf(k.who), k.done_at ? x('doneOn', { date: date(k.done_at) }) : k.due ? x('due', { date: date(k.due) }) : null]}
            end=${act && k.who === m.you ? html`<${Action} small control disabled=${ctx.busy}
              onClick=${() => ctx.act('task_done', { task_id: k.id, done: !k.done_at }, x(k.done_at ? 'taskUndone' : 'taskDone'))}>${x(k.done_at ? 'markUndone' : 'markDone')}<//>` : undefined} />`)}<//>` : null}
    <//>`;
}

/** The proposal on the table, with the person's decision; or the way to make one. */
function proposalPart(ctx, who) {
  const { m, other, name } = who;
  // A done matter still takes a proposal: a change to the agreement opens it again.
  if (m.state === 'ended') return null;
  if (m.proposal?.work) return workPart(ctx, who, (terms) => termsPart(ctx, who, terms));
  // Work that was taken forward is with its receiver: there is no agreement to change.
  if (m.agreement?.work && !m.proposal && ctx.form !== 'propose') return null;
  if (ctx.form === 'propose') {
    return html`
      <${PageSection} id="mt-propose" title=${x(m.agreement ? 'proposeNew' : 'propose')}>
        <${ProposeForm} key=${'p' + (m.proposal?.rev || 0)} you=${m.you} other=${other.account} name=${name} from=${m.proposal || m.agreement}
          busy=${ctx.busy} send=${(body) => ctx.actAndClose('propose', body, x('proposed'))} onCancel=${() => ctx.setForm('')} />
      <//>`;
  }
  const p = m.proposal;
  if (!p) {
    return html`<${Actions} under><${Action} small control onClick=${() => ctx.setForm('propose')}>${x(m.agreement ? 'proposeNew' : 'propose')}<//><//>`;
  }
  const mine = p.by.person === m.you;
  const youSaid = !!p.agreed?.[m.you];
  const theySaid = !!(other && p.agreed?.[other.account]);
  const decide = waits(m, 'agree');
  const again = html`<${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm('propose')}>${x('proposeAgain')}<//>`;
  const title = mine ? x('proposalYours') : x('proposalTitle', { name });
  if (ctx.form === 'return' && decide) {
    return html`
      <${Box} tone="decide" name=${title}>
        ${termsPart(ctx, who, p)}
        <${ReturnForm} busy=${ctx.busy} send=${(reason) => ctx.actAndClose('return', { rev: p.rev, reason }, x('returned'))}
          onCancel=${() => ctx.setForm('')} />
      <//>`;
  }
  const said = p.returned ? null
    : youSaid ? `${x('proposalYouApproved')} ${x('proposalWaits', { name })}`
      : theySaid ? x('proposalTheyApproved', { name }) : x('proposalNone');
  return html`
    <${Box} tone=${decide || waits(m, 'propose_again') ? 'decide' : undefined} name=${title} doors=${decide ? html`
      <${Loud} control disabled=${ctx.busy} onClick=${() => ctx.act('agree', { rev: p.rev }, x('agreedToast'))}>${x('agree')}<//>
      <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm('return')}>${x('return')}<//>` : again}>
      <${Stack} gap="medium">
        ${p.returned ? html`<${Note} kind="aside">${p.returned.by.person === m.you ? x('returnedYou') : x('returnedBy', { name })} ${p.returned.reason}<//>` : null}
        ${termsPart(ctx, who, p)}
        ${said ? html`<${Note} kind="meta">${said}<//>` : null}
      <//>
    <//>`;
}

function agreementPart(ctx, who) {
  const a = who.m.agreement;
  if (!a) return null;
  const on = { name: who.name, date: date(a.at) };
  const said = !a.work ? x('agreementOn', on) : x(a.by.person === who.m.you ? 'workTakenBy' : 'workTakenYou', on);
  return html`
    <${PageSection} id="mt-agreement" title=${x(a.work ? 'workTakenTitle' : 'agreementTitle')}>
      <${Stack} gap="medium">
        ${termsPart(ctx, who, a, who.m.state !== 'ended')}
        <${Note} kind="meta">${said}<//>
        ${who.m.proposal ? html`<${Note} kind="hint">${x('agreementHolds')}<//>` : null}
      <//>
    <//>`;
}

/* ── What has been said ───────────────────────────────────────────────────────────────────────── */

/** The menu of the person's own words: their entry, or their answer to the other person's question. */
const takeBack = (ctx, p) => [{ label: x('withdraw'), run: () => ctx.act('withdraw', { point_id: p.id }, x('withdrawn')) }];

/** One entry, and its answer as a message of its own that quotes the question. */
function pointMessages(ctx, { m }, p) {
  const nameBy = (account) => (account === m.you ? x('you') : nameOf(m.people.find((q) => q.account === account)));
  const domId = 'mt-point-' + p.id;
  const mine = p.by.person === m.you;
  const canAnswer = waits(m, 'answer') && m.waits_for_you.some((w) => w.what === 'answer' && w.point_id === p.id);
  const marks = (by, question) => [question ? { text: x('question') } : null, by.ai ? { text: x('byAi'), tone: 'ai', title: by.via || undefined } : null];
  const out = [html`
    <${Message} key=${p.id} id=${domId} plain mine=${mine} who=${nameBy(p.by.person)}
      body=${p.withdrawn ? x('withdrawnText') : p.text} time=${ago(p.by.at)} timeTitle=${dateTime(p.by.at)}
      marks=${p.withdrawn ? [] : marks(p.by, p.kind === 'question')}
      menuLabel=${x('talkTitle')}
      menu=${mine && !p.withdrawn && live(m) ? takeBack(ctx, p) : undefined}>
      ${p.basis && !p.withdrawn ? html`<${Note} kind="meta">${x('basis', { basis: p.basis })}<//>` : null}
      ${canAnswer ? html`<${AnswerForm} busy=${ctx.busy} send=${(text) => ctx.act('answer', { point_id: p.id, text }, x('answered'))} />` : null}
    <//>`];
  if (p.answer && !p.withdrawn) {
    const by = p.answer.by;
    out.push(html`
      <${Message} key=${p.id + ':a'} plain mine=${by.person === m.you} who=${nameBy(by.person)} body=${p.answer.text}
        quote=${{ name: nameBy(p.by.person), text: p.text, onJump: () => flashMessage(domId) }}
        time=${ago(by.at)} timeTitle=${dateTime(by.at)} marks=${marks(by, false)} menuLabel=${x('talkTitle')}
        menu=${by.person === m.you && live(m) ? takeBack(ctx, p) : undefined} />`);
  }
  return out;
}

function talkPart(ctx, who, invited) {
  const { m, name } = who;
  const points = [...ctx.earlier.flatMap((e) => e.points), ...m.points];
  const left = ctx.earlier.length ? ctx.earlier[0].before : (m.earlier_points || 0);
  return html`
    <${PageSection} id="mt-talk" title=${x('talkTitle')}>
      ${points.length ? html`
        <${Thread}>
          ${left ? html`<${ThreadTop}><${Action} small soft control onClick=${() => ctx.showEarlier()}>${xn('earlier', left)}<//><//>` : null}
          ${points.flatMap((p) => pointMessages(ctx, who, p))}
        <//>` : html`<${Note} kind="quiet">${x('talkEmpty')}<//>`}
      ${invited || !live(m) ? null : html`<${SayForm} name=${name} busy=${ctx.busy}
        send=${(kind, text) => ctx.act('add', { kind, text }, x('sent'))} />`}
    <//>`;
}

/* ── The private note, and the end ────────────────────────────────────────────────────────────── */

function notePart(ctx, { m }) {
  return html`
    <${FoldSection} id="mt-note" title=${x('noteTitle')} sub=${x(m.my_note ? 'noteSome' : 'noteNone')} open=${ctx.noteOpen} onToggle=${() => ctx.toggleNote()}>
      <${NoteForm} key=${m.my_note || ''} note=${m.my_note || ''} busy=${ctx.busy} send=${(text) => ctx.act('note', { note: text }, x('noteSaved'))} />
    <//>`;
}

function endPart(ctx) {
  return html`<${Actions} under><${Action} small control tone="danger" disabled=${ctx.busy} onClick=${() => ctx.leave('both')}>${x('leave')}<//><//>`;
}
