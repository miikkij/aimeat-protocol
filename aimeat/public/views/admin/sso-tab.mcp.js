/**
 * @file sso-tab.mcp.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One company's section "The identity provider decides MCP access" (MCP
 *   Enterprise-Managed Authorization, design canvas "Admin · Organisaatiokirjautuminen", section 04):
 *   an employee's AI shows a signed statement from the company's identity provider and gets access
 *   as that employee, with no approval page.
 *
 *   IN THE BOARD'S ORDER: what it is, the switch with what switching it on means, the issuer and the
 *   address of its keys, the groups and the permission set each one gives, the two values the
 *   identity provider's console asks for, and the line on what the employee sees.
 *
 *   THE SWITCH IS THE NODE'S, NOT THE CONNECTION'S. `mcp.enterprise_managed_auth` decides for every
 *   connection at once, and only a person signed in themselves switches it on; the server refuses an
 *   AI (services/config/schema-enterprise-managed-auth.ts). It is drawn here because this is where
 *   the operator reads what it does. While it is on, the server also refuses an AI's change to the
 *   fields below, so the page writes with the operator's own session and says so.
 *
 *   ONE READ, TWO WRITES. The connection and the node block come from the page's own reads
 *   (GET /v1/admin/sso/connections): `conn.mcp_access` and `node.mcp_access`. The fields are saved
 *   with PUT /v1/admin/sso/connections/:id, the switch with PUT /v1/admin/config.
 *
 *   Every part is a library component; the page passes data and writes no class.
 * @structure McpAccess({ conn, node, frozen, onChanged, showErr, confirm })
 * @usage Imported by views/admin/sso-tab.detail.js.
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { Section } from '/components/Section.js';
import { List, Row as Item, Name, Cell, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Code, Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { TextField } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { Check } from '/components/Check.js';
import { Stack, Row as Line } from '/components/Layout.js';
import { updateSsoConnection, saveConfig } from '/js/services/admin.js';

const S = (key, params) => t('admin.sso.mcp.' + key, params);

/** A value the identity provider's console asks for, ready to paste. */
function CopyLine({ label, value }) {
  return html`
    <${Line} wrap gap="small">
      <${Note} kind="meta" inline>${label}<//>
      <${Code}>${value}<//>
      <${Action} small soft copy=${value}>${S('copy')}<//>
    <//>`;
}

