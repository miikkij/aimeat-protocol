/**
 * @file federation-tab.publish.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dialog that publishes a network's roles, on section 08 of the Federation page. It
 *   reads what the publish would change (GET /v1/federation/networks/:id/publish/preview) and shows it
 *   above the button: each role added, removed or changed, with every field before and after. The
 *   publish names the preview's digest, so exactly what the dialog showed is published; when the roles
 *   changed in between, the server refuses (409 RULES_CHANGED) and the dialog shows the new difference.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure PublishDialog({ net, onClose, onDone }) · RoleChange() · fieldName() · fieldValue()
 * @usage html`<${PublishDialog} net=${net} onClose=${close} onDone=${published} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { Modal } from '/components/Modal.js';
import { Action, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';
import { swallowed } from '/js/swallowed.js';
import * as api from '/js/services/admin.js';

const S = (key, params) => t('admin.fed.net.pub.' + key, params);

/** The permission words of the peers' table, by the flag's name in a role. */
const FLAG_WORD = {
  shareCatalogue: 'catalogue', replicateMemory: 'replicate', allowRouting: 'relay', allowMessaging: 'messaging',
  allowBroadcast: 'broadcast', allowSettlement: 'settle', allowFederatedAuth: 'signin',
};
const FIELDS = new Set(['name', 'tier', 'ttl_days', 'connects_to', 'own_nodes', 'join', 'calls', 'first_open']);

function fieldName(field) {
  if (field.startsWith('flags.')) return S('f_flag', { what: t('admin.fed.peers.may_' + FLAG_WORD[field.slice(6)]) });
  return FIELDS.has(field) ? S('f_' + field) : field;
}

/** One value of a field in words; `roleName` names a role by its id. */
function fieldValue(field, v, roleName) {
  if (field.startsWith('flags.')) return v ? S('on') : S('off');
  const roles = (ids) => ids.map(roleName).join(', ');
  switch (field) {
    case 'ttl_days': return v === null ? '—' : tn('admin.fed.net.pub.days', v);
    case 'connects_to': return v === '*' ? S('everyRole') : v?.length ? roles(v) : S('noRole');
    case 'join': return v === 'open' ? S('joinOpen') : S('joinCode');
    case 'calls': return v === null ? S('callsAll') : v.length ? v.join(', ') : S('callsNone');
    case 'own_nodes': return v ? S('own', { max: v.max, role: roleName(v.as_role), kinds: v.kinds.join(', ') }) : S('ownNone');
    case 'first_open': return v ? S('firstYes') : S('firstNo');
    default: return v === null ? '—' : String(v);
  }
}

/** One role that differs: what happens to it, how many servers hold it, and each field before and after. */
function RoleChange({ c, roleName }) {
  const say = (f, v) => fieldValue(f, v, roleName);
  // A role that is added says what it gives; what it does not give is off.
  const rows = c.change === 'removed' ? []
    : c.fields.filter(f => c.change === 'changed' || (f.field !== 'name' && f.to !== null))
      .map(f => ({ key: f.field, k: fieldName(f.field), v: say(f.field, f.to), ...(c.change === 'changed' ? { sub: S('before', { value: say(f.field, f.from) }) } : {}) }));
  const held = c.members ? tn('admin.fed.net.pub.held', c.members) : S('heldNone');
  return html`
    <${Box} name=${c.name} marks=${html`<${Mark} tone=${c.change === 'removed' ? 'coral' : 'sun'}>${S('change_' + c.change)}<//>`}>
      <${Note} kind="meta">${c.change === 'removed' && c.members ? tn('admin.fed.net.pub.removedHeld', c.members) : held}<//>
      ${rows.length ? html`<${Facts} rows=${rows} />` : null}
    <//>`;
}

/** The dialog. `onDone` runs after a publish. */
export function PublishDialog({ net, onClose, onDone }) {
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let gone = false;
    (async () => {
      try { const r = await api.previewNetworkRules(net.id); if (!gone) setPreview(r?.data ?? null); }
      catch (e) { swallowed('federation-publish', e); if (!gone) setProblem(e.message); }
    })();
    return () => { gone = true; };
  }, [net.id]);

  const publish = async () => {
    setBusy(true); setProblem(null);
    try { await api.publishNetworkRules(net.id, preview.digest); onDone(); }
    catch (e) {
      swallowed('federation-publish', e);
      const fresh = e.code === 'RULES_CHANGED' ? e.response?.error?.details : null;
      if (fresh?.digest) { setPreview(fresh); setChanged(true); } else setProblem(e.message);
      setBusy(false);
    }
  };

  // A role that is added is known only to the preview, and one that is removed only to the network.
  const names = new Map([...net.roles.map(r => [r.id, r.name]), ...(preview?.changes ?? []).map(c => [c.role, c.name])]);
  const roleName = (id) => names.get(id) ?? id;
  const changes = preview?.changes ?? [];
  return html`
    <${Modal} open onClose=${onClose} title=${S('title', { network: net.name })}
      footer=${html`
        <${Action} onClick=${onClose}>${t('common.cancel')}<//>
        <${Loud} control disabled=${busy || !preview} onClick=${publish}>${preview ? S('go', { version: preview.next_version }) : t('admin.fed.net.publish')}<//>`}>
      <${Stack} gap="medium">
        ${!preview && !problem ? html`<${Note} kind="loading" />` : null}
        ${problem ? html`<${Note} kind="aside">${problem}<//>` : null}
        ${changed ? html`<${Note} kind="aside">${S('changedSince')}<//>` : null}
        ${preview ? html`<${Note} kind="caption" size="large">${changes.length ? S('lead', { version: preview.rules_version }) : S('nothing', { version: preview.rules_version })}<//>` : null}
        ${changes.map(c => html`<${RoleChange} key=${c.role + c.change + c.fields.map(f => f.field).join()} c=${c} roleName=${roleName} />`)}
      <//>
    <//>`;
}
