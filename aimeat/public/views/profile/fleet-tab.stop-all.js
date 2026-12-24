/**
 * @file fleet-tab.stop-all.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Stop all and the drill" of the Agent status page: the person stops
 *   every agent of their account at once, sees what is stopped now, starts them again by their own
 *   press, runs the drill that lists what would stop, and reads the last report.
 *
 *   WHAT IT SHOWS, in this order: the node's stop when the operator's stop holds the person's
 *   agents, the person's own stop-all when one is in force, how many agents run, whether the
 *   operator of this service can stop everybody's agents (every owner sees that setting: ruling of
 *   2026-12-05), the buttons, and the newest report with the older ones under it.
 *
 *   THE BUTTONS. "Stop all my agents" asks first and then calls POST /v1/agent-stop { reach: own }.
 *   "Drill: show what would stop" calls it with dry_run and stops nothing. While a stop-all is in
 *   force the first button is "Start my agents again" (POST /v1/agent-stop/start). The
 *   person's AI can stop, run the drill and start too, unless the stop holds that AI itself.
 *
 *   It fetches again on the live-update domains `agents` and `agent-stop`, never on a timer.
 * @structure StopAllSection({ id, num, showToast })
 * @usage html`<${StopAllSection} id="fleet-stop-all" num="04" showToast=${showToast} />`
 * @version-history
 *   v1.1.1 — 2026-12-24 — A comment only: the person's AI starts the agents too (security review, item
 *     50.5c).
 *   v1.1.0 — 2026-12-12 — The title explains itself (concept.agent_stop): stop all, the preview and
 *     the test stop, in a person's words.
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { useConfirm } from '/components/Modal.js';
import { PageSection } from '/components/PageSection.js';
import { Note } from '/components/Note.js';
import { Readings } from '/components/Readings.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { SubHeading } from '/components/SubHeading.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Space } from '/components/Layout.js';
import { stopApi, StopReportView, OlderReports, whoWord, when } from './agent-stop-parts.js';
import { time } from '/js/format.js';

const html = htm.bind(h);
const X = (key, vars) => t('agentStop.own.' + key, vars);

/**
 * @param {{ id?: string, num?: string, showToast?: (text: string, isError?: boolean) => void }} props
 */
export function StopAllSection({ id, num, showToast }) {
  const [pic, setPic] = useState(/** @type {any} */ (null));
  const [busy, setBusy] = useState(false);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(() => stopApi.picture()
    .then(setPic)
    .catch((err) => swallowed('fleet-tab.stop-all: load', err)), []);
  useEffect(() => { load(); return onLiveUpdate(['agents', 'agent-stop'], load); }, [load]);

  const run = async (call, done) => {
    if (busy) return;
    setBusy(true);
    try { const out = await call(); showToast?.(done(out)); await load(); }
    catch (err) { showToast?.(err?.message || t('common.error'), true); }
    finally { setBusy(false); }
  };

  if (!pic) return html`<${PageSection} id=${id} num=${num} title=${X('title')}><${Note} kind="loading" /><//>`;

  const { own, node } = pic;
  const total = own.agents.length;
  const inForce = own.in_force;
  const newest = pic.reports[0];
  const stopAll = () => confirm(
    tn('agentStop.own.confirmStop', own.running),
    () => run(() => stopApi.stop({ reach: 'own' }), () => X('stoppedToast')),
    { danger: true, title: X('stopAll'), confirmLabel: X('stopAll') },
  );
  const start = () => run(() => stopApi.start({ reach: 'own' }), (out) => tn('agentStop.own.startedToast', out?.released_tasks ?? 0));
  const dry = () => run(() => stopApi.stop({ reach: 'own', dry_run: true }), () => X('dryToast'));

  return html`
    <${PageSection} id=${id} num=${num} title=${html`<${HelpLabel} term="concept.agent_stop">${X('title')}<//>`}>
      <${ConfirmUI} />
      <${Note} kind="lead">${X('lead')}<//>
      ${node.stopped ? html`<${Note} kind="state" tone="danger">${node.drill
        ? X('nodeDrill', { when: when(node.at), until: time(node.until, { timeStyle: 'short' }) })
        : X('nodeStopped', { when: when(node.at) })}<//>` : null}
      ${inForce ? html`<${Note} kind="state" tone="attention">${/* Stopped by the person themselves (a GHII), or by one of their agents (a GAII, named). */
        tn(String(inForce.by).includes('#') ? 'agentStop.own.inForce' : 'agentStop.own.inForceSelf', inForce.agents, { when: when(inForce.at), who: whoWord(inForce.by) })}<//>` : null}
      <${Readings} rows=${[
        { key: 'running', name: X('running'), value: `${own.running} / ${total}`,
          why: total === 0 ? X('runningNone') : own.stopped ? tn('agentStop.own.runningSome', own.stopped) : X('runningAll') },
        { key: 'operator', name: X('operator'), value: pic.operator_stop_all ? X('settingOnWord') : X('settingOffWord'),
          why: pic.operator_stop_all ? X('settingOn') : X('settingOff'), last: true },
      ]} />
      <${Space} above="medium" below="large"><${Actions}>
        ${inForce
          ? html`<${Loud} control disabled=${busy} onClick=${start}>${X('start')}<//>`
          : html`<${Loud} control danger disabled=${busy || own.running === 0} onClick=${stopAll}>${X('stopAll')}<//>`}
        <${Action} disabled=${busy || total === 0} onClick=${dry}>${X('dry')}<//>
      <//><//>
      ${newest ? html`
        <${SubHeading} level=${3}>${X('lastTitle')}<//>
        <${StopReportView} stored=${newest} />
        <${OlderReports} reports=${pic.reports.slice(1)} />` : html`<${Note} kind="quiet">${X('noReport')}<//>`}
      <${Note} kind="hint">${X('chat')}<//>
    <//>`;
}

export default StopAllSection;
