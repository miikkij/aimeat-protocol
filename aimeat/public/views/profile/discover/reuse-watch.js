/**
 * @file public/views/profile/discover/reuse-watch.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person does when a search does not find what they need: save it, so that they are
 *   told when it is found (private), or ask for it in public. Below on the page: the saved searches.
 * @structure NotFound({ q, uses, free, watched, onWatched }) · SecWatches({ data, onChanged })
 * @usage html`<${NotFound} q=${query} uses=${uses} watched=${watched} onWatched=${load} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: saved searches; the public request moved here from reuse.js.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { date } from '/js/format.js';
import * as reuse from '/js/services/reuse.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { errWords } from './reuse-import.js';

const m = (key, vars) => t('discover.material.' + key, vars);
const same = (a, b) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');

export function NotFound({ q, uses, free, watches, onWatched }) {
  const [state, setState] = useState({ busy: false, asked: false, error: '' });
  const run = async (call, done) => {
    setState((s) => ({ ...s, busy: true, error: '' }));
    try { await call(); setState((s) => ({ ...s, busy: false, ...done })); }
    catch (err) { setState((s) => ({ ...s, busy: false, error: errWords(err) })); }
  };
  const watched = (watches || []).some((w) => same(w.q, q));
  return html`
    <${Hint}>${m('watchHint')}<//>
    ${watched ? html`<${Note} kind="message">${m('watchDone')}<//>` : null}
    ${state.asked ? html`<${Note} kind="message">${m('wantDone')}<//>` : null}
    <${Actions}>
      ${watched ? null : html`<${Loud} control disabled=${state.busy} onClick=${() => run(async () => { await reuse.addWatch({ q, uses, free }); await onWatched(); }, {})}>${m('watch')}<//>`}
      ${state.asked ? null : html`<${Action} small disabled=${state.busy} onClick=${() => run(() => reuse.wantMaterial({ q, uses }), { asked: true })}>${m('want')}<//>`}
    <//>
    ${state.asked ? null : html`<${Hint}>${m('wantHint')}<//>`}
    ${state.error ? html`<${Note} kind="message" error>${state.error}<//>` : null}`;
}

export function SecWatches({ data, onChanged }) {
  const [error, setError] = useState('');
  const list = data?.watches || [];
  const end = (w) => { setError(''); reuse.endWatch(w.id).then(onChanged).catch((err) => setError(errWords(err))); };
  return html`<${PageSection} id="dm-watches" num="05" title=${m('secWatches')} count=${data ? list.length : ''}>
    ${!data ? html`<${Note} kind="loading" />` : html`<${List} cols="name-desc-doors" empty=${m('noWatches')}>
      ${list.map((w) => html`
        <${Row} key=${w.id}>
          <${Name} href=${`/v1/profile?tab=discover&reuse=find&q=${encodeURIComponent(w.q)}`} meta=${w.elsewhere.length ? m('watchElsewhere', { list: w.elsewhere.join(', ') }) : ''}>${w.q}<//>
          <${Desc}>${w.told ? m('watchTold', { n: w.told }) : m('watchNotYet')} ${m('watchUntil', { date: date(w.until) })}<//>
          <${Doors}><${Action} small row tone="danger" onClick=${() => end(w)}>${m('unwatch')}<//><//>
        <//>`)}
    <//>`}
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
  <//>`;
}
