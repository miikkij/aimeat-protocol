/**
 * @file federation-tab.home-link.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Federation page's box for this AIMEAT as a person's home computer: which AIMEAT on
 *   the internet it joined, or waits to join, and whether the connection is open. While it waits, the box
 *   has the button to the page where the person allows this computer. It reads `home_link` of the page's
 *   one read (GET /v1/admin/federation/overview) and leaves with DELETE /v1/home-link. The join itself
 *   starts from the form "Join a server" (federation-tab.join.js) at the tier `home`.
 *   Under it, once joined, the box that connects the operator's own account to their account there.
 * @structure HomeLinkBox({ link, busy, onLeave, onConnect, onEnd })
 * @usage html`<${HomeLinkBox} link=${overview.home_link} busy=${busy} onLeave=${onLeaveHome} />`
 * @version-history
 *   2026-12-24 — The box that connects the operator's own account (home_link.account_link).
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

/** The operator's own account here, connected to their account at the joined AIMEAT. */
function AccountBox({ link, busy, onConnect, onEnd }) {
  const a = link.account_link || { state: 'none' };
  const vars = { url: link.url, account: a.account || link.account || '', ghii: a.ghii || '' };
  const connect = html`
    ${link.connected ? null : html`<${Note}>${S('account.needsConnection', vars)}<//>`}
    <${Space} above="medium"><${Actions}><${Loud} control disabled=${busy || !link.connected} onClick=${onConnect}>${S('account.connect')}<//><//><//>`;
  const why = a.state === 'expired' ? S('account.expired') : a.state === 'ended' ? S('account.ended.' + a.ended_why, vars) : null;
  return html`
    <${SettingBox} label=${S('account.label', vars)}>
      ${a.state === 'waiting' ? html`
        <${Note} kind="lead">${S('account.waiting', vars)}<//>
        <${Note}>${S('account.waitingHow', { ...vars, time: dt(a.expires_at) })}<//>
        <${Space} above="medium"><${Actions}>
          <${Loud} control href=${a.approve_url} newTab>${S('account.allow')}<//>
          <${Action} small soft disabled=${busy} onClick=${onEnd}>${S('account.stop')}<//>
        <//><//>` : null}
      ${a.state === 'linked' ? html`
        <${Note} kind="lead">${S('account.linked', vars)}<//>
        <${Note}>${S('account.can')}<//>
        <ul>
          <li>${S('account.canRead')}</li>
          ${a.rights?.write ? html`<li>${S('account.canWrite')}</li>` : null}
          ${a.rights?.notes ? html`<li>${S('account.canNotes')}</li>` : null}
          ${a.rights?.messages ? html`<li>${S('account.canMessages')}</li>` : null}
        </ul>
        <${Note}>${S('account.change', vars)}<//>
        <${Space} above="medium"><${Actions}><${Action} small tone="danger" disabled=${busy} onClick=${onEnd}>${S('account.end')}<//><//><//>` : null}
      ${a.state === 'waiting' || a.state === 'linked' ? null : html`
        ${why ? html`<${Note}>${why}<//>` : null}
        <${Note} kind="lead">${S('account.none', vars)}<//>
        ${connect}`}
    <//>`;
}

export function HomeLinkBox({ link, busy, onLeave, onConnect, onEnd }) {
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
      ${link.state === 'joined' ? html`<${AccountBox} link=${link} busy=${busy} onConnect=${onConnect} onEnd=${onEnd} />` : null}
    <//>`;
}
