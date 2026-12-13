/**
 * @file public/views/agents-hub/hub-wake.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent's wake addresses on the Agents page's Settings tab: the https addresses this
 *   node POSTs to when the agent is given work while it is not connected (GET/PUT/DELETE
 *   /v1/agents/v2/push-config with `principal`, services/agent/v2-messaging-ops.ts). Each row says
 *   whether the address was reached, how often it failed, and whether the node turned it off; the
 *   owner adds one (an address, an optional token it echoes back, an optional Bearer key) and removes
 *   one. A stored key is never shown: the server's view has no field for it. The owner's own AI does
 *   the same with aimeat_v2_push_set naming the agent in `principal`.
 * @structure HubWake({ item, record })
 * @usage <${HubWake} item=${item} record=${record} />
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { ago } from '/js/format.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Mark, Code } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Stack } from '/components/Layout.js';
import { w } from '/views/agents-hub/hub-words.js';

const html = htm.bind(h);

/** What the node knows of one address, in marks. */
function marksOf(row) {
  const out = [];
  if (row.disabled_at) out.push(html`<${Mark} kind="status" tone="attention">${w('wake.off', 'Turned off: it failed too often')}<//>`);
  else if (row.last_success_at) out.push(html`<${Mark} kind="status" tone="fine">✓ ${w('wake.reached', 'Reached {when}').replace('{when}', ago(row.last_success_at))}<//>`);
  else out.push(html`<${Mark} kind="status">${w('wake.notYet', 'Not used yet')}<//>`);
  if (row.fail_count > 0 && row.last_failure_at) {
    out.push(html`<${Mark} kind="status" tone="attention">${w('wake.failed', 'Failed {n} times, last {when}').replace('{n}', String(row.fail_count)).replace('{when}', ago(row.last_failure_at))}<//>`);
  }
  if (row.authentication) out.push(html`<${Mark} kind="status">${w('wake.keyKept', 'A key is stored; it is never shown')}<//>`);
  return out;
}

/** @param {{ item: any, record: any }} props */
export function HubWake({ item, record }) {
  const principal = record?.gaii;
  const [list, setList] = useState(/** @type {any[]|null} */ (null));
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));

  const load = useCallback(async () => {
    if (!principal) return;
    const out = await apiGet(`/v1/agents/v2/push-config?principal=${encodeURIComponent(principal)}`)
      .catch((err) => { swallowed('agents hub: wake addresses', err); return null; });
    setList(out?.data?.push_configs ?? []);
  }, [principal]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener('aimeat-live-update', on);
    return () => window.removeEventListener('aimeat-live-update', on);
  }, [load]);

  if (!principal) return null;

  const run = async (fn, okText) => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try {
      const out = await fn();
      if (out && out.success === false) setSaid({ ok: false, text: out.error?.message || w('wake.failedDo', 'That did not work.') });
      else setSaid({ ok: true, text: okText });
      await load();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); } finally { setBusy(false); }
  };

  const remove = (row) => run(() => apiDelete(`/v1/agents/v2/push-config/${encodeURIComponent(row.id)}`), w('wake.removed', 'Removed.'));
  const add = () => run(async () => {
    const out = await apiPut('/v1/agents/v2/push-config', {
      principal, url: url.trim(),
      ...(token.trim() ? { token: token.trim() } : {}),
      ...(key.trim() ? { authentication: { schemes: ['Bearer'], credentials: key.trim() } } : {}),
    });
    if (out?.success !== false) { setAdding(false); setUrl(''); setToken(''); setKey(''); }
    return out;
  }, w('wake.added', 'Saved. The node calls this address when the agent gets work while it is away.'));

  return html`
    <${Stack} gap="small">
      <${SubHeading} level=${3}><${HelpLabel} term="agent.wake_address">${w('wake.title', 'Where to wake it')}<//><//>
      ${list === null ? null : list.length === 0
        ? html`<${Note} kind="quiet">${w('wake.none', 'No wake address. It sees new work when it connects next time.')}<//>`
        : html`<${Facts} rows=${list.map((row) => ({
            k: w('wake.address', 'Address'),
            v: html`<${Stack} gap="tight"><${Code}>${row.url}<//>${marksOf(row)}<//>`,
            action: html`<${Actions}><${Action} small disabled=${busy} onClick=${() => remove(row)}>${w('wake.remove', 'Remove')}<//><//>`,
          }))} />`}
      ${adding
        ? html`<${Fields}>
            <${TextField} label=${w('wake.url', 'Address (https)')} value=${url} onInput=${setUrl} maxLength=${2048} placeholder="https://" />
            <${TextField} label=${w('wake.token', 'Token it sends back (optional)')} value=${token} onInput=${setToken} maxLength=${256} />
            <${TextField} label=${w('wake.key', 'Bearer key the address asks for (optional)')} value=${key} onInput=${setKey} maxLength=${4096} secret />
            <${FormActions}>
              <${Loud} control disabled=${busy || !url.trim()} onClick=${add}>${w('wake.addDo', 'Save the address')}<//>
              <${Action} disabled=${busy} onClick=${() => setAdding(false)}>${w('wake.cancel', 'Cancel')}<//>
            <//>
          <//>`
        : html`<${Actions}><${Action} small onClick=${() => setAdding(true)}>+ ${w('wake.add', 'Add a wake address')}<//><//>`}
      ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <${Note} kind="hint">${w('wake.chat', 'The same to your own AI: "Set {name}\'s wake address to https://…"').replace('{name}', item.display_name || item.name)}<//>
    <//>`;
}

export default HubWake;
