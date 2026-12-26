/**
 * @file agent-allow-node.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person lets their home server act for them on another server where they have a
 *   member account, at /v1/allow?act_node=<node id> (federation phase 3, decision V5: once per
 *   server, with one press). The person's AI hands this address when a forwarded call answered
 *   CONSENT_REQUIRED (services/federation/member-act/internal/consent.ts).
 *
 *   Allow is POST /v1/consent with the act consent (data pattern `_act`, reach `auth`, recipient
 *   `node:<id>`, purpose `federation_act`); Don't allow changes nothing. The person takes it back on
 *   the Access tab of their profile, where the consent is listed.
 * @structure default export ActNodeAllow({ node }) — signed out: sign in; already allowed; the question; done
 * @usage rendered by views/agent-allow.js when the address names act_node
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { api } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { showLoginModal } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { AskPage } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);

/** A node id as nodes name themselves; anything else is not offered a button. */
const NODE_RE = /^[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/;

const isActConsent = (c, node) => c && c.status === 'active' && c.scope === 'auth' && c.data_pattern === '_act' && c.recipient === `node:${node}`;

export default function ActNodeAllow({ node }) {
  const session = useSession();
  const [status, setStatus] = useState('loading');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const valid = NODE_RE.test(node || '');

  const read = useCallback((alive = () => true) => api(`/v1/consent?status=active&recipient=${encodeURIComponent(`node:${node}`)}`, { retries: 0 })
    .then((res) => { if (alive()) setStatus((s) => (s === 'allowed' || s === 'declined' ? s : ((res?.data?.consents || []).some((c) => isActConsent(c, node)) ? 'already' : 'ready'))); })
    .catch((err) => { swallowed('act-allow: load', err); if (alive()) setStatus('ready'); }), [node]);

  useEffect(() => {
    if (!session) { setStatus('signin'); return undefined; }
    if (!valid) { setStatus('gone'); return undefined; }
    let live = true;
    read(() => live);
    return () => { live = false; };
  }, [session, valid, read]);

  const allow = useCallback(async () => {
    setBusy(true); setFailed('');
    try {
      await api('/v1/consent', { method: 'POST', body: JSON.stringify({ data_pattern: '_act', recipient: `node:${node}`, scope: 'auth', purpose: 'federation_act' }) });
      setStatus('allowed');
    } catch (err) {
      swallowed('act-allow: allow', err);
      setFailed(t('actAllow.failed'));
    }
    setBusy(false);
  }, [node]);

  const tag = html`<${Mark} tone="coral">${t('actAllow.badge')}<//>`;
  const toAccess = html`<${Action} href="/v1/profile?tab=access">${t('actAllow.toAccess')}<//>`;
  const home = window.location.host;

  if (status === 'loading') return html`<${AskPage} message=${t('common.loading')} />`;
  if (status === 'signin') {
    return html`
      <${AskPage} tag=${tag} title=${t('actAllow.signInTitle')}
        doors=${html`<${Loud} onClick=${() => showLoginModal({})}>${t('actAllow.signIn')}<//>`}>
        <${Note} kind="lead">${t('actAllow.signInLead')}<//>
      <//>`;
  }
  if (status === 'gone') {
    return html`
      <${AskPage} tag=${tag} title=${t('actAllow.goneTitle')} doors=${toAccess}>
        <${Note} kind="lead">${t('actAllow.gone')}<//>
      <//>`;
  }
  const title = t('actAllow.title', { node });
  const what = html`
    <${Box} tone="dim">
      <${Note} kind="lead">${t('actAllow.what', { node, home })}<//>
      <${Note} kind="lead">${t('actAllow.decides', { node })}<//>
    <//>`;
  if (status === 'allowed' || status === 'declined' || status === 'already') {
    const key = status === 'allowed' ? 'actAllow.done' : status === 'declined' ? 'actAllow.declined' : 'actAllow.already';
    // An answered question is said as what holds now, not asked again.
    const answered = t(status === 'declined' ? 'actAllow.titleDeclined' : 'actAllow.titleAllowed', { node });
    return html`
      <${AskPage} title=${answered} doors=${toAccess}>
        ${what}
        <${Note} kind="lead">${t(key)}<//>
      <//>`;
  }
  return html`
    <${AskPage} tag=${tag} title=${title}
      doors=${html`
        <${Action} onClick=${() => setStatus('declined')} disabled=${busy}>${t('actAllow.deny')}<//>
        <${Loud} onClick=${allow} disabled=${busy}>${t('actAllow.allow')}<//>`}>
      ${what}
      <${Note}>${t('actAllow.lead', { node })}<//>
      ${failed ? html`<${Note} kind="message" error>${failed}<//>` : null}
    <//>`;
}
