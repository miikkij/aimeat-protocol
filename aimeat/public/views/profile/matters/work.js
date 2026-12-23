/**
 * @file public/views/profile/matters/work.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work handed over on the Shared matters page (services/matters/work.ts): the form that
 *   hands a work over by hand, the check a sender makes before it goes, what the receiver reads and
 *   decides on, and the correction of work that came back.
 *
 *   The order on the screen is the order of what matters to the reader: the claims that have no source
 *   first, then what the work rests on, then the work itself. A form keeps what is typed in its own
 *   state, so a live update of the matter never empties a field.
 * @structure WorkWords · HandForm · WorkForm · WorkReturnForm · workPart(ctx, who, terms)
 * @usage ${m.proposal?.work ? workPart(ctx, who, termsPart) : …}
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { Fields, Field, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { ContactPicker } from '/components/ContactPicker.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Box } from '/components/Box.js';
import { Stack } from '/components/Layout.js';
import { x, xn, linesOf } from './frame.js';

const html = htm.bind(h);

/** The limits of services/matters/work.ts, so a field stops where the node would refuse. */
const MAX_TEXT = 40_000;
const MAX_SOURCE = 500;
const MAX_RESTS_ON = 800;
/** A work longer than this shows its beginning, with the way to open the rest. */
const LONG_TEXT = 1200;
const WHYS = ['no_source', 'wrong', 'unclear', 'not_asked', 'unfinished', 'other'];