export function McpAccess({ conn, node, frozen, onChanged, showErr, confirm }) {
  const access = conn.mcp_access || { configured: false, groups: [] };
  const setting = node.mcp_access || { on: false, setting: 'mcp.enterprise_managed_auth', presets: [] };
  const [issuer, setIssuer] = useState(access.issuer || '');
  const [keys, setKeys] = useState(access.jwks_uri || '');
  const [claim, setClaim] = useState(access.groups_claim || 'groups');
  const [group, setGroup] = useState('');
  const [preset, setPreset] = useState('');
  const [busy, setBusy] = useState(false);

  // What the server holds replaces what was typed, after a save and after a change made elsewhere.
  useEffect(() => {
    setIssuer(access.issuer || '');
    setKeys(access.jwks_uri || '');
    setClaim(access.groups_claim || 'groups');
  }, [access.issuer, access.jwks_uri, access.groups_claim]);

  const act = async (fn) => {
    setBusy(true);
    try { await fn(); await onChanged?.(); }
    catch (e) { showErr(e.message); }
    finally { setBusy(false); }
  };

  const presetName = (id) => S('presetName.' + id);
  const presetOptions = (setting.presets || []).map((p) => [p.id, presetName(p.id)]);
  const dirty = issuer.trim() !== (access.issuer || '') || keys.trim() !== (access.jwks_uri || '')
    || claim.trim() !== (access.groups_claim || 'groups');
  const save = () => act(() => updateSsoConnection(conn.id, {
    mcp_issuer: issuer.trim(), mcp_jwks_uri: keys.trim(), mcp_groups_claim: claim.trim() || 'groups',
  }));
  const saveGroups = (groups) => act(() => updateSsoConnection(conn.id, { mcp_groups: groups }));
  const addGroup = () => saveGroups([...access.groups, { group: group.trim(), preset }]).then(() => { setGroup(''); setPreset(''); });
  const flip = (_checked, e) => {
    if (setting.on) { act(() => saveConfig([{ path: setting.setting, value: false }])); return; }
    // The box stays empty until the operator has confirmed: the tick is the server's answer, not the press.
    if (e?.currentTarget) e.currentTarget.checked = false;
    confirm(S('switchConfirm', { name: conn.name }), () => act(() => saveConfig([{ path: setting.setting, value: true }])));
  };

  const state = !access.configured ? S('stateNone') : access.live ? S('stateLive') : node.enabled ? S('stateOff') : S('stateNoSignIn');

  return html`
    <${Section} id="adm-sso-04" num="04" title=${S('title')}
      doors=${html`<${Mark} kind="status" tone=${access.live ? 'fine' : 'off'}>${access.live ? S('markLive') : S('markOff')}<//>`}>
      <${Stack} gap="large">
        <${Note} kind="lead">${S('lead')}<//>

        <${Stack} gap="small">
          <${Check} checked=${setting.on} disabled=${busy} hint=${setting.on ? S('switchOn') : S('switchOff')} onChange=${flip}>
            <b>${S('switchLabel')}</b>
          <//>
          <${Note} kind="hint">${state}<//>
        <//>

        <${Stack} gap="small">
          <${TextField} type="url" label=${S('issuer')} hint=${S('issuerHint')} value=${issuer} disabled=${frozen || busy}
            placeholder="https://login.example.com/tenant-a" onInput=${(v) => setIssuer(v)} />
          <${TextField} type="url" label=${S('keys')} hint=${S('keysHint')} value=${keys} disabled=${frozen || busy}
            placeholder="https://login.example.com/tenant-a/keys" onInput=${(v) => setKeys(v)} />
          <${TextField} label=${S('claim')} hint=${S('claimHint')} value=${claim} disabled=${frozen || busy}
            onInput=${(v) => setClaim(v)} />
          <${Actions}>
            <${Action} small disabled=${frozen || busy || !dirty || !issuer.trim() || !keys.trim()} onClick=${save}>${S('save')}<//>
            ${access.configured ? html`
              <${Action} small tone="danger" disabled=${frozen || busy}
                onClick=${() => confirm(S('removeConfirm', { name: conn.name }), () => act(() => updateSsoConnection(conn.id, { mcp_issuer: '' })))}>${S('remove')}<//>` : null}
          <//>
          ${setting.on ? html`<${Note} kind="hint">${S('personOnly')}<//>` : null}
        <//>

        <${Stack} gap="small">
          <${Note} kind="hint">${S('groupsLead')}<//>
          <${List} cols="name-tag-doors" keepCols>
            ${access.groups.map((g) => html`
              <${Item} key=${g.group}>
                <${Name} desc=${S('preset.' + g.preset)}>${S('groupRow', { group: g.group })}<//>
                <${Cell}><${Mark}>${presetName(g.preset)}<//><//>
                <${Doors}>
                  <${Action} small soft disabled=${frozen || busy}
                    onClick=${() => saveGroups(access.groups.filter((x) => x.group !== g.group))}>${S('groupRemove')}<//>
                <//>
              <//>`)}
            <${Item} key="__none">
              <${Name} desc=${S('noGroupWhy')}>${access.groups.length ? S('noGroup') : S('noGroupYet')}<//>
              <${Cell}><${Mark} tone="dim">${S('noAccess')}<//><//>
              <${Doors}><//>
            <//>
          <//>
          <${Line} wrap gap="small" align="end">
            <${TextField} label=${S('groupNew')} value=${group} disabled=${frozen || busy || !access.configured}
              placeholder="AIMEAT-Users" onInput=${(v) => setGroup(v)} />
            <${Select} label=${S('groupGets')} value=${preset} disabled=${frozen || busy || !access.configured}
              placeholder=${S('groupChoose')} options=${presetOptions} onChange=${(v) => setPreset(v)} />
            <${Action} small disabled=${frozen || busy || !access.configured || !group.trim() || !preset
              || access.groups.some((x) => x.group === group.trim())} onClick=${addGroup}>${S('groupAdd')}<//>
          <//>
          ${access.configured ? null : html`<${Note} kind="hint">${S('groupsFirst')}<//>`}
        <//>

        <${Stack} gap="small">
          <${Note} kind="hint">${S('consoleLead')}<//>
          <${CopyLine} label=${S('audience')} value=${access.audience} />
          <${CopyLine} label=${S('resource')} value=${access.resource} />
          <${CopyLine} label=${S('tokenEndpoint')} value=${access.token_endpoint} />
          <${Note} kind="hint">${S('clientNote')}<//>
        <//>

        <${Note} kind="aside">${S('ownerSees')}<//>
      <//>
    <//>`;
}
