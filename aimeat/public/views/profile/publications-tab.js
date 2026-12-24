/**
 * @file publications-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings & Controls · Publications to partners (federation phase E): what the person
 *   publishes to partner companies with a signed use-right credential, the feedback those partners
 *   sent back, and the publications the person follows on other servers. The chat path comes first
 *   (aimeat_publication, aimeat_publication_follow); the page shows what happened and holds the two
 *   controls a screen is for: a feedback item's status, and pulling a followed publication now.
 *   The routes are routes/federation-peer/publications.ts. The page explains itself the designed way
 *   (.claude/rules/page-guidance.md): PageStart "publications" and the title's question mark
 *   concept.publication.
 * @structure default export PublicationsTab
 * @version-history
 *   v1.1.0 — 2026-12-23 — A followed publication whose publisher's account was deleted says that it has ended, and has
 *     no button for its changes (security review portion 47).
 *   v1.0.0 — 2026-12-17 — Initial (federation phase E).
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { onLiveUpdate } from '/lib/live-updates.js';
import { t } from '/js/i18n.js';
import { api } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { LoadingLine } from './shared.js';
import { PageSection } from '/components/PageSection.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Mark } from '/components/Mark.js';
import { Action } from '/components/Action.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { PageStart } from '/components/PageStart.js';

const html = htm.bind(h);
const P = (key, vars) => t('profile.publications.' + key, vars);
const OPEN = new Set(['new', 'read', 'working']);
const TARGET = ['version', 'section', 'lang', 'region', 'device'];
const STATUS_TONE = { new: 'notice', read: undefined, working: undefined, fixed: 'fine', declined: 'off', duplicate: 'off' };

export default function PublicationsTab() {
  const [pubs, setPubs] = useState(null);
  const [feedback, setFeedback] = useState({});
  const [following, setFollowing] = useState(null);
  const [busy, setBusy] = useState('');

  async function loadData() {
    try {
      const list = (await api('/v1/publications'))?.data?.publications || [];
      setPubs(list);
      const pairs = await Promise.all(list.map(async (p) => [p.id, (await api('/v1/publications/' + encodeURIComponent(p.id) + '/feedback'))?.data?.items || []]));
      setFeedback(Object.fromEntries(pairs));
    } catch (err) { swallowed('publications-tab: own', err); setPubs([]); }
    try {
      setFollowing((await api('/v1/publications/following'))?.data?.following || []);
    } catch (err) { swallowed('publications-tab: following', err); setFollowing([]); }
  }

  useEffect(() => { loadData(); }, []);
  const loadRef = useRef(loadData);
  loadRef.current = loadData;
  useEffect(() => onLiveUpdate(['publications'], () => loadRef.current()), []);

  async function answer(pub, item, body) {
    setBusy(item.id);
    try {
      await api('/v1/publications/' + encodeURIComponent(pub) + '/feedback/' + encodeURIComponent(item.id), { method: 'PATCH', body: JSON.stringify(body) });
      await loadData();
    } catch (err) { swallowed('publications-tab: status', err); }
    setBusy('');
  }

  async function pull(f) {
    setBusy(f.publisher + '/' + f.publication);
    try {
      await api('/v1/publications/following/' + encodeURIComponent(f.publisher) + '/' + encodeURIComponent(f.publication) + '/pull', { method: 'POST' });
      await loadData();
    } catch (err) { swallowed('publications-tab: pull', err); }
    setBusy('');
  }

  const start = html`<${PageStart} id="publications" />`;
  const own = pubs || [];
  const items = own.flatMap((p) => (feedback[p.id] || []).map((it) => ({ pub: p.id, title: p.title, it })));
  const open = items.filter(({ it }) => OPEN.has(it.status)).length;
  const strip = !pubs ? html`<${FigureStrip} loading=${3} />` : html`<${FigureStrip} wrap hideZeros items=${[
    { key: 'pubs', n: own.length, label: P('stripPubs') },
    { key: 'creds', n: own.reduce((s, p) => s + (p.credentials_live || 0), 0), label: P('stripCredentials') },
    { key: 'open', n: open, tone: open ? 'notice' : undefined, label: P('stripOpen') },
  ]} />`;

  // A feedback item: what it is about and who sent it, its status, and the next status as doors.
  const feedbackRow = ({ pub, title, it }) => {
    const where = TARGET.filter((k) => it.target?.[k]).map((k) => P('t_' + k, { v: it.target[k] })).join(' · ');
    const from = it.holder_label ? P('from', { name: it.holder_label }) : P(it.via?.length ? 'fromReseller' : 'fromPartner');
    const ack = it.kind === 'safety' && !it.acknowledgedAt;
    const doors = it.status === 'new' || it.status === 'read' ? ['working', 'fixed', 'declined']
      : it.status === 'working' ? ['fixed', 'declined'] : [];
    return html`
      <${Row} key=${pub + '/' + it.id}>
        <${Name}>${it.text}<//>
        <${Desc}>${[title, P('kind_' + it.kind), where, from].filter(Boolean).join(' · ')}${it.known ? ' · ' + P('known', { title: it.known.title }) : ''}${it.reply ? ' · ' + P('replied', { text: it.reply }) : ''}<//>
        <${Doors}>
          ${it.acknowledgedAt ? html`<${Mark}>${P('acknowledged')}<//>` : null}
          <${Mark} kind="status" tone=${STATUS_TONE[it.status]}>${P('status_' + it.status)}<//>
          ${ack ? html`<${Action} small disabled=${busy === it.id} onClick=${() => answer(pub, it, { acknowledge: true })}>${P('acknowledge')}<//>` : null}
          ${doors.map((s) => html`<${Action} key=${s} small disabled=${busy === it.id} onClick=${() => answer(pub, it, { status: s })}>${P('to_' + s)}<//>`)}
        <//>
      <//>`;
  };

  return html`
    <${SettingsPage}
      crumb=${[t('nav.profile'), t('profile.landing.menuAccount'), t('profile.tabs.publications')]}
      title=${P('title')}
      help="concept.publication"
      desc=${P('desc')}
      start=${start}
      strip=${strip}>
      <${PageSection} id="pb-own" num="01" title=${P('own')} count=${pubs ? own.length : undefined} first>
        ${!pubs ? html`<${LoadingLine} text=${P('loading')} />` : html`
          <${List} cols="name-desc-doors" empty=${P('ownEmpty')}
            head=${own.length ? [P('colPublication'), P('colState'), ''] : null}>
            ${own.map((p) => html`
              <${Row} key=${p.id}>
                <${Name}>${p.title}<//>
                <${Desc}>${P('ownLine', { id: p.id, changes: p.head, credentials: p.credentials_live, open: p.feedback_open })}<//>
                <${Doors}>
                  ${p.narrowing ? html`<${Mark}>${P('narrowing')}<//>` : null}
                  ${p.feedback_route === 'chain' ? html`<${Mark}>${P('routeChain')}<//>` : null}
                <//>
              <//>`)}
          <//>`}
      <//>
      <${PageSection} id="pb-feedback" num="02" title=${P('feedback')} count=${pubs ? items.length : undefined}>
        ${!pubs ? html`<${LoadingLine} text=${P('loading')} />` : html`
          <${List} cols="name-desc-doors" empty=${P('feedbackEmpty')}
            head=${items.length ? [P('colFeedback'), P('colAbout'), P('colStatus')] : null}>
            ${items.map(feedbackRow)}
          <//>`}
      <//>
      <${PageSection} id="pb-following" num="03" title=${P('following')} count=${following ? following.length : undefined}>
        ${!following ? html`<${LoadingLine} text=${P('loading')} />` : html`
          <${List} cols="name-desc-doors" empty=${P('followingEmpty')}
            head=${following.length ? [P('colPublication'), P('colState'), ''] : null}>
            ${following.map((f) => html`
              <${Row} key=${f.publisher + '/' + f.publication}>
                <${Name}>${f.publication}<//>
                <${Desc}>${P('followLine', { publisher: f.publisher, head: f.head, kept: f.entries_kept })}${f.ended_at ? ' · ' + P('followEnded') : ''}<//>
                <${Doors}>
                  ${f.ended_at ? null : html`<${Action} small disabled=${busy === f.publisher + '/' + f.publication} onClick=${() => pull(f)}>${P('pull')}<//>`}
                <//>
              <//>`)}
          <//>`}
      <//>
    <//>`;
}