/** Only an https or http address becomes a link: the other person wrote it. */
const isAddress = (ref) => /^https?:\/\/[^\s"<>]+$/.test(ref);

function WorkText({ text }) {
  const [open, setOpen] = useState(text.length <= LONG_TEXT);
  return html`
    <${Box} folded=${!open} unfoldLabel=${x('workShowAll')} onUnfold=${() => setOpen(true)}>
      <${Facts} wide flush rows=${[{ key: 'text', k: x('workText'), v: text, pre: true }]} />
    <//>`;
}

/** The work as either person reads it: the claims without a source, what it rests on, the rest. */
export function WorkWords({ work }) {
  const own = work.claims.filter((c) => !c.source);
  const sourced = work.claims.filter((c) => c.source);
  return html`
    <${Stack} gap="medium">
      <${Facts} wide rows=${[
        own.length ? { key: 'own', k: xn('claimsOwn', own.length), v: own.map((c, i) => html`<${FactLine} key=${i}>${c.text}<//>`) } : null,
        work.rests_on ? { key: 'rests', k: x('workRestsOn'), v: work.rests_on, pre: true } : null,
        sourced.length ? { key: 'sourced', k: xn('claimsSourced', sourced.length),
          v: sourced.map((c, i) => html`<${FactLine} key=${i} sub=${c.source}>${c.text}<//>`) } : null,
        work.refs.length ? { key: 'refs', k: x('workRefs'), v: work.refs.map((r, i) => html`
          <${FactLine} key=${i}>${isAddress(r) ? html`<${Action} tone="link" href=${r} target="_blank" rel="noopener noreferrer">${r}<//>` : r}<//>`) } : null,
      ]} />
      ${work.claims.length ? (own.length ? null : html`<${Note} kind="meta">${x('claimsAllSourced')}<//>`)
        : html`<${Note} kind="aside">${x('claimsNone')}<//>`}
      ${work.text ? html`<${WorkText} text=${work.text} />` : null}
    <//>`;
}

/** Hand a work over by hand: what it is, to whom, and what the sender says it rests on. */
export function HandForm({ busy, send, onCancel }) {
  const [who, setWho] = useState('');
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [text, setText] = useState('');
  const [refs, setRefs] = useState('');
  const [own, setOwn] = useState('');
  const [rests, setRests] = useState('');
  const ready = who.trim() && title.trim() && goal.trim() && rests.trim() && (text.trim() || refs.trim());
  const body = () => ({
    with: who.trim(), title, goal, agree: true,
    work: { ...(text.trim() ? { text } : {}), refs: linesOf(refs), claims: linesOf(own).map((c) => ({ text: c })), rests_on: rests },
  });
  return html`
    <${Fields}>
      <${Note}>${x('handLede')}<//>
      <${Field} label=${x('handTo')} hint=${x('startWithHint')} group>
        <${ContactPicker} value=${who} onChange=${setWho} disabled=${busy} kinds=${['ghii']} label=${x('handTo')} />
      <//>
      <${TextField} label=${x('handName')} hint=${x('handNameHint')} value=${title} maxLength=${200} onInput=${setTitle} />
      <${TextArea} label=${x('handWant')} hint=${x('handWantHint')} rows=${2} grow value=${goal} maxLength=${2000} onInput=${setGoal} />
      <${TextArea} label=${x('handText')} hint=${x('handTextHint')} rows=${6} value=${text} maxLength=${MAX_TEXT} onInput=${setText} />
      <${TextArea} label=${x('handRefs')} hint=${x('handRefsHint')} rows=${2} grow value=${refs} onInput=${setRefs} />
      <${TextArea} label=${x('handOwn')} hint=${x('handOwnHint')} rows=${3} grow value=${own} onInput=${setOwn} />
      <${TextArea} label=${x('restsOn')} hint=${x('restsOnHint')} rows=${3} grow value=${rests} maxLength=${MAX_RESTS_ON} onInput=${setRests} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !ready} onClick=${() => send(body())}>${x('handSend')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}

/**
 * The check before the work goes, or its correction after it came back. Each claim without a source
 * has a field for one, and can be taken off the list when it is no longer in the work.
 * `save` keeps a draft; without it the form has only the way to send.
 */
export function WorkForm({ work, name, busy, send, save, children }) {
  const [claims, setClaims] = useState(() => work.claims.map((c) => ({ text: c.text, given: c.source || '', source: '' })));
  const [text, setText] = useState(work.text || '');
  const [refs, setRefs] = useState(work.refs.join('\n'));
  const [rests, setRests] = useState(work.rests_on || '');
  const own = claims.filter((c) => !c.given);
  const sourced = claims.filter((c) => c.given);
  const change = (claim, source) => setClaims((all) => all.map((c) => (c === claim ? { ...c, source } : c)));
  const drop = (claim) => setClaims((all) => all.filter((c) => c !== claim));
  const body = () => ({
    ...(text.trim() ? { text } : {}), refs: linesOf(refs), rests_on: rests,
    claims: claims.map((c) => ({ text: c.text, ...(c.given || c.source.trim() ? { source: c.given || c.source.trim() } : {}) })),
  });
  const filled = text.trim() || refs.trim();
  return html`
    <${Fields}>
      ${work.claims.length ? html`<${Note} kind="caption" size="body">${own.length ? xn('claimsOwn', own.length) : x('claimsAllSourced')}<//>`
        : html`<${Note} kind="aside">${x('claimsNone')}<//>`}
      ${own.map((c, i) => html`
        <${TextField} key=${'c' + i} label=${x('claimSource', { claim: c.text })} hint=${i ? undefined : x('claimSourceHint', { name })}
          value=${c.source} maxLength=${MAX_SOURCE} onInput=${(v) => change(c, v)}
          actions=${html`<${Action} small control onClick=${() => drop(c)}>${x('claimDrop')}<//>`} />`)}
      ${sourced.length ? html`<${Facts} wide rows=${[{ key: 'sourced', k: xn('claimsSourced', sourced.length),
        v: sourced.map((c, i) => html`<${FactLine} key=${i} sub=${c.given}>${c.text}<//>`) }]} />` : null}
      <${TextArea} label=${x('restsOn')} hint=${x('restsOnHint')} rows=${3} grow value=${rests} maxLength=${MAX_RESTS_ON} onInput=${setRests} />
      <${TextArea} label=${x('workText')} rows=${8} value=${text} maxLength=${MAX_TEXT} onInput=${setText} />
      <${TextArea} label=${x('handRefs')} hint=${x('handRefsHint')} rows=${2} grow value=${refs} onInput=${setRefs} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !filled || !rests.trim()} onClick=${() => send(body())}>${x('handSend')}<//>
        ${save ? html`<${Action} small control disabled=${busy || !filled} onClick=${() => save(body())}>${x('draftSave')}<//>` : null}
        ${children}
      <//>
    <//>`;
}

/** Return the work: the kind of reason, and what is wrong or missing in the receiver's own words. */
export function WorkReturnForm({ busy, send, onCancel }) {
  const [why, setWhy] = useState('');
  const [reason, setReason] = useState('');
  return html`
    <${Fields}>
      <${Choice} label=${x('returnWhy')} value=${why} onChange=${setWhy} options=${WHYS.map((w) => [w, x('why.' + w)])} />
      <${TextArea} label=${x('returnReason')} rows=${2} grow value=${reason} maxLength=${4000} onInput=${setReason} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !why || !reason.trim()} onClick=${() => send({ why, reason })}>${x('returnWork')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}

/** The sender's own check of work nobody else sees yet. */
function draftBox(ctx, { m, name }) {
  const p = m.proposal;
  return html`
    <${Box} tone="decide" name=${x('draftTitle', { name })}>
      <${Stack} gap="medium">
        <${Note}>${x('draftText')}<//>
        <${WorkForm} key=${'d' + p.rev} work=${p.work} name=${name} busy=${ctx.busy}
          send=${(work) => ctx.act('send', { work }, x('handSent'))}
          save=${(work) => ctx.act('propose', { work }, x('draftSaved'))}>
          <${Action} small control tone="danger" disabled=${ctx.busy} onClick=${() => ctx.leave('draft')}>${x('draftDelete')}<//>
        <//>
      <//>
    <//>`;
}

/**
 * The work on the table, for whichever of the two reads it. `terms(terms)` draws the decisions and the
 * tasks when the work came with some (view.js termsPart).
 */
export function workPart(ctx, who, terms) {
  const { m, other, name } = who;
  if (m.state === 'draft') return draftBox(ctx, who);
  const p = m.proposal;
  const mine = p.by.person === m.you;
  const back = p.returned;
  const why = back ? x('why.' + (back.why || 'other')) : '';
  const returned = back ? html`<${Note} kind="aside">${x(back.by.person === m.you ? 'workReturnedYou' : 'workReturnedBy', { name, why })} ${back.reason}<//>` : null;
  if (mine && ctx.form === 'propose') {
    return html`
      <${Box} tone="decide" name=${x('workYours')}>
        <${Stack} gap="medium">
          ${returned}
          <${WorkForm} key=${'w' + p.rev} work=${p.work} name=${name} busy=${ctx.busy}
            send=${(work) => ctx.actAndClose('propose', { work, agree: true }, x('handSent'))}>
            <${Action} small control onClick=${() => ctx.setForm('')}>${x('cancel')}<//>
          <//>
        <//>
      <//>`;
  }
  const take = m.waits_for_you.some((w) => w.what === 'take');
  const returning = take && ctx.form === 'return';
  const doors = mine
    ? html`<${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm('propose')}>${x('workFix')}<//>`
    : take && !returning ? html`
      <${Loud} control disabled=${ctx.busy} onClick=${() => ctx.act('agree', { rev: p.rev }, x('taken'))}>${x('take')}<//>
      <${Action} small control disabled=${ctx.busy} onClick=${() => ctx.setForm('return')}>${x('returnWork')}<//>` : undefined;
  const signed = p.agreed?.[other?.account];
  return html`
    <${Box} tone=${take || (mine && back) ? 'decide' : undefined} name=${x(mine ? 'workYours' : 'workTitle', { name })} doors=${doors}>
      <${Stack} gap="medium">
        ${returned}
        ${terms(p)}
        ${!mine && signed?.ai ? html`<${Note} kind="meta">${x('workSentByAi', { name })}<//>` : null}
        ${take && !returning ? html`<${Note}>${x('takeText')}<//>` : null}
        ${mine && !back ? html`<${Note} kind="meta">${x('workWaits', { name })}<//>` : null}
        ${returning ? html`<${WorkReturnForm} busy=${ctx.busy} onCancel=${() => ctx.setForm('')}
          send=${(said) => ctx.actAndClose('return', { rev: p.rev, ...said }, x('returnWorkSent'))} />` : null}
      <//>
    <//>`;
}
