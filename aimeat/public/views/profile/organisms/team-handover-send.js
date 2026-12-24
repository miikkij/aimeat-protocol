/**
 * @file public/views/profile/organisms/team-handover-send.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form that sends work from a team to another one: which team, what the work is, and an
 *   answer to each thing the receiving team needs first. The same form corrects a returned work, with what
 *   was sent before in it. An AI with no connection to this node helps through a prompt that is copied from
 *   here, and its answer fills the form (team-handover-paste.js); the person reads it before it goes.
 * @structure SendForm({ orgId, targets, matters, again, busy, act, onClose })
 * @usage html`<${SendForm} orgId=${orgId} targets=${view.targets} matters=${view.sendable} act=${act} onClose=${close} />`
 * @version-history
 *   v1.1.0 — 2026-12-24 — The prompt says which AI programs may have the team's material, and is not offered when none may (`rule`).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { PasteBox } from '/components/PasteBox.js';
import { Stack } from '/components/Layout.js';
import { Select } from '/components/Select.js';
import { TextArea, TextField } from '/components/TextField.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { parseWorkAnswer } from '/views/profile/organisms/team-handover-paste.js';

const html = htm.bind(h);
const w = (key, vars) => t(`organisms.team.handovers.${key}`, vars);
const STATES = ['met', 'missing', 'not_needed'];

/** What was answered before, by the words of each term, so that a corrected work starts from it. */
const earlier = (again) => Object.fromEntries((again?.terms ?? []).flatMap((term) => {
  const c = again.checks.find((x) => x.term === term.text);
  return c ? [[term.id, { state: c.state, basis: c.basis }]] : [];
}));

/**
 * @param {{ orgId: string, targets?: { organism_id: string, name: string }[], matters?: { id: string, title: string, text: string }[],
 *   again?: any, rule?: { refused: string | null, limit: string | null }, busy: boolean, act: (path: string, body: any) => Promise<boolean>, onClose: () => void }} props
 */
