/**
 * @file security-tab.agent-stop.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Security page's section "Agent incident: stop and drill": the operator's stop
 *   of every agent on the node, the two drills, and their reports.
 *
 *   THE SETTING COMES FIRST. `agents.operator_stop_all` decides whether the operator may stop other
 *   people's agents at all (ruling of 2026-12-05: off by default, and every owner sees whether it
 *   is on). The row says what each value means for every owner, and the operator switches it here,
 *   signed in themselves; an AI may switch it off and not on (services/config/internal/schema-access.ts).
 *   While it is off the three buttons are disabled and a line says why.
 *
 *   THE BUTTONS. "Stop all agents" (POST /v1/agent-stop { reach: node }) asks first. "Drill: dry
 *   run" lists what would stop and stops nothing. "Drill: real stop for 10 min" asks first, and the
 *   question says that pressing it approves the restore: the node starts the agents again by itself
 *   when the time is over. While a stop holds, the first button is "Start all agents again"
 *   (POST /v1/agent-stop/start). The agents the operator requires go on unless the box is ticked,
 *   and the report names them either way.
 *
 *   The report under the buttons is the newest of the node's reach; the same records are incidents
 *   in the list above. It fetches again on `agent-stop`, `agents`, `security` and `config`.
 * @structure AgentStopSection({ number, confirm, onOk, onError })
 * @usage html`<${AgentStopSection} number="08" confirm=${confirm} onOk=${showOk} onError=${showErr} />`
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-agenttih-iri-n-harjoitus-ja-pys-yt-kaikki).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { apiPut } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { time, date } from '/js/format.js';
import { Section } from '/components/Section.js';
import { Readings } from '/components/Readings.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Check } from '/components/Check.js';
import { SubHeading } from '/components/SubHeading.js';
import { Space } from '/components/Layout.js';
import { stopApi, StopReportView, OlderReports, reportSentence, whoWord, when } from '../profile/agent-stop-parts.js';

const html = htm.bind(h);
const A = (key, vars) => t('admin.agentStop.' + key, vars);
const DRILL_MINUTES = 10;
const SETTING = 'agents.operator_stop_all';

/**
 * @param {{ number?: string, confirm: (message: string, onConfirm: () => void, opts?: any) => void,
 *   onOk?: (text: string) => void, onError?: (text: string) => void }} props
 */
export function AgentStopSection({ number, confirm, onOk, onError }) {
  const [pic, setPic] = useState(/** @type {any} */ (null));
  const [busy, setBusy] = useState(false);
  const [withRequired, setWithRequired] = useState(false);

  const load = useCallback(() => stopApi.nodePicture()
    .then(setPic)
    .catch((err) => swallowed('security-tab.agent-stop: load', err)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['agent-stop', 'agents', 'security', 'config'], load), [load]);

  const run = async (call, done) => {
    if (busy) return;
    setBusy(true);
    try { const out = await call(); onOk?.(typeof done === 'function' ? done(out) : done); await load(); }
    catch (err) { onError?.(err?.message || t('common.error')); }
    finally { setBusy(false); }
  };

  if (!pic) return html`<${Section} id="adm-sec-agent-stop" num=${number} title=${A('title')}><${Note} kind="loading" /><//>`;

  const on = pic.operator_stop_all;
  const { node, agents } = pic;
  const body = { reach: 'node', ...(withRequired ? { include_required: true } : {}) };
  const newest = pic.reports[0];
  const lastDrill = pic.reports.find((s) => s.report.kind !== 'stop');

  const setSetting = (value) => {
    const save = () => run(() => apiPut('/v1/admin/config', { changes: [{ path: SETTING, value }] }), A(value ? 'settingOnToast' : 'settingOffToast'));
    if (value) confirm(A('confirmOn'), save, { title: A('settingName'), confirmLabel: A('turnOn') });
    else save();
  };
  const stopAll = () => confirm(
    tn('admin.agentStop.confirmStop', agents.running, { owners: agents.owners }),
    () => run(() => stopApi.stop(body), A('stoppedToast')),
    { danger: true, title: A('stopAll'), confirmLabel: A('stopAll') },
  );
  const drill = () => confirm(
    A('confirmDrill', { minutes: DRILL_MINUTES }),
    () => run(() => stopApi.stop({ ...body, drill_minutes: DRILL_MINUTES }), A('drillToast', { minutes: DRILL_MINUTES })),
    { danger: true, title: A('drill', { minutes: DRILL_MINUTES }), confirmLabel: A('drillConfirm', { minutes: DRILL_MINUTES }) },
  );
  const start = () => run(() => stopApi.start({ reach: 'node' }), (out) => tn('admin.agentStop.startedToast', out?.released_tasks ?? 0));

  return html`
    <${Section} id="adm-sec-agent-stop" num=${number} title=${A('title')}>
      <${Note} kind="lead">${A('lead')}<//>
      ${node.stopped ? html`<${Note} kind="state" tone="danger">${node.drill
        ? A('inForceDrill', { when: when(node.at), until: time(node.until, { timeStyle: 'short' }) })
        : A('inForce', { when: when(node.at), who: whoWord(node.by) })}<//>` : null}
      <${Readings} rows=${[
        { key: 'setting', name: A('settingName'), why: A(on ? 'settingOnWhy' : 'settingOffWhy'), value: A(on ? 'on' : 'off') },
        { key: 'running', name: A('running'), value: `${agents.running} / ${agents.total}`,
          why: `${tn('admin.agentStop.runningWhy', agents.total, { owners: agents.owners })} ${agents.required > 0 ? tn('admin.agentStop.requiredWhy', agents.required) : A('requiredNone')}` },
        { key: 'own', name: A('ownName'), value: String(pic.accounts_stopped + pic.places_stopped),
          why: A('ownWhy', { accounts: pic.accounts_stopped, places: pic.places_stopped }) },
        { key: 'last', name: A('lastName'), value: lastDrill ? date(lastDrill.report.at) : '·',
          why: lastDrill ? reportSentence(lastDrill) : A('lastNone'), last: true },
      ]} />
      ${agents.required > 0 && on ? html`<${Check} checked=${withRequired} onChange=${setWithRequired}>${A('includeRequired')}<//>` : null}
      <${Space} above="medium" below="large"><${Actions}>
        ${node.stopped
          ? html`<${Loud} control disabled=${busy} onClick=${start}>${A('start')}<//>`
          : html`<${Loud} control danger disabled=${busy || !on} onClick=${stopAll}>${A('stopAll')}<//>`}
        <${Action} disabled=${busy || !on} onClick=${() => run(() => stopApi.stop({ ...body, dry_run: true }), A('dryToast'))}>${A('dry')}<//>
        <${Action} disabled=${busy || !on || node.stopped} onClick=${drill}>${A('drill', { minutes: DRILL_MINUTES })}<//>
        <${Action} soft disabled=${busy} onClick=${() => setSetting(!on)}>${A(on ? 'turnOff' : 'turnOn')}<//>
      <//><//>
      ${on ? null : html`<${Note} kind="hint">${A('offHint')}<//>`}
      ${newest ? html`
        <${SubHeading} level=${3}>${A('reportTitle')}<//>
        <${StopReportView} stored=${newest} />
        <${OlderReports} reports=${pic.reports.slice(1)} />` : null}
      <${Note} kind="hint">${A('chat')}<//>
    <//>`;
}

export default AgentStopSection;
