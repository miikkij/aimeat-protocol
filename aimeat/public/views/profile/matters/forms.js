/**
 * @file public/views/profile/matters/forms.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The forms of the Shared matters page: starting a matter, writing to the other person,
 *   answering a question, making a proposal, asking for a change to one, and the private note. Each
 *   keeps what is typed in its own state, so a live update of the matter never empties a field, and
 *   empties itself only when the node took the words (`send` resolves true).
 * @structure StartForm · SayForm · AnswerForm · ReturnForm · ProposeForm · NoteForm
 * @usage html`<${SayForm} name=${other} busy=${busy} send=${(kind, text) => …} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { Fields, Field, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { ContactPicker } from '/components/ContactPicker.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { x, linesOf, taskLines } from './frame.js';

const html = htm.bind(h);

/** Who, what about, and what to settle: the invitation. `named`: the name another page gave it. */
export function StartForm({ named = '', busy, send, onCancel }) {
  const [who, setWho] = useState('');
  const [title, setTitle] = useState(named);
  const [goal, setGoal] = useState('');
  const ready = who.trim() && title.trim() && goal.trim();
  return html`
    <${Fields}>
      <${Field} label=${x('startWith')} hint=${x('startWithHint')} group>
        <${ContactPicker} value=${who} onChange=${setWho} disabled=${busy} kinds=${['ghii']} label=${x('startWith')} />
      <//>
      <${TextField} label=${x('startName')} hint=${x('startNameHint')} value=${title} maxLength=${200} onInput=${setTitle} />
      <${TextArea} label=${x('startGoal')} hint=${x('startGoalHint')} rows=${3} value=${goal} maxLength=${2000} onInput=${setGoal} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !ready} onClick=${() => send({ with: who.trim(), title, goal })}>${x('startSend')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}

/** Tell the other person something, or ask them. */
export function SayForm({ name, busy, send }) {
  const [text, setText] = useState('');
  const go = async (kind) => { if (text.trim() && await send(kind, text)) setText(''); };
  return html`
    <${Fields}>
      <${TextArea} label=${x('say', { name })} hint=${x('sayHint')} rows=${3} grow value=${text} maxLength=${4000} onInput=${setText} />
      <${FormActions}>
        <${Action} small control disabled=${busy || !text.trim()} onClick=${() => go('info')}>${x('tell')}<//>
        <${Action} small control disabled=${busy || !text.trim()} onClick=${() => go('question')}>${x('ask')}<//>
      <//>
    <//>`;
}

/** Answer one question of the other person. */
export function AnswerForm({ busy, send }) {
  const [text, setText] = useState('');
  return html`
    <${Fields}>
      <${TextArea} label=${x('answerLabel')} rows=${2} grow value=${text} maxLength=${4000} onInput=${setText} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !text.trim()} onClick=${() => send(text)}>${x('answerSend')}<//>
      <//>
    <//>`;
}

/** Send a proposal back with what has to change. */
export function ReturnForm({ busy, send, onCancel }) {
  const [reason, setReason] = useState('');
  return html`
    <${Fields}>
      <${TextArea} label=${x('returnReason')} rows=${2} grow autoFocus value=${reason} maxLength=${4000} onInput=${setReason} />
      <${FormActions}>
        <${Loud} control disabled=${busy || !reason.trim()} onClick=${() => send(reason)}>${x('returnSend')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}

/** The lines of one person's tasks, as the form writes them. */
const asLines = (tasks, who) => (tasks || []).filter((k) => k.who === who).map((k) => (k.due ? `${k.what} ${k.due}` : k.what)).join('\n');

/**
 * What is agreed and who does what. It opens on the words that are there now (the open proposal, or
 * the agreement a change is proposed to), so a person changes one line and not the whole text.
 */
export function ProposeForm({ you, other, name, from, busy, send, onCancel }) {
  const [summary, setSummary] = useState(from?.summary || '');
  const [decisions, setDecisions] = useState((from?.decisions || []).join('\n'));
  const [mine, setMine] = useState(asLines(from?.tasks, you));
  const [theirs, setTheirs] = useState(asLines(from?.tasks, other));
  const body = () => ({ summary, decisions: linesOf(decisions), tasks: [...taskLines(mine, you), ...taskLines(theirs, other)], agree: true });
  return html`
    <${Fields}>
      <${TextArea} label=${x('proposeSummary')} hint=${x('proposeSummaryHint')} rows=${3} grow autoFocus value=${summary} maxLength=${4000} onInput=${setSummary} />
      <${TextArea} label=${x('proposeDecisions')} hint=${x('proposeDecisionsHint')} rows=${3} grow value=${decisions} onInput=${setDecisions} />
      <${TextArea} label=${x('proposeYours')} rows=${2} grow value=${mine} onInput=${setMine} />
      <${TextArea} label=${x('proposeTheirs', { name })} hint=${x('proposeTasksHint')} rows=${2} grow value=${theirs} onInput=${setTheirs} />
      <${Note} kind="hint">${x('proposeNote')}<//>
      <${FormActions}>
        <${Loud} control disabled=${busy || !summary.trim()} onClick=${() => send(body())}>${x('proposeSend')}<//>
        <${Action} small control onClick=${onCancel}>${x('cancel')}<//>
      <//>
    <//>`;
}

/** The person's private note. */
export function NoteForm({ note, busy, send }) {
  const [text, setText] = useState(note);
  return html`
    <${Fields}>
      <${TextArea} label=${x('noteTitle')} hint=${x('noteHint')} rows=${3} grow value=${text} maxLength=${8000} onInput=${setText} />
      <${FormActions}>
        <${Action} small control disabled=${busy || text === note} onClick=${() => send(text)}>${x('noteSave')}<//>
      <//>
    <//>`;
}