export function SendForm({ orgId, targets = [], matters = [], again, rule, busy, act, onClose }) {
  const [to, setTo] = useState('');
  const [target, setTarget] = useState(again ? { name: again.team, terms: again.terms } : null);
  const [item, setItem] = useState('');
  const [title, setTitle] = useState(again?.title ?? '');
  const [text, setText] = useState(again?.text ?? '');
  const [refs, setRefs] = useState((again?.refs ?? []).join('\n'));
  const [checks, setChecks] = useState(earlier(again));
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [problem, setProblem] = useState('');

  const find = async (address) => {
    setProblem('');
    if (!address.trim()) return;
    try {
      const r = await apiGet(`/v1/teams/${encodeURIComponent(orgId)}/handovers?to=${encodeURIComponent(address.trim())}`);
      setTarget({ id: r.data.organism_id, name: r.data.team, takes: r.data.takes, terms: r.data.terms });
    } catch (err) {
      swallowed('team-handover-send: terms', err);
      setTarget(null); setProblem(w('noSuchTeam'));
    }
  };
  if (!target) {
    return html`
      <${Stack} gap="medium">
        <${Note}>${w('sendLede')}<//>
        ${targets.length ? html`<${Select} label=${w('toTeam')} value="" placeholder=${w('choose')} onChange=${find} options=${targets.map((x) => [x.organism_id, x.name])} />` : null}
        <${TextField} label=${targets.length ? w('otherAddress') : w('address')} hint=${w('addressHint')} value=${to} maxLength=${2000} onInput=${setTo} onEnter=${() => find(to)} />
        ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
        <${Actions}>
          <${Loud} control disabled=${busy || !to.trim()} onClick=${() => find(to)}>${w('next')}<//>
          <${Action} small control onClick=${onClose}>${w('cancel')}<//>
        <//>
      <//>`;
  }

  const set = (id, part) => setChecks((c) => ({ ...c, [id]: { state: '', basis: '', ...c[id], ...part } }));
  const answered = target.terms.every((x) => checks[x.id]?.state && checks[x.id]?.basis.trim());
  const ready = !!title.trim() && !!text.trim() && answered;
  const pick = (id) => {
    setItem(id);
    const m = matters.find((x) => x.id === id);
    if (m) { setTitle(m.title); setText(m.text); }
  };
  const fill = () => {
    const got = parseWorkAnswer(pasted, target.terms);
    if (!got.title && !got.text && !Object.keys(got.checks).length) { setProblem(w('pasteEmpty')); return; }
    if (got.title) setTitle(got.title);
    if (got.text) setText(got.text);
    if (got.refs.length) setRefs(got.refs.join('\n'));
    setChecks((c) => ({ ...c, ...got.checks }));
    setProblem(''); setPasting(false); setPasted('');
  };
  const send = async () => {
    const ok = await act('', {
      ...(again ? { id: again.id } : { to: target.id, ...(item ? { item } : {}) }), title: title.trim(), text: text.trim(),
      refs: refs.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 10),
      checks: target.terms.map((x) => ({ term: x.id, state: checks[x.id].state, basis: checks[x.id].basis.trim() })),
    });
    if (ok) onClose();
  };
  const prompt = (rule?.limit ? `${rule.limit}\n\n` : '') + w('promptForm', {
    team: target.name, title: title || '-', text: text || '-', terms: target.terms.map((x, i) => `${i + 1}. ${x.text}`).join('\n'),
    back: again?.reason ? w('promptBack', { reason: again.reason }) : '',
  });
  return html`
    <${Stack} gap="medium">
      ${again ? null : html`<${Note}>${w('goesTo', { team: target.name })} ${target.takes ? w('theyTake', { takes: target.takes }) : ''}<//>`}
      ${rule?.refused ? html`<${Note} kind="quiet">${rule.refused}<//>` : html`
        <${Actions}>
          <${Action} small copy=${prompt} copiedLabel=${t('organisms.team.copied')}>${w('copyPrompt')}<//>
          <${Action} small onClick=${() => setPasting((p) => !p)}>${w('pasteAnswer')}<//>
        <//>`}
      ${pasting ? html`
        <${PasteBox} id=${`handover-paste-${again?.id ?? 'new'}`} label=${w('pasteLabel')} rows="6" value=${pasted} onInput=${(e) => setPasted(e.currentTarget.value)} />
        <${Actions}><${Loud} control disabled=${!pasted.trim()} onClick=${fill}>${w('fill')}<//><//>` : null}
      ${problem ? html`<${Note} kind="message" error>${problem}<//>` : null}
      ${!again && matters.length ? html`<${Select} label=${w('fromMatter')} hint=${w('fromMatterHint')} value=${item} placeholder=${w('newWork')} onChange=${pick} options=${matters.map((m) => [m.id, m.title])} />` : null}
      <${TextField} label=${w('workTitle')} value=${title} maxLength=${200} onInput=${setTitle} />
      <${TextArea} label=${w('workText')} hint=${w('workTextHint')} rows=${5} grow value=${text} maxLength=${8000} onInput=${setText} />
      <${TextArea} label=${w('refs')} hint=${w('refsHint')} rows=${2} grow value=${refs} maxLength=${5000} onInput=${setRefs} />
      <${Note}>${w('answerEach', { team: target.name })}<//>
      ${target.terms.map((term) => html`
        <${Box} key=${term.id} tone="row" name=${term.text}>
          <${Stack} gap="medium">
            <${Select} ariaLabel=${w('answerTo', { term: term.text })} value=${checks[term.id]?.state ?? ''} placeholder=${w('choose')} onChange=${(state) => set(term.id, { state })} options=${STATES.map((s) => [s, w(`state.${s}`)])} />
            <${TextField} label=${checks[term.id]?.state === 'missing' ? w('basisMissing') : w('basis')} hint=${checks[term.id]?.state === 'missing' ? undefined : w('basisHint')} value=${checks[term.id]?.basis ?? ''} maxLength=${500} onInput=${(basis) => set(term.id, { basis })} />
          <//>
        <//>`)}
      <${Actions}>
        <${Loud} control disabled=${busy || !ready} onClick=${send}>${again ? w('sendAgain') : w('send')}<//>
        <${Action} small control onClick=${onClose}>${w('cancel')}<//>
      <//>
      ${ready ? null : html`<${Note} kind="quiet">${w('answerAll')}<//>`}
    <//>`;
}
