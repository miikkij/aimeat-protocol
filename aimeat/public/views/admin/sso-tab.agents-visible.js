/**
 * @file public/views/admin/sso-tab.agents-visible.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Agents in the security team's tools" of the admin Organisation sign-in
 *   page (design canvas board A3, block 05): how an organisation's security team sees this server's
 *   agents in its own tools, and the two switches that decide it.
 *
 *   TWO SWITCHES, EACH SAYING WHAT IT GIVES AWAY. The first sends the life of an agent to the
 *   monitoring system as security events of the kind `agent`; the line under it says what an event
 *   carries and what it never carries. The second offers the read-only agent list to a tool that
 *   holds a connection's directory key (SCIM); the line under it says the list names every agent of
 *   every account, and switching it on asks first with the same sentence.
 *
 *   NOTHING IS COMPUTED HERE. The block `agents_visible` of the page's one read
 *   (GET /v1/admin/sso/connections, services/sso/internal/agents-visible.ts) says whether each works now, the
 *   value that switches the event kind, each connection's address, the last event sent and the two
 *   examples. A switch saves the ordinary setting (PUT /v1/admin/config) and the page reads again;
 *   the operator's AI changes the same settings with aimeat_admin_config_set.
 * @structure AgentsVisible({ data, confirm, showErr, onChanged, num })
 * @usage html`<${AgentsVisible} data=${data} confirm=${confirm} showErr=${showErr} onChanged=${load} num="04" />`
 * @version-history
 *   v1.1.1 — 2026-12-05 — The times in its sentences use the shared date formatter (the reader's
 *     language and clock) instead of a UTC stamp.
 *   v1.1.0 — 2026-12-05 — `num`: the page gives the section's number, so the numbers of the list
 *     view run in order (the section of MCP access, 04 on the design, is in a connection's own view).
 *   v1.0.0 — 2026-12-05 — Initial (wish-agentit-n-kyviin-tunnistuspalveluun-ja-siemiin).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { saveConfig } from '/js/services/admin.js';
// A time a person reads in a sentence ("the last event was sent …") is written the way every other
// page writes one (js/format.js), in the reader's language and clock: "5.12.2026 klo 15.57", not the
// stamp "2026-12-05 15:57" of shared.js `when`, which is also in UTC.
import { dateTime as when } from '/js/format.js';
import { Section } from '/components/Section.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Code, Label } from '/components/Mark.js';
import { Readings } from '/components/Readings.js';
import { Facts, FactLine } from '/components/Facts.js';
import { Switch } from '/components/Switch.js';
import { Space } from '/components/Layout.js';

const html = htm.bind(h);
const S = (key, params) => t('admin.sso.agents.' + key, params);
const CONFIG_PAGE = '/v1/admin?tab=config';

/** The two switches, each with what it sends or shows, and the reason it does nothing yet when it does not. */
function switchRows(view, busy, flip) {
  const { siem, scim } = view;
  const sw = (on, path, value, ask) => html`<${Switch} on=${on} disabled=${busy === path} label=${S(on ? 'on' : 'off')}
    onToggle=${() => flip(path, value, ask)} />`;
  return [
    {
      key: 'siem', name: S('siemName'), why: S('siemWhy'),
      end: sw(siem.kind_on, siem.kinds_setting, siem.switch_value, siem.kind_on ? S('siemOffAsk') : null),
      children: siem.kind_on && !siem.target_set ? html`
        <${Note} kind="state" tone="attention">
          ${S('siemNoTarget')} <${Action} small soft href=${CONFIG_PAGE}>${t('dashboard.config')}<//>
        <//>` : null,
    },
    {
      key: 'scim', name: S('scimName'), why: S('scimWhy'), last: true,
      end: sw(scim.on, scim.setting, !scim.on, scim.on ? null : S('scimAsk')),
      children: scim.on && !scim.feature_on ? html`
        <${Note} kind="state" tone="attention">
          ${S('scimSsoOff')} <${Action} small soft href=${CONFIG_PAGE}>${t('dashboard.config')}<//>
        <//>` : null,
    },
  ];
}

/** When the last event went out, the address each connection's tool reads, and what is not built yet. */
function factRows(view) {
  const { siem, scim } = view;
  const sent = siem.sent_since_start;
  const last = siem.last_at
    ? { v: S('lastEventValue', { at: when(siem.last_at), event: S('event.' + siem.last_event) }), sub: sent === 1 ? S('lastEventSubOne') : S('lastEventSub', { n: sent }) }
    : { v: siem.kind_on ? S('lastEventNone') : S('lastEventOff'), missing: true };
  const addresses = scim.connections.length
    ? {
      v: scim.connections.map((c) => html`
        <${FactLine} key=${c.id} sub=${[c.name, !c.token_configured ? S('addressNoKey') : c.last_read_at ? S('addressRead', { at: when(c.last_read_at) }) : S('addressNotRead')].join(' · ')}>
          <${Code}>${c.url}<//>
        <//>`),
      sub: scim.answering ? undefined : S('addressOffNote'),
    }
    : { v: S('addressNone'), missing: true };
  return [
    { key: 'last', k: S('lastEvent'), ...last },
    { key: 'address', k: S('address'), ...addresses },
    { key: 'export', k: S('export'), v: S('exportValue') },
  ];
}

export function AgentsVisible({ data, confirm, showErr, onChanged, num = '05' }) {
  const [busy, setBusy] = useState('');
  const view = data?.agents_visible;
  if (!view) return null;

  /** Save one setting and read the page again; a change that gives something away, or takes sight away, asks first. */
  const flip = (path, value, ask) => {
    const run = async () => {
      setBusy(path);
      try { await saveConfig([{ path, value }]); await onChanged(); }
      catch (e) {
        console.warn('Saving a setting of the agents section was refused:', e.message);
        showErr(e.message);
      }
      setBusy('');
    };
    if (ask) confirm(ask, run, { title: S('title') }); else run();
  };

  const entry = view.scim.example_entry;
  return html`
    <${Section} id="adm-sso-05" num=${num} title=${S('title')}
      doors=${html`<${Action} small soft href=${CONFIG_PAGE}>${t('dashboard.config')}<//>`}>
      <${Note} kind="lead">${S('lead')}<//>
      <${Readings} rows=${switchRows(view, busy, flip)} />
      <${Space} above="section">
        <${Facts} wide rows=${factRows(view)} />
      <//>
      <${Space} above="section">
        <${Label} block>${S('exampleEvent')}<//>
        <${Code} block>${view.siem.example_line}<//>
        <${Note} kind="hint">${S(view.siem.example_is_real ? 'exampleEventReal' : 'exampleEventMade')}<//>
      <//>
      <${Space} above="section">
        <${Label} block>${S('exampleEntry')}<//>
        ${entry ? html`<${Code} block>${JSON.stringify(entry, null, 2)}<//>` : null}
        <${Note} kind=${entry ? 'hint' : 'quiet'}>${S(entry ? 'exampleEntryNote' : 'exampleEntryNone')}<//>
      <//>
    <//>`;
}

export default AgentsVisible;
