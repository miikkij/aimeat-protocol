/**
 * @file public/views/profile/data-wallet/app-answers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's first part in the new view, "The data of your apps": one row per app the
 *   person has given a permission to, with where the data is stored and who sees it. A row opens on a
 *   press, several at a time, to the four answers (components/data-map/AppDataAnswer.js) and the button
 *   that ends the permission. An app that is gone or closed to the person keeps its row, says so, and can
 *   still be ended.
 *
 *   The rows come from GET /v1/datamap/connected in the page's language, and are read again when a map,
 *   an app or a permission changes. The current view does not draw this part.
 * @structure appAnswersSection() · rowWords() · AppAnswers({ session })
 * @usage const mine = appAnswersSection(ctx.session?.owner); … ${mine ? html`<${AppAnswers} session=${ctx.session} />` : null}
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { rememberedView } from '/js/home-view.js';
import { revokeAppGrant } from '/js/services/notifications.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { AppDataAnswer } from '/components/data-map/AppDataAnswer.js';
import { Action } from '/components/Action.js';
import { List, Row, Name, Desc, Doors, RowOpen } from '/components/List.js';
import { useConfirm } from '/components/Modal.js';
import { Note } from '/components/Note.js';
import { Section } from '/components/Section.js';

const html = htm.bind(h);
const w = (key, vars) => t(`dataAnswer.wallet.${key}`, vars);

/** The part's line in the page's contents, or null in the view that does not draw it. */
export function appAnswersSection(owner) {
  return rememberedView(owner) === 'focus' ? { id: 'dw-apps', label: w('title'), count: '' } : null;
}

/** The row's one line: the place and the readers, or what is missing. */
function rowWords(answer) {
  if (!answer) return w('gone');
  const { place, readers } = answer.flow;
  if (!place && !readers) return w('notTold');
  return w('line', { place: place || t('dataAnswer.flow.noPlace'), readers: readers || t('dataAnswer.flow.untold') });
}

export function AppAnswers({ session }) {
  const locale = getLocale();
  const { confirm, ConfirmUI } = useConfirm();
  const [apps, setApps] = useState(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState(null);
  const owner = session?.owner;

  // The latest read wins: a language change or an event may start one while another is on its way.
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const res = await apiGet(`/v1/datamap/connected?lang=${encodeURIComponent(locale)}`);
      if (mine !== turn.current) return;
      setApps(res?.data?.apps || []);
      setFailed(false);
    } catch (err) {
      swallowed('data-wallet: the data of the apps', err);
      if (mine === turn.current) setFailed(true);
    }
  }, [locale]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load, owner]);
  useEffect(() => onLiveUpdate(['memory', 'apps', 'consent'], () => load()), [load]);

  const toggle = (id) => setOpen((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const say = (text, bad) => setSaid({ text, bad });
  const stop = (a) => confirm(w('stopAsk', { app: a.app_name }), async () => {
    setBusy(a.grant_id);
    try {
      await revokeAppGrant(a.grant_id);
      say(w('stopped', { app: a.app_name }), false);
      await load();
    } catch (err) {
      swallowed('data-wallet: end the permission', err);
      say(w('stopFailed'), true);
    }
    setBusy('');
  }, { danger: true, title: w('stop'), confirmLabel: w('stop') });

  const row = (a) => html`
    <${Row} key=${a.grant_id} open=${open.has(a.grant_id)} onToggle=${() => toggle(a.grant_id)}
      panel=${a.answer ? html`<${AppDataAnswer} bare answer=${a.answer} />` : html`<${Note} kind="quiet">${w('gone')}<//>`}
      panelDoors=${html`<${Action} small tone="danger" disabled=${!!busy} onClick=${() => stop(a)}>${w('stop')}<//>`}>
      <${Name}>${a.app_name}<//>
      <${Desc}>${rowWords(a.answer)}<//>
      <${Doors}><${RowOpen} open=${open.has(a.grant_id)} /><//>
    <//>`;

  return html`
    <${Section} id="dw-apps" title=${w('title')} count=${apps ? String(apps.length) : ''} first=${true}>
      <${Note} kind="lead">${w('lead')}<//>
      ${said ? html`<${Note} kind="message" error=${said.bad}>${said.text}<//>` : null}
      ${apps ? html`
        <${List} cols="name-desc-doors" head=${[w('colApp'), w('colWhere'), '']} empty=${w('empty')}>
          ${apps.map(row)}
        <//>` : html`<${Note} kind=${failed ? 'quiet' : 'loading'}>${failed ? w('failed') : null}<//>`}
      <${ConfirmUI} />
    <//>`;
}
