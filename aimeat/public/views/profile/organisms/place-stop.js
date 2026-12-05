/**
 * @file place-stop.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Stop the agents' work in this place" of a shared place's page. A lead
 *   of the place (its creator or an admin) stops the agents' work there: no agent writes in the
 *   place or is woken by it, the workflows its rows start do not start, and the agents go on
 *   everywhere else. The members' own agents are not switched off.
 *
 *   WHO SEES IT. A lead always: the buttons, the drill and the newest report. A member only while a
 *   stop is in force, as one line that says so and who starts it again, because their agents' writes
 *   here are refused and the page is where they find out why.
 *
 *   THE BUTTONS call POST /v1/agent-stop { reach: place, organism_id } (with dry_run for the drill)
 *   and POST /v1/agent-stop/start. The server decides who may: this file only hides what it would
 *   refuse. usePlaceStop is the read, shared with the page so its contents rail lists the section.
 * @structure usePlaceStop(organismId) · PlaceStopSection({ org, stop, id, num, showToast })
 * @usage const placeStop = usePlaceStop(org.id);
 *        html`<${PlaceStopSection} org=${org} stop=${placeStop} id="og-agent-stop" num="03" showToast=${showToast} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { time } from '/js/format.js';
import { useConfirm } from '/components/Modal.js';
import { Section } from '/components/Section.js';
import { Note } from '/components/Note.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { stopApi, StopReportView, OlderReports, whoWord, when } from '../agent-stop-parts.js';

const html = htm.bind(h);
const X = (key, vars) => t('agentStop.place.' + key, vars);

/**
 * This place's stop as the caller may read it, kept current over the live-update stream.
 * @param {string} organismId
 * @returns {{ shown: boolean, lead: boolean, stopped: boolean, at: string | null, by: string | null, drill: boolean,
 *   until: string | null, reports: any[], reload: () => Promise<void> }}
 */
export function usePlaceStop(organismId) {
  const [place, setPlace] = useState(/** @type {any} */ (null));
  const reload = useCallback(() => stopApi.picture()
    .then((pic) => setPlace((pic?.places || []).find((p) => p.organism_id === organismId) || null))
    .catch((err) => swallowed('place-stop: load', err)), [organismId]);
  useEffect(() => { reload(); return onLiveUpdate(['agent-stop', 'organisms'], reload); }, [reload]);
  return {
    shown: !!place && (place.lead || place.stopped), lead: !!place?.lead, stopped: !!place?.stopped,
    at: place?.at ?? null, by: place?.by ?? null, drill: !!place?.drill, until: place?.until ?? null,
    reports: place?.reports || [], reload,
  };
}

/**
 * @param {{ org: { id: string, name?: string }, stop: ReturnType<typeof usePlaceStop>, id?: string, num?: string,
 *   showToast?: (text: string, kind?: string) => void }} props
 */
export function PlaceStopSection({ org, stop, id, num, showToast }) {
  const [busy, setBusy] = useState(false);
  const { confirm, ConfirmUI } = useConfirm();
  const body = { reach: 'place', organism_id: org.id };

  const run = async (call, done) => {
    if (busy) return;
    setBusy(true);
    try { await call(); showToast?.(done, 'success'); await stop.reload(); }
    catch (err) { showToast?.(err?.message || t('common.error'), 'error'); }
    finally { setBusy(false); }
  };
  const stopHere = () => confirm(
    X('confirmStop', { place: org.name || '' }),
    () => run(() => stopApi.stop(body), X('stoppedToast')),
    { danger: true, title: X('stop'), confirmLabel: X('stop') },
  );
  const newest = stop.reports[0];

  return html`
    <${Section} id=${id} num=${num} title=${X('title')}>
      <${ConfirmUI} />
      <${Note} kind="lead">${X('lead')}<//>
      ${stop.stopped ? html`<${Note} kind="state" tone="danger">${stop.drill
        ? X('inForceDrill', { when: when(stop.at), until: time(stop.until, { timeStyle: 'short' }) })
        : X('inForce', { when: when(stop.at), who: whoWord(stop.by) })}${stop.lead ? '' : ' ' + X('inForceMember')}<//>` : null}
      ${stop.lead ? html`
        <${Space} above="medium" below="large"><${Actions}>
          ${stop.stopped
            ? html`<${Loud} control disabled=${busy} onClick=${() => run(() => stopApi.start(body), X('startedToast'))}>${X('start')}<//>`
            : html`<${Loud} control danger disabled=${busy} onClick=${stopHere}>${X('stop')}<//>`}
          <${Action} disabled=${busy} onClick=${() => run(() => stopApi.stop({ ...body, dry_run: true }), X('dryToast'))}>${X('dry')}<//>
        <//><//>
        ${newest ? html`
          <${SubHeading} level=${3}>${X('lastTitle')}<//>
          <${StopReportView} stored=${newest} />
          <${OlderReports} reports=${stop.reports.slice(1)} />` : html`<${Note} kind="quiet">${X('noReport')}<//>`}` : null}
    <//>`;
}

export default PlaceStopSection;
