/**
 * @file agent-allow.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner allows what their agent asked for, at /v1/allow?agent=<name>&need=<words>.
 *   The agent hands this address to its person when it lacks a permission (services/permission-ask.ts),
 *   the bell notice links here, and so does the email. One question in the person's language, what the
 *   agent wants to do in plain sentences, and Allow and Don't allow. No permission word is shown.
 *
 *   Allow is POST /v1/agents/:name/allow, which adds and never replaces; Don't allow is
 *   POST /v1/agents/:name/refusals/decline, the agent card's decline. A word one press may not give
 *   (outside every wildcard, or powerful) sends the person to the agent's own page instead.
 * @structure default export AgentAllow() — signed out: sign in; gone; ready: the question; done
 * @usage routed at /v1/allow?agent=<name>&need=<words> by spa.html (and a spaRoute in routes/portal.ts)
 * @version-history
 *   v1.4.1 — 2026-12-25 — The page opens the live stream itself: without it no live event reached it
 *     (security review portion 54).
 *   v1.4.0 — 2026-12-13 — /v1/allow?act_node=<node> asks the other question: may the home server act for
 *     the person on another server (./agent-allow-node.js, federation phase 3).
 *   v1.3.0 — 2026-12-13 — Saving under the person's name (memory:write-as-owner) and saying how a text
 *     was made (provenance:write) are described with the MCP consent page's sentences (consent.asYou.*),
 *     now that a refusal of either hands this page (wish-yhden-painalluksen-lupalinkki-oikeuksille-provenance-write-j).
 *   v1.2.0 — 2026-10-25 — A question already answered no (here, in the bell or on the agent's card)
 *     shows that answer with its date and the agent's page, and no buttons; the page reads the question
 *     again on the live `agents` and `notifications` events (secaudit2026oct22, the developer's review).
 *   v1.1.0 — 2026-10-19 — The square beside the agent's name shows the agent's own picture (components/AgentAvatar.js leadProps) when it has set one; otherwise its first letter, as before.
 *   v1.0.0 — 2026-10-17 — Initial (wish-puuttuva-lupa-ai-neuvoo-ihmist-yhdell-salli-painikkeella-eik).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { api } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { showLoginModal, getSession } from '/js/services/auth.js';
import { useSession } from '/js/use-session.js';
import { scopeSentence, asYouLines } from '/js/consent-vocab.js';
import { AskPage } from '/components/AskPage.js';
import { Action, Loud } from '/components/Action.js';
import { Box } from '/components/Box.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { leadProps } from '/components/AgentAvatar.js';
import { relayLiveUpdates, onLiveUpdate } from '/lib/live-updates.js';
import { date as fmtDate, time as fmtTime } from '/js/format.js';
import ActNodeAllow from './agent-allow-node.js';

const html = htm.bind(h);

export default function AgentAllow() {
  const q = new URLSearchParams(window.location.search);
  // The other kind of question this address asks: may the home server act for the person on another
  // server (./agent-allow-node.js).
  const actNode = q.get('act_node');
  if (actNode !== null) return html`<${ActNodeAllow} node=${actNode} />`;
  return html`<${AgentAllowQuestion} />`;
}

function AgentAllowQuestion() {
  const q = new URLSearchParams(window.location.search);
  const agentName = q.get('agent') || '';
  const need = q.get('need') || '';
  const session = useSession();
  const [view, setView] = useState({ status: 'loading', data: null });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');

  // Read the question; a decision given anywhere else (the bell, the agent's card) arrives as a live
  // event and the page reads it again, so it never offers buttons for a question already answered.
  const read = useCallback((alive = () => true) => api(`/v1/agents/${encodeURIComponent(agentName)}/allow?need=${encodeURIComponent(need)}`, { retries: 0 })
    .then((res) => { if (alive()) setView((v) => (v.status === 'allowed' || v.status === 'declined' ? v : { status: 'ready', data: res?.data || null })); })
    .catch((err) => { swallowed('agent-allow: load', err); if (alive()) setView({ status: 'gone', data: null }); }), [agentName, need]);
  // This page is a route of its own, so it opens the live stream itself (the profile shell does it for its tabs).
  useEffect(() => (session ? relayLiveUpdates(() => getSession()?.jwt) : undefined), [session]);
  useEffect(() => {
    if (!session) { setView({ status: 'signin', data: null }); return undefined; }
    if (!agentName || !need) { setView({ status: 'gone', data: null }); return undefined; }
    let live = true;
    read(() => live);
    const off = onLiveUpdate(['agents', 'notifications'], () => read(() => live));
    return () => { live = false; off(); };
  }, [agentName, need, session, read]);

  const answer = useCallback(async (allow) => {
    const words = (view.data?.words || []).filter((w) => !w.held).map((w) => w.scope);
    setBusy(true); setFailed('');
    try {
      if (allow) {
        await api(`/v1/agents/${encodeURIComponent(agentName)}/allow`, { method: 'POST', body: JSON.stringify({ scopes: words }) });
      } else {
        await api(`/v1/agents/${encodeURIComponent(agentName)}/refusals/decline`, { method: 'POST', body: JSON.stringify({ needed: words }) });
      }
      setView((v) => ({ ...v, status: allow ? 'allowed' : 'declined' }));
    } catch (err) {
      swallowed('agent-allow: answer', err);
      setFailed(t('agentAllow.failed'));
    }
    setBusy(false);
  }, [agentName, view.data]);

  const tag = html`<${Mark} tone="coral">${t('agentAllow.badge')}<//>`;
  const toAgents = html`<${Action} href="/v1/profile?tab=agents">${t('agentAllow.toAgents')}<//>`;

  if (view.status === 'loading') return html`<${AskPage} message=${t('common.loading')} />`;
  if (view.status === 'signin') {
    return html`
      <${AskPage} tag=${tag} title=${t('agentAllow.signInTitle')}
        doors=${html`<${Loud} onClick=${() => showLoginModal({})}>${t('agentAllow.signIn')}<//>`}>
        <${Note} kind="lead">${t('agentAllow.signInLead')}<//>
      <//>`;
  }
  if (view.status === 'gone' || !view.data) {
    return html`
      <${AskPage} tag=${tag} title=${t('agentAllow.goneTitle')} doors=${toAgents}>
        <${Note} kind="lead">${t('agentAllow.gone')}<//>
      <//>`;
  }

  const d = view.data;
  const name = d.agent?.display_name || d.agent?.name || agentName;
  // AskPage's `who` takes `picture` (an <img>) or `text`; leadProps decides which from the agent's avatar.
  const mark = leadProps(d.agent, (name[0] || 'A').toUpperCase());
  const who = { name, meta: d.agent?.gaii || '', ...(mark.picture ? { picture: mark.picture } : { text: mark.text }) };
  const title = t('agentAllow.title', { agent: name });
  const open = (d.words || []).filter((w) => !w.held);
  // Saving under the person's name and saying how a text was made read as the MCP consent page says
  // them (consent-vocab.js asYouLines); every other word as the agent editor says it.
  const sentenceFor = (scope) => asYouLines([scope], t)[0] || scopeSentence(scope, t);
  const sentences = html`
    <${Box} tone="dim">
      ${(d.words || []).map((w) => html`<${Note} key=${w.scope} kind="lead">${sentenceFor(w.scope)}<//>`)}
    <//>`;

  if (view.status === 'allowed' || view.status === 'declined') {
    return html`
      <${AskPage} who=${who} tag=${tag} title=${title} doors=${toAgents}>
        ${sentences}
        <${Note} kind="lead">${t(view.status === 'allowed' ? 'agentAllow.done' : 'agentAllow.declined')}<//>
      <//>`;
  }
  // Every word still open was answered no, here or elsewhere: say so, with when, and where to change it.
  const declined = open.length > 0 && open.every((w) => w.declined_at) ? open.map((w) => w.declined_at).sort().pop() : null;
  if (declined) {
    return html`
      <${AskPage} who=${who} tag=${tag} title=${title}
        doors=${html`<${Action} href=${d.agent_page}>${t('agentAllow.changeOnAgentPage')}<//>`}>
        ${sentences}
        <${Note} kind="lead">${t('agentAllow.declinedOn', { date: fmtDate(declined), time: fmtTime(declined, { hour: '2-digit', minute: '2-digit' }) })}<//>
      <//>`;
  }
  if (open.length === 0) {
    return html`
      <${AskPage} who=${who} tag=${tag} title=${title} doors=${toAgents}>
        ${sentences}
        <${Note} kind="lead">${t('agentAllow.already')}<//>
      <//>`;
  }
  if (open.some((w) => !w.one_press)) {
    return html`
      <${AskPage} who=${who} tag=${tag} title=${title}
        doors=${html`<${Loud} href=${d.agent_page}>${t('agentAllow.openAgentPage')}<//>`}>
        ${sentences}
        <${Note} kind="lead">${t('agentAllow.agentPage')}<//>
      <//>`;
  }
  return html`
    <${AskPage} who=${who} tag=${tag} title=${title}
      doors=${html`
        <${Action} onClick=${() => answer(false)} disabled=${busy}>${t('agentAllow.deny')}<//>
        <${Loud} onClick=${() => answer(true)} disabled=${busy}>${t('agentAllow.allow')}<//>`}>
      ${sentences}
      <${Note}>${t('agentAllow.lead')}<//>
      ${failed ? html`<${Note} kind="message" error>${failed}<//>` : null}
    <//>`;
}
