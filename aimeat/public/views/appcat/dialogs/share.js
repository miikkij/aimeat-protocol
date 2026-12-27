/**
 * @file public/views/appcat/dialogs/share.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Share dialog of the new view: who can open the app now, its link to copy, and an
 *   invitation to one person. It shares the app; copying its source code or its prompt is another
 *   action, under Maintenance on the app's own page.
 *
 *   Who has access is said first (access-words.js), because the link opens only for them. The owner
 *   changes it here with the choice the Manage section has (sections/manage.js OpenTo): the sentence
 *   follows the listing, so it says the new state only after the server has saved it.
 *
 *   The invitation is the app's own member invitation (POST /v1/apps/:owner/:filename/members with an
 *   email address). It makes the person a member of the app; it does not widen who may open it. So an
 *   app that only the members of a shared place can open gets a link to that place instead, where the
 *   person is invited, and the access code is shown to be copied where one is asked.
 *
 *   Somebody else's app has the sentence and the link: only its owner invites and changes access.
 * @structure ShareDialog({ app, close }) (default) · Invite({ row }) · Access({ row, own, places })
 * @usage openDialog('share', { app: row })   // a listing row of GET /v1/apps
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view; Jouni, 2026-12-26).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { Action, Actions, Loud } from '/components/Action.js';
import { Code } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Stack } from '/components/Layout.js';
import { TextField } from '/components/TextField.js';
import { apiPost } from '/js/api.js';
import { refusalMessage } from '/js/refusal-words.js';
import { swallowed } from '/js/swallowed.js';
import { x } from '/views/appcat/i18n.js';
import { appName, openToPlace } from '/views/appcat/model.js';
import { appRef, isOwn, reloadCatalog, useCatalog } from '/views/appcat/store.js';
import { Dialog } from '/views/appcat/dialogs/host.js';
import { appUrl } from '/views/appcat/dialogs/app-io.js';
import { Status } from '/views/appcat/dialogs/parts.js';
import { patchApp } from '/views/appcat/sections/app-write.js';
import { OpenTo } from '/views/appcat/sections/manage.js';
import { accessText, placeName, usePlaces } from '../access-words.js';

const html = htm.bind(h);

/** The app's address, which a browser opens as the app. */
const linkOf = (row) => location.origin + appUrl(row.owner, row.filename);

/** Who can open the app now, and for the owner the way to change it. */
function Access({ row, own, places }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const set = async (value) => {
    setBusy(true);
    setStatus(null);
    try {
      await patchApp(row.filename, { open_to: value });
      await reloadCatalog();
      setStatus({ text: x('focus.share.saved'), tone: 'ok' });
    } catch (err) {
      setStatus({ text: refusalMessage(err), tone: 'err' });
    }
    setBusy(false);
  };
  return html`<${Stack} gap="small">
    <${Note} kind="lead">${accessText(row, places)}<//>
    ${own ? html`<div><${Action} small expanded=${open} onClick=${() => setOpen(!open)}>${x('focus.share.change')}<//></div>` : null}
    ${own && open ? html`<${OpenTo} d=${{ ref: appRef(row) }} raw=${row.open_to} busy=${busy} onSet=${set} quiet />` : null}
    <${Status} status=${status} />
  <//>`;
}

/** Invite one person by email. The answer says which of three things happened, and the line says it. */
function Invite({ row }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);
  const [link, setLink] = useState('');
  const send = async () => {
    const to = email.trim();
    if (!to || busy) return;
    setBusy(true);
    setStatus(null);
    setLink('');
    try {
      const data = (await apiPost(appUrl(row.owner, row.filename, 'members'), { email: to, role: 'member' }))?.data || {};
      if (data.member) setStatus({ text: x('focus.share.member', { email: to }), tone: 'ok' });
      else if (data.emailSent) setStatus({ text: x('focus.share.sent', { email: to }), tone: 'ok' });
      else {
        setLink(data.acceptUrl || '');
        setStatus({ text: x(data.acceptUrl ? 'focus.share.notSentLink' : 'focus.share.notSent'), tone: 'refused' });
      }
      setEmail('');
    } catch (err) {
      swallowed('appcat: an invitation from the share dialog', err);
      setStatus({ text: x('members.failed', { why: refusalMessage(err) }), tone: 'err' });
    }
    setBusy(false);
  };
  return html`<${Stack} gap="small">
    <${TextField} label=${x('focus.share.invite')} type="email" noManager value=${email} onInput=${setEmail} onEnter=${send}
      actions=${html`<${Action} control disabled=${busy || !email.trim()} onClick=${send}>${x('members.invite')}<//>`} />
    <${Note} kind="hint">${x('focus.share.inviteHint')}<//>
    <${Status} status=${status} />
    ${link ? html`<${Code} block>${link}<//>
      <div><${Action} copy=${link}>${x('focus.share.copyInvite')}<//></div>` : null}
  <//>`;
}

export default function ShareDialog({ app, close }) {
  const cat = useCatalog();
  // The row as the listing has it now, so a change made here is read back before it is said.
  const row = cat.all.find((r) => appRef(r) === appRef(app)) || app;
  const own = isOwn(row);
  const place = openToPlace(row);
  const places = usePlaces(!!place);
  const link = linkOf(row);
  return html`<${Dialog} title=${x('focus.share.title', { name: appName(row) })} size="md"
      footer=${html`<${Action} onClick=${close}>${x('common.close')}<//>`}>
    <${Stack} gap="large">
      <${Access} row=${row} own=${own} places=${places} />
      <${Stack} gap="small">
        <${Code} block>${link}<//>
        <${Actions}>
          <${Loud} control copy=${link}>${x('focus.share.copyLink')}<//>
          ${own && row.access_code ? html`<${Action} control copy=${row.access_code}>${x('focus.share.copyCode')}<//>` : null}
        <//>
      <//>
      ${!own ? null : place
        ? html`<${Stack} gap="small">
            <${Note} kind="hint">${x('focus.share.placeHint')}<//>
            <div><${Action} href=${'/v1/profile?tab=organisms&org=' + encodeURIComponent(place)}>${placeName(row, places) ? x('focus.share.placeOpen', { place: placeName(row, places) }) : x('focus.share.placeOpenAny')}<//></div>
          <//>`
        : html`<${Invite} row=${row} />`}
    <//>
  <//>`;
}
