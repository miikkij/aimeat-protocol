/**
 * @file public/views/home/visitor.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home of a visitor: a person of another server who signed in here through their
 *   own AIMEAT and holds the visitor session (role `federated`, at most one hour), not an account of
 *   this server. The owner's home reads owner-only endpoints, so a visitor got their refusals and the
 *   line "Your home could not be loaded"; this page says instead where the visitor is, who they are,
 *   what they can open here, how a member account would let them work in a team, and the way back to
 *   their own home. It fetches nothing: everything it says is in the session.
 * @structure VisitorHome({ session })
 * @usage if (session.federated) return html`<${VisitorHome} session=${session} />`;   // views/home/index.js
 * @version-history
 *   v1.0.1 — 2026-12-13 — The home address is checked without URL.canParse, which Safari 15.4 lacks.
 *   v1.0.0 — 2026-12-13 — Initial (incident: a visitor from another node lands on /v1/home and sees
 *     "Your home could not be loaded").
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { PageFrame } from '/components/PageFrame.js';
import { PageIntro } from '/components/PageIntro.js';
import { ActionRow } from '/components/ActionRow.js';
import { Loud } from '/components/Action.js';
import { Hint } from '/components/Hint.js';

const tr = (key, fallback, vars) => {
  const v = t(key, vars);
  if (v && v !== key) return v;
  return Object.entries(vars || {}).reduce((s, [k, val]) => s.replaceAll(`{${k}}`, String(val)), fallback);
};

/** Only an address of the web, never a script or another scheme, for the way back home. */
function safeHomeUrl(value) {
  const text = String(value || '');
  if (!/^https?:\/\/\S+$/i.test(text)) return '';
  try {
    return new URL(text).toString();
  } catch (err) {
    // An address the session holds that no browser can read: no way home is drawn.
    swallowed('visitor home: home address', err);
    return '';
  }
}

/** @param {{ session: { ghii?: string, homeNode?: string, homeUrl?: string } }} props */
export function VisitorHome({ session }) {
  const here = location.host;
  const homeNode = session.homeNode || '';
  const homeUrl = safeHomeUrl(session.homeUrl);
  const vars = { node: here, homeNode, ghii: session.ghii || '' };
  return html`
    <${PageFrame}>
      <${PageIntro}
        title=${tr('home.visitor.title', 'You are visiting {node}', vars)}
        sub=${tr('home.visitor.sub', 'You signed in through your own AIMEAT, {homeNode}, as {ghii}. Your home stays there. Here you see what the people of this server share with you.', vars)} />
      <${Hint}>${tr('home.visitor.links', 'Open a link that somebody here sent you: a shared page, workspace or app opens for you.')}<//>
      <${Hint}>${tr('home.visitor.member', 'To work in a team on this server, ask whoever runs this server for a member account. With one you have an account of your own here, and you sign in the same way as now.')}<//>
      ${homeUrl ? html`
        <${ActionRow}>
          <${Loud} onClick=${() => { location.href = homeUrl; }}>
            ${tr('home.visitor.goHome', 'Go to your home')}
          <//>
        <//>` : null}
    <//>`;
}

export default VisitorHome;
