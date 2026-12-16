/**
 * @file public/views/agents-hub/hub-identities.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent's identities in other systems, on its Settings tab (canvas "Rakenna
 *   agenttisi", board N1; decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l).
 *   Each row says who stands behind it: the agent said so, the owner added it, or the node checked
 *   that the document on the web holds the agent's own key. Another identity never gives the agent
 *   a right here. The owner checks one, adds one or removes one in place.
 *
 *   Reads GET /v1/agents/:name/identities and changes it with PUT, POST …/verify and DELETE; a
 *   change on the agent arrives as the `agents` live update. Composed from library components only.
 * @structure HubIdentities({ item })
 * @usage html`<${HubIdentities} item=${item} />`
 * @version-history
 *   2026-12-16 — A checked identity says "Checked at <host>", the host the node read the document from
 *     (decision-an-agent-identity-check-shows-the-host-it-was-checked-at, security review portion 20).
 *   v1.0.0 — 2026-12-13 — Initial (wish-agentin-muut-identiteetit-n-kyviin-hello-integraatio-kartoit).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Facts } from '/components/Facts.js';
import { Note } from '/components/Note.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Mark, Code } from '/components/Mark.js';
import { SubHeading } from '/components/SubHeading.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Stack } from '/components/Layout.js';
import { w } from '/views/agents-hub/hub-words.js';

const html = htm.bind(h);

/** The systems the page names; any other word is shown as it was given. */
const SYSTEMS = ['entra', 'okta', 'spiffe', 'aws', 'a2a', 'did', 'webbotauth', 'erc8004', 'ee-agent'];
const systemName = (s) => w(`ids.system.${s}`, s);

/** @param {{ item: any }} props */
export function HubIdentities({ item }) {
  const name = encodeURIComponent(item.name);
  const [list, setList] = useState(/** @type {any[]|null} */ (null));
  const [adding, setAdding] = useState(false);
  const [system, setSystem] = useState('a2a');
  const [id, setId] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(/** @type {null | { ok: boolean, text: string }} */ (null));

  const load = useCallback(async () => {
    const out = await apiGet(`/v1/agents/${name}/identities`).catch((err) => { swallowed('agents hub: identities', err); return null; });
    setList(out?.data?.identities ?? []);
  }, [name]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener('aimeat-live-update', on);
    return () => window.removeEventListener('aimeat-live-update', on);
  }, [load]);

  const run = async (fn, okText) => {
    if (busy) return;
    setBusy(true); setSaid(null);
    try {
      const out = await fn();
      if (out && out.success === false) setSaid({ ok: false, text: out.error?.message || w('ids.failed', 'That did not work.') });
      else if (okText) setSaid({ ok: true, text: okText(out) });
      await load();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); } finally { setBusy(false); }
  };

  const verify = (row) => run(() => apiPost(`/v1/agents/${name}/identities/verify`, { system: row.system, id: row.id }),
    (out) => (out?.data?.identity?.status === 'verified'
      ? (out.data.identity.verifiedHost
        ? w('ids.verifiedNowAt', 'Checked at {host}: the document there holds this agent\'s key.').replace('{host}', out.data.identity.verifiedHost)
        : w('ids.verifiedNow', 'Checked: the document holds this agent\'s key.'))
      : (out?.data?.identity?.checkError || w('ids.notVerified', 'The check did not pass.'))));
  const remove = (row) => run(() => apiDelete(`/v1/agents/${name}/identities`, { system: row.system, id: row.id }), () => w('ids.removed', 'Removed.'));
  const add = () => run(async () => {
    const out = await apiPut(`/v1/agents/${name}/identities`, { identities: [{ system, id: id.trim(), ...(url.trim() ? { url: url.trim() } : {}) }] });
    setAdding(false); setId(''); setUrl('');
    return out;
  }, () => w('ids.added', 'Added.'));

  // A passed check names the host it read the document from; one checked before the host was stored says "Checked".
  const status = (row) => (row.status === 'verified'
    ? html`<${Mark} kind="status" tone="fine">✓ ${row.verifiedHost
      ? w('ids.status.verifiedAt', 'Checked at {host}').replace('{host}', row.verifiedHost)
      : w('ids.status.verified', 'Checked')}<//>`
    : row.status === 'added_by_owner'
      ? html`<${Mark} kind="status">${w('ids.status.owner', 'You added it')}<//>`
      : html`<${Mark} kind="status" tone="attention">${w('ids.status.claimed', 'The agent said so')}<//>`);

  return html`
    <${Stack} gap="small">
      <${SubHeading} level=${3}><${HelpLabel} term="concept.agent_other_identities">${w('ids.title', 'Identities in other systems')}<//><//>
      ${list === null ? null : list.length === 0
        ? html`<${Note} kind="quiet">${w('ids.none', 'It has told of no identity in another system, and you have added none.')}<//>`
        : html`<${Facts} rows=${list.map((row) => ({
            k: systemName(row.system),
            v: html`<${Stack} gap="tight"><${Code}>${row.id}<//>${status(row)}${row.checkError ? html`<${Note} kind="hint">${row.checkError}<//>` : null}<//>`,
            action: html`<${Actions}>
              ${row.status !== 'verified' ? html`<${Action} small disabled=${busy} onClick=${() => verify(row)}>${w('ids.verify', 'Check')}<//>` : null}
              <${Action} small disabled=${busy} onClick=${() => remove(row)}>${w('ids.remove', 'Remove')}<//>
            <//>`,
          }))} />`}
      ${adding
        ? html`<${Fields}>
            <${Select} label=${w('ids.system', 'System')} value=${system} onChange=${setSystem}
              options=${SYSTEMS.map((s) => [s, systemName(s)])} />
            <${TextField} label=${w('ids.id', 'Identifier')} value=${id} onInput=${setId} maxLength=${300} />
            <${TextField} label=${w('ids.url', 'Card or key address (https)')} value=${url} onInput=${setUrl} maxLength=${500} placeholder="https://" />
            <${FormActions}>
              <${Loud} control disabled=${busy || !id.trim()} onClick=${add}>${w('ids.addDo', 'Add the identity')}<//>
              <${Action} disabled=${busy} onClick=${() => setAdding(false)}>${w('ids.cancel', 'Cancel')}<//>
            <//>
          <//>`
        : html`<${Actions}><${Action} small onClick=${() => setAdding(true)}>+ ${w('ids.add', 'Add an identity')}<//><//>`}
      ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <${Note} kind="aside">${w('ids.chat', 'The same to your own AI: "Which identities does this agent have, and which of them are checked?"')}<//>
    <//>`;
}

export default HubIdentities;
