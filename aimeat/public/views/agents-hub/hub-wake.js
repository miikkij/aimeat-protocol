/**
 * @file public/views/agents-hub/hub-wake.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent's webhook URLs on the Agents page's Settings tab: the https addresses this
 *   node POSTs to when the agent is given work while it is not connected (GET/PUT/DELETE
 *   /v1/agents/v2/push-config with `principal`, services/agent/v2-messaging-ops.ts). Each row says
 *   whether the address was reached, how often it failed, and whether the node turned it off; the
 *   owner adds one (an address, an optional token it echoes back, an optional Bearer key), changes
 *   one, turns a stopped one on again and removes one. A stored key is never shown: the server's
 *   view has no field for it. Saving a target without a key removes its stored key, so a change of a
 *   target with a key asks for the key again, and turning such a target on again opens the form. The
 *   owner's own AI does the same with aimeat_v2_push_set naming the agent in `principal`.
 * @structure HubWake({ item, record, onChanged })
 * @usage <${HubWake} item=${item} record=${record} onChanged=${reload} />
 * @version-history
 *   v1.1.0 — 2026-12-13 — Change and Turn on again; the words say webhook URL. Saving with the
 *     target's id replaces it and clears its failures. After a change it calls onChanged, so the
 *     agents list and the panel's "When it starts work" show the new state
 *     (wish-agentit-sivu-agentin-her-tysosoite-push-osoite-n-kyy-ja-aset).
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

/** @param {{ item: any, record: any, onChanged?: () => void }} props */
export function HubWake({ item, record, onChanged }) {
  const principal = record?.gaii;
  const [list, setList] = useState(/** @type {any[]|null} */ (null));
  const [adding, setAdding] = useState(false);
  /** The target the form changes; null while it adds a new one. */
  const [editing, setEditing] = useState(/** @type {any} */ (null));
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
      if (out && out.success === false) setSaid({ ok: false, text: out.error?.message || w('wake.failedDo', 'The action failed.') });
      else setSaid({ ok: true, text: okText });
      await load();
      // The agents list carries the webhook state the panel's lines read, so it is read again too.
      onChanged?.();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); } finally { setBusy(false); }
  };

  const remove = (row) => run(() => apiDelete(`/v1/agents/v2/push-config/${encodeURIComponent(row.id)}`), w('wake.removed', 'Removed.'));
  const close = () => { setAdding(false); setEditing(null); setUrl(''); setToken(''); setKey(''); };
  /** Open the form for a new target, or for `row` with its address and token filled in. */
  const open = (row) => {
    setSaid(null); setKey('');
    setEditing(row ?? null); setUrl(row?.url ?? ''); setToken(row?.token ?? ''); setAdding(true);
  };
  const add = () => run(async () => {
    const out = await apiPut('/v1/agents/v2/push-config', {
      principal, url: url.trim(),
      ...(editing ? { id: editing.id } : {}),
      ...(token.trim() ? { token: token.trim() } : {}),
      ...(key.trim() ? { authentication: { schemes: ['Bearer'], credentials: key.trim() } } : {}),
    });
    if (out?.success !== false) close();
    return out;
  }, w('wake.added', 'Saved. The node calls this address when the agent gets work while it is away.'));
  // Saving the same target again clears its failures. A stored key would be lost, so a target
  // with a key opens the form to take the key again.
  const turnOn = (row) => {
    if (row.authentication) { open(row); return; }
    run(() => apiPut('/v1/agents/v2/push-config', {
      principal, id: row.id, url: row.url, ...(row.token ? { token: row.token } : {}),
    }), w('wake.turnedOn', 'On again. The node calls the address the next time the agent gets work.'));
  };

  return html`
    <${Stack} gap="small">
      <${SubHeading} level=${3}><${HelpLabel} term="agent.wake_address">${w('wake.title', 'Wake address')}<//><//>
      ${list === null ? null : list.length === 0
        ? html`<${Note} kind="quiet">${w('wake.none', 'No webhook URL. The agent sees new work the next time it connects.')}<//>`
        : html`<${Facts} rows=${list.filter((row) => row.id !== editing?.id).map((row) => ({
            k: w('wake.address', 'Address'),
            v: html`<${Stack} gap="tight"><${Code}>${row.url}<//>${marksOf(row)}<//>`,
            action: html`<${Actions}>
              ${row.disabled_at ? html`<${Action} small disabled=${busy} onClick=${() => turnOn(row)}>${w('wake.turnOn', 'Turn on again')}<//>` : null}
              <${Action} small disabled=${busy} onClick=${() => open(row)}>${w('wake.change', 'Change')}<//>
              <${Action} small disabled=${busy} onClick=${() => remove(row)}>${w('wake.remove', 'Remove')}<//>
            <//>`,
          }))} />`}
      ${adding
        ? html`<${Fields}>
            <${TextField} label=${w('wake.url', 'Address (https)')} value=${url} onInput=${setUrl} maxLength=${2048} placeholder="https://" />
            <${TextField} label=${w('wake.token', 'Token (optional)')} value=${token} onInput=${setToken} maxLength=${2048} />
            <${TextField} label=${w('wake.key', 'Bearer key (optional)')} value=${key} onInput=${setKey} maxLength=${8192} secret
              hint=${editing?.authentication ? w('wake.keyAgain', 'Type the key again. If you save without it, the stored key is removed.') : undefined} />
            <${FormActions}>
              <${Loud} control disabled=${busy || !url.trim()} onClick=${add}>${w('wake.addDo', 'Save the address')}<//>
              <${Action} disabled=${busy} onClick=${close}>${w('wake.cancel', 'Cancel')}<//>
            <//>
          <//>`
        : html`<${Actions}><${Action} small onClick=${() => open(null)}>+ ${w('wake.add', 'Add a webhook URL')}<//><//>`}
      ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <${Note} kind="hint">${w('wake.chat', 'The same to your own AI: "Set {name}\'s wake address to https://…"').replace('{name}', item.display_name || item.name)}<//>
    <//>`;
}

export default HubWake;
