/**
 * @file public/views/agents-hub/hub-capability.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How well the agent uses AIMEAT: its capability map, on its Connections tab (canvas
 *   "Rakenna agenttisi", board N4). The node graded eight things the agent did for real in its
 *   capability test (services/onboarding/capability-test.ts) and gave a level: uses AIMEAT well,
 *   uses it with weaknesses, or not yet. The level is information and a suggestion; it never limits
 *   the agent by itself. The owner asks for a new test in place: the agent gets it as a task.
 *
 *   Reads GET /v1/agents/:name/capability-map and asks with POST …/hello-test/request; a change
 *   arrives as the `agents` live update. Composed from library components only.
 * @structure HubCapability({ item })
 * @usage html`<${HubCapability} item=${item} />`
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-hello-integraatio-uusiksi-k-sikirjat-taidot-ja-turvallinen-k).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { dateTime } from '/js/format.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Mark } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions } from '/components/Action.js';
import { Stack } from '/components/Layout.js';
import { w } from '/views/agents-hub/hub-words.js';

const html = htm.bind(h);

const ITEMS = ['handbook', 'skills', 'memory', 'error_recovery', 'scope', 'task', 'message', 'wake'];

/** The level's words and tone, shared with the list (hub-words.js capabilityLine reads the same keys). */
export function levelMark(level) {
  if (level === 'good') return html`<${Mark} kind="status" tone="fine">${w('cap.level.good', 'Uses AIMEAT well')}<//>`;
  if (level === 'weaknesses') return html`<${Mark} kind="status" tone="attention">${w('cap.level.weaknesses', 'Uses AIMEAT, with weaknesses')}<//>`;
  return html`<${Mark} kind="status" tone="need">${w('cap.level.not_yet', 'Does not use AIMEAT yet')}<//>`;
}

const resultMark = (r) => (r === 'pass' ? html`<${Mark} kind="status" tone="fine">✓ ${w('cap.result.pass', 'Can do it')}<//>`
  : r === 'partial' ? html`<${Mark} kind="status" tone="attention">${w('cap.result.partial', 'Partly')}<//>`
    : r === 'fail' ? html`<${Mark} kind="status" tone="need">✗ ${w('cap.result.fail', 'No')}<//>`
      : html`<${Mark} kind="status">${w('cap.result.skipped', 'Not tested')}<//>`);

/** @param {{ item: any }} props */
export function HubCapability({ item }) {
  const name = encodeURIComponent(item.name);
  const [data, setData] = useState(/** @type {any} */ (undefined));
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));

  const load = useCallback(async () => {
    const out = await apiGet(`/v1/agents/${name}/capability-map`).catch((err) => { swallowed('agents hub: capability map', err); return null; });
    setData(out?.data?.map ?? null);
  }, [name]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener('aimeat-live-update', on);
    return () => window.removeEventListener('aimeat-live-update', on);
  }, [load]);

  const ask = async () => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try {
      const out = await apiPost(`/v1/agents/${name}/hello-test/request`, {});
      setSaid(out?.success === false
        ? { ok: false, text: out.error?.message || w('cap.askFailed', 'The request did not go through.') }
        : { ok: true, text: w('cap.asked', 'The agent got the test as a task. The map updates here when it is done.') });
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); } finally { setBusy(false); }
  };

  const head = html`<${SubHeading} level=${3}><${HelpLabel} term="concept.capability_map">${w('cap.title', 'How well it uses AIMEAT')}<//><//>`;
  if (data === undefined) return head;
  const askButton = html`<${Actions}><${Action} small disabled=${busy} onClick=${ask}>${data?.finishedAt ? w('cap.again', 'Run the test again') : w('cap.ask', 'Ask it to take the test')}<//><//>`;
  const done = data && data.finishedAt && Array.isArray(data.items) && data.items.length;

  return html`
    <${Stack} gap="small">
      ${head}
      ${!done && !data?.running ? html`<${Note} kind="quiet">${w('cap.none', 'No test yet. The test shows whether the agent can really read the handbook, find a skill, keep to its permissions and finish a task.')}<//>` : null}
      ${data?.running ? html`<${Note} kind="state">${w('cap.running', 'The agent is taking the test now.')}<//>` : null}
      ${done ? html`
        <${Stack} gap="tight">
          ${levelMark(data.level)}
          <${Note} kind="hint">${(data.model ? w('cap.when', 'Tested {when} on {model}.').replace('{model}', data.model) : w('cap.whenNoModel', 'Tested {when}. The agent did not say which model it runs on.')).replace('{when}', dateTime(data.finishedAt, { dateStyle: 'medium', timeStyle: 'short' }))}<//>
          ${data.stale ? html`<${Note} kind="state" tone="attention">${w('cap.stale', 'Its model or program has changed since, so this map is old.')}<//>` : null}
        <//>
        <${Facts} rows=${ITEMS.map((id) => data.items.find((x) => x.id === id)).filter(Boolean).map((x) => ({
          k: w(`cap.item.${x.id}`, x.id), v: resultMark(x.result), sub: w(`cap.what.${x.id}`, ''),
        }))} />
        ${(data.suggestions ?? []).length ? html`
          <${SubHeading} level=${4}>${w('cap.suggests', 'AIMEAT suggests')}<//>
          <${Stack} gap="tight">${data.suggestions.map((s) => html`<${Note} key=${s} kind="hint">${w(`cap.suggest.${s}`, s)}<//>`)}<//>` : null}` : null}
      ${askButton}
      ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <${Note} kind="aside">${w('cap.chat', 'The same to your own AI: "How well does this agent use AIMEAT, and what should I not use it for?"')}<//>
    <//>`;
}

export default HubCapability;
