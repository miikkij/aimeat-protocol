/**
 * @file public/views/support.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Support page the header bar's Support item opens: a short form, a subject and a
 *   message. On a node with a support server (services/federation/support-upstream.ts) it sends to
 *   support@operators, which the node routes to that server, and says the answer comes to Messages.
 *   On a node with only a contact (site.contacts) it opens the person's own email with the message
 *   ready. On a node that is its own support node it sends to support@operators too, which then
 *   reaches its own operators. GET /v1/site/header-nav says which (`support`: upstream, local, mail
 *   or null; null also when the operator switched Support off).
 *
 *   A subject in the address (?subject=) fills the field: the chat's link to support opens this page
 *   with one.
 * @structure Support (default export) · mailHref(subject, body)
 * @usage '/v1/support': () => import('/views/support.js') in spa.html ROUTES
 * @version-history
 *   v1.1.0 — 2026-12-23 — A message whose support server does not answer now says that it waits, and until when.
 *   v1.0.0 — 2026-12-11 — Initial (wish-myyty-paikka-k-ynnistyy-tukiyhteys-valmiina-ja-yl-palkissa-o).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { dateTime } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import { siteContacts } from '/js/site.js';
import { showLoginModal } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { AskPage } from '/components/AskPage.js';
import { Loud } from '/components/Action.js';
import { Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';
import { TextField, TextArea } from '/components/TextField.js';

const html = htm.bind(h);

/** mailto: for the first contact with an email address, with the subject and the message in it. */
function mailHref(subject, body) {
  const first = siteContacts().find((c) => c && c.email);
  if (!first) return '';
  const parts = [];
  if (subject) parts.push(`subject=${encodeURIComponent(subject)}`);
  if (body) parts.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${first.email}${parts.length ? `?${parts.join('&')}` : ''}`;
}

export default function Support() {
  const session = useSession();
  const [kind, setKind] = useState(undefined);   // 'upstream' | 'mail' | null, once read
  const [subject, setSubject] = useState(() => new URLSearchParams(window.location.search).get('subject') || '');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [waitsUntil, setWaitsUntil] = useState('');

  useEffect(() => {
    let off = false;
    apiGet('/v1/site/header-nav')
      .then((d) => { if (!off) setKind(d?.ok ? (d.data?.support || null) : null); })
      .catch((e) => { swallowed('support: header-nav', e); if (!off) setKind(null); });
    return () => { off = true; };
  }, []);

  const tag = html`<${Label}>${t('support.tag')}<//>`;
  if (!session) {
    return html`<${AskPage} tag=${tag} title=${t('support.title')}
      doors=${html`<${Loud} control onClick=${() => showLoginModal({})}>${t('support.signIn')}<//>`}>
      <${Note} kind="lead">${t('support.signInLead')}<//>
    <//>`;
  }
  if (kind === undefined) return html`<${AskPage} message=${t('support.loading')} />`;
  if (!kind) {
    return html`<${AskPage} tag=${tag} title=${t('support.title')}>
      <${Note} kind="lead">${t('support.none')}<//>
    <//>`;
  }
  if (sent) {
    return html`<${AskPage} tag=${tag} title=${waitsUntil ? t('support.waitsTitle') : t('support.sentTitle')}
      doors=${html`<${Loud} control href="/v1/profile?tab=messages">${t('support.openMessages')}<//>`}>
      <${Note} kind="lead">${waitsUntil ? t('support.waitsLead', { until: dateTime(waitsUntil, { dateStyle: 'medium', timeStyle: 'short' }) }) : t('support.sentLead')}<//>
    <//>`;
  }

  const ready = !!(subject.trim() && body.trim());
  const send = async () => {
    setBusy(true); setError('');
    try {
      const r = await apiPost('/v1/messages', { to: 'support@operators', subject: subject.trim(), body: body.trim() });
      if (r && r.ok === false) throw new Error(r.error?.message || t('support.failed'));
      // The support server is away: the message waits, and the answer names the last moment it is sent.
      setWaitsUntil(r?.data?.waits_until || '');
      setSent(true);
    } catch (e) {
      swallowed('support: send', e);
      setError(e?.message || t('support.failed'));
    } finally { setBusy(false); }
  };
  const openMail = () => { window.location.href = mailHref(subject.trim(), body.trim()); };
  // upstream and local both send to support@operators: the node routes it to the support node, or
  // to its own operators when it is its own support node.
  const sends = kind === 'upstream' || kind === 'local';
  const doors = sends
    ? html`<${Loud} control disabled=${busy || !ready} onClick=${send}>${busy ? t('support.sending') : t('support.send')}<//>`
    : html`<${Loud} control disabled=${!ready} onClick=${openMail}>${t('support.openMail')}<//>`;

  return html`
    <${AskPage} tag=${tag} title=${t('support.title')} doors=${doors}>
      <${Stack} gap="medium">
        <${Note} kind="lead">${sends ? t('support.leadUpstream') : t('support.leadMail')}<//>
        <${TextField} label=${t('support.subject')} value=${subject} onInput=${setSubject} disabled=${busy} />
        <${TextArea} label=${t('support.message')} rows=${6} value=${body} onInput=${setBody} disabled=${busy} />
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      <//>
    <//>`;
}
