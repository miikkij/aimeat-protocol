/**
 * @file public/components/data-map/AppDataAnswer.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Your data in this app": where one app stores a person's data, who sees it, what goes
 *   elsewhere and what happens when the person ends the permission. A picture of the way the data goes
 *   (you, the app, the place, the readers, and in a dashed box who gets something elsewhere), the four
 *   answers as named rows, and whose statement it is with the way to the full data map.
 *
 *   EVERY SENTENCE COMES FROM THE SERVER (`person_answer`, src/services/data-map/person-answer.ts), so
 *   the consent question, the app's page, the Data wallet and the person's own AI say the same words.
 *   This file adds the picture's two labels, the date line and the link. The maker's text inside the
 *   sentences is drawn as text.
 *
 *   AppDataAnswer({ owner, app, answer, bare, newTab }): `owner` and `app` name the app (`app` is the
 *   filename, or "owner/filename"). Without `answer` it reads the answer itself, again when the map
 *   changes, and draws nothing until it has one or when the node gives none. `answer={null}` draws
 *   nothing. `bare` leaves the heading out (the place around it has one); `newTab` opens the full map in
 *   a tab of its own (a consent window must stay open).
 * @structure useAnswer() · Flow · answerRows() · AppDataAnswer
 * @usage html`<${AppDataAnswer} owner="alice" app="notes.html" />`
 *        html`<${AppDataAnswer} bare newTab app=${answer.app} answer=${answer} />`
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t, getLocale } from '/js/i18n.js';
import { api } from '/js/api.js';
import { date } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Action } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';

const html = htm.bind(h);

const refOf = (owner, app) => (app && String(app).includes('/') ? String(app) : owner && app ? `${owner}/${app}` : '');

/** The answer the caller gave, or the one this component reads when it was given none. */
function useAnswer(ref, given) {
  const own = given === undefined;
  const locale = getLocale();
  const [read, setRead] = useState({ key: '', answer: null });
  const [round, setRound] = useState(0);
  const key = `${ref} ${locale}`;
  useEffect(() => {
    if (!own || !ref) return undefined;
    let live = true;
    const [who, ...file] = ref.split('/');
    api(`/v1/datamap/apps/${encodeURIComponent(who)}/${encodeURIComponent(file.join('/'))}?lang=${encodeURIComponent(locale)}`)
      .then((res) => { if (live) setRead({ key, answer: res.data?.person_answer || null }); })
      .catch((err) => { swallowed('app data answer: read', err); if (live) setRead({ key, answer: null }); });
    return () => { live = false; };
  }, [own, ref, locale, key, round]);
  useEffect(() => (own ? onLiveUpdate(['memory'], () => setRound((n) => n + 1)) : undefined), [own]);
  if (!own) return given;
  return read.key === key ? read.answer : null;
}

/** The way the data goes. One picture for a screen reader, with the server's sentence as its text. */
function Flow({ flow }) {
  const arrow = html`<span class="data-flow-arrow"></span>`;
  return html`
    <div class="data-flow" role="img" aria-label=${flow.text}>
      <span class="data-flow-node">${flow.you}</span>${arrow}
      <span class="data-flow-node data-flow-node--app">${flow.app}</span>${arrow}
      <span class=${flow.place ? 'data-flow-node data-flow-node--place' : 'data-flow-node data-flow-node--untold'}>${flow.place || t('dataAnswer.flow.noPlace')}</span>${arrow}
      <span class=${flow.readers ? 'data-flow-node' : 'data-flow-node data-flow-node--untold'}>${flow.readers || t('dataAnswer.flow.noReaders')}</span>
      ${flow.outside.length ? html`
        <span class="data-flow-arrow data-flow-arrow--out"></span>
        <span class="data-flow-node data-flow-node--out">
          <span class="data-flow-label">${t('dataAnswer.flow.outsideLabel')}</span>${flow.outside.join(', ')}
        </span>` : null}
    </div>`;
}

/** The four rows: the maker's statement first, then what the server knows from the permissions. */
function answerRows(answer) {
  return [answer.stored, answer.seen_by, answer.leaves, answer.when_you_stop].map((row) => ({
    k: row.title,
    missing: !row.stated && !row.facts.length,
    v: [...row.lines, ...row.facts].map((line, i) => html`<${FactLine} key=${i}>${line}<//>`),
  }));
}

export function AppDataAnswer({ owner, app, answer: given, bare, newTab }) {
  const answer = useAnswer(refOf(owner, app), given);
  if (!answer) return null;
  const map = `/v1/appcat?app=${encodeURIComponent(answer.app)}&section=datamap`;
  return html`
    <div class="app-data-answer">
      ${bare ? null : html`<${SubHeading} level=${2} part>${t('dataAnswer.title')}<//>`}
      <${Flow} flow=${answer.flow} />
      <${Box}><${Facts} flush rows=${answerRows(answer)} /><//>
      <${Note} kind="quiet">${answer.stated
        ? html`${answer.updated_at ? t('dataAnswer.statedBy', { date: date(answer.updated_at) }) : t('dataAnswer.statedByNoDate')} <${Action} tone="link" href=${map} newTab=${newTab}>${t('dataAnswer.fullMap')}<//>`
        : t('dataAnswer.noMap')}<//>
    </div>`;
}

export default AppDataAnswer;
