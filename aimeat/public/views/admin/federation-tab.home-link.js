/**
 * @file federation-tab.home-link.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Federation page's box for this AIMEAT as a person's home computer: which AIMEAT on
 *   the internet it joined, or waits to join, and whether the connection is open. While it waits, the box
 *   has the button to the page where the person allows this computer. It reads `home_link` of the page's
 *   one read (GET /v1/admin/federation/overview) and leaves with DELETE /v1/home-link. The join itself
 *   starts from the form "Join a server" (federation-tab.join.js) at the tier `home`.
 * @structure HomeLinkBox({ link, busy, onLeave })
 * @usage html`<${HomeLinkBox} link=${overview.home_link} busy=${busy} onLeave=${onLeaveHome} />`
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { dt } from '/js/format.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { SettingBox } from '/components/Box.js';
import { Space } from '/components/Layout.js';
import { Note } from '/components/Note.js';

const html = htm.bind(h);
const S = (key, params) => t('admin.fed.homeLink.' + key, params);

/** The first sentence: what the link is now. */
function standing(link) {
  const vars = { url: link.url, account: link.account || '' };
  if (link.state === 'waiting') return S('waiting', vars);
  if (link.state === 'ended') return S('ended.' + link.ended_why, vars);
  return S(link.connected ? 'connected' : 'joined', vars);
}

export function HomeLinkBox({ link, busy, onLeave }) {
  if (!link || link.state === 'none') return null;
  return html`
    <${Space} above="large">
      <${SettingBox} label=${S('label')}>
        <${Note} kind="lead">${standing(link)}<//>
        ${link.problem ? html`<${Note}>${S('problem.' + link.problem, { url: link.url })}<//>` : null}
        ${link.state === 'waiting' ? html`
          <${Note}>${S('waitingHow', { time: dt(link.expires_at) })}<//>
          <${Space} above="medium"><${Actions}>
            <${Loud} control href=${link.approve_url} newTab>${S('allow')}<//>
            <${Action} small soft disabled=${busy} onClick=${onLeave}>${S('stop')}<//>
          <//><//>` : null}
        ${link.state === 'joined' ? html`
          <${Note}>${S('joinedHow', { url: link.url })}<//>
          <${Space} above="medium"><${Actions}><${Action} small tone="danger" disabled=${busy} onClick=${onLeave}>${S('leave')}<//><//><//>` : null}
      <//>
    <//>`;
}
