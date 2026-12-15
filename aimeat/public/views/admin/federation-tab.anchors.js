/**
 * @file federation-tab.anchors.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 10 of the Federation page: anchors (federation phase 5.5,
 *   services/federation/anchor/). An anchor is a server that vouches for networks; this server trusts
 *   the anchors its operator names here, and a network's links get at most the tier a trusted anchor's
 *   vouch gives that network. The section lists the anchors this server trusts and when each was last
 *   read, the tier each network it belongs to gets and from whose vouch, and the vouches this server
 *   signed as an anchor. Trusting and removing an anchor and taking a vouch back are pressed here;
 *   giving a vouch is said to one's own AI (aimeat_federation_network action "vouch"), with the sentence
 *   in the box. Its own read, refreshed on the federation live event.
 *
 *   The parts draw library components and pass them data; they write no class.
 * @structure Anchors()
 * @usage html`<${Anchors} />` in FederationTab (federation-tab.js)
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.5).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { dt } from './shared.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Cell, Desc, Doors } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { SettingBox } from '/components/Box.js';
import { Stack, Space } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { Mark } from '/components/Mark.js';
import { TextField } from '/components/TextField.js';
import { useConfirm } from '/components/Modal.js';
import { swallowed } from '/js/swallowed.js';
import * as api from '/js/services/admin.js';

const S = (key, params) => t('admin.fed.anchor.' + key, params);
const tierWord = (tier) => t('dashboard.fedTier_' + tier);

/** What one trusted anchor's row says under its name: where it is, how it came, when it was read. */
function anchorMeta(a) {
  const how = a.source === 'vouched' ? S('sourceVouched', { by: (a.vouched_by ?? []).join(', ') }) : S('source_' + a.source);
  const read = a.error ? S('readFailed', { error: a.error }) : a.read_at ? S('readAt', { at: dt(a.read_at) }) : S('notRead');
  return `${a.url} · ${how} · ${read}`;
}

/** The anchors this server trusts, the tier its networks get, and the vouches it signed. */
export function Anchors() {
  const [data, setData] = useState(null);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const { confirm, ConfirmUI } = useConfirm();
  const load = useCallback(async () => {
    try { setData((await api.getAnchors())?.data ?? null); }
    catch (e) { swallowed('federation-anchors', e); setData({ anchors: [], networks: [], issued: [] }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['federation'], () => load()), [load]);
  const run = useCallback(async (fn, ok) => {
    setBusy(true); setMessage(null);
    try { await fn(); setMessage({ tone: 'ok', text: ok }); await load(); }
    catch (e) { swallowed('federation-anchors', e); setMessage({ tone: 'warn', text: e.message }); }
    finally { setBusy(false); }
  }, [load]);
  const onTrust = useCallback(() => run(async () => { await api.trustAnchor(url.trim()); setUrl(''); }, S('trusted')), [run, url]);
  const onUntrust = useCallback((a) => {
    confirm(S('confirmUntrust', { node: a.node_id }), () => run(() => api.untrustAnchor(a.node_id), S('untrusted', { node: a.node_id })), { danger: true });
  }, [confirm, run]);
  const onRevoke = useCallback((v) => {
    confirm(S('confirmRevoke', { about: v.about }), () => run(() => api.revokeAnchorVouch(v.serial), S('revoked')), { danger: true });
  }, [confirm, run]);
  const onSync = useCallback(() => run(() => api.syncAnchors(), S('synced')), [run]);

  const anchors = data?.anchors ?? [];
  const networks = data?.networks ?? [];
  const issued = (data?.issued ?? []).filter(v => !v.revoked_at && Date.parse(v.valid_until) > Date.now());
  return html`
    <${Section} id="adm-fed-10" num="10" title=${S('title')}
      doors=${html`<${Action} small soft disabled=${busy} onClick=${onSync}>${S('sync')}<//>`}>
      <${Stack}>
        <${Note} kind="lead">${S('lead')}<//>
        <${Note} kind="meta">${S('unvouched', { tier: tierWord(data?.unvouched_tier ?? 'member') })}<//>
        ${message ? html`<${Note} kind="meta">${message.text}<//>` : null}
        <${List} cols="name-code-desc-doors" labels empty=${S('none')} head=${[S('colAnchor'), S('colState'), S('colVouches'), '']}>
          ${anchors.map(a => html`
            <${Row} key=${a.node_id}>
              <${Name} meta=${anchorMeta(a)}>${a.node_id}<//>
              <${Cell} meta><${Mark} kind="status" tone=${a.error ? 'warn' : a.read_at ? 'fine' : 'off'}>${S(a.error ? 'stateFailed' : a.read_at ? 'stateRead' : 'stateNotRead')}<//><//>
              <${Desc}>${S('vouchesFor', { n: a.vouches_for_networks })}<//>
              <${Doors}>${a.source !== 'vouched' ? html`<${Action} small tone="danger" disabled=${busy} onClick=${() => onUntrust(a)}>${S('untrust')}<//>` : null}<//>
            <//>`)}
        <//>
        <${Space} above="small">
          <${TextField} label=${S('urlLabel')} value=${url} onInput=${setUrl} placeholder="https://anchor.example" />
          <${Actions}>
            <${Action} small disabled=${busy || !url.trim()} onClick=${onTrust}>${S('trust')}<//>
          <//>
        <//>
        ${networks.length ? html`
          <${List} cols="name-state" labels head=${[S('colNetwork'), S('colTier')]}>
            ${networks.map(n => html`
              <${Row} key=${n.network + '@' + n.hub}>
                <${Name} meta=${n.vouched ? S('vouchedBy', { by: n.vouched.by.join(', ') }) : S('notVouched')}>${n.network} @ ${n.hub}<//>
                <${Cell} meta><${Mark} kind="status" tone=${n.vouched ? 'fine' : 'off'}>${tierWord(n.tier)}<//><//>
              <//>`)}
          <//>` : null}
        ${issued.length ? html`
          <${List} cols="name-code-desc-doors" labels head=${[S('colIssued'), S('colTier'), S('colUntil'), '']}>
            ${issued.map(v => html`
              <${Row} key=${v.serial}>
                <${Name} meta=${S('issuedMeta', { serial: v.serial })}>${v.kind === 'anchor' ? S('asAnchor', { node: v.about }) : v.about}<//>
                <${Cell} meta>${v.tier ? tierWord(v.tier) : S('anchorVouch')}<//>
                <${Desc}>${dt(v.valid_until)}<//>
                <${Doors}><${Action} small tone="danger" disabled=${busy} onClick=${() => onRevoke(v)}>${S('revoke')}<//><//>
              <//>`)}
          <//>` : null}
        <${SettingBox} label=${S('askLabel')} pre>${S('ask')}<//>
      <//>
    <//>
    <${ConfirmUI} />`;
}
