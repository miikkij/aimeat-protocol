/**
 * @file federation-tab.peers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Sections 03 and 05 of the Federation page: the peers, and the nodes asking to join.
 *   The sections draw library components and pass them data; they write no class.
 *
 *   THE STATE COLUMN SAYS WHAT TO DO, not what the database calls it. `pending` and `approved` are
 *   two doors' words for the same thing — added, not switched on — and a peer with no verification
 *   key cannot be switched on at all, because nothing it sends could be checked. Both used to read
 *   as a status badge with a word from the schema in it.
 *
 *   BEHIND WHAT, AND BY HOW MUCH. The baseline is the newest version anywhere in the federation,
 *   this node included, so a peer can be behind the operator's own build. The page used to compare
 *   against the highest version among live peers alone.
 *
 *   THE TIER LADDER AND THE PER-PEER SWITCHES ARE NOT REBUILT. That control was written on
 *   2026-08-23 and corrected on 2026-09-03, it explains its own clamp, and the row's summary reads
 *   out of the same flags rather than replacing it: the summary is what a peer may do, the panel is
 *   where it is changed. → federation-peer-policy.js
 *
 *   A STUCK ROW IS MARKED WITH A RULE, NOT A FILL (main's admin-federation.css): a peer that cannot
 *   carry anything yet wears the List's warn rail at its start, on the same ground as every other row.
 * @structure
 *   - PeerTable (03) — one row per peer, with the policy cell kept as it was
 *   - AskingToJoin (05) — the pending requests, and the door to the history
 * @usage Imported by views/admin/federation-tab.js.
 * @version-history
 *   2026-12-24 — A home computer: how it arrived, and that it is off without that being a fault.
 *   2026-12-24 — Above the peers, how many messages to support still wait for a server that does not answer
 *     support here any more, or not now, and until when (Jouni, 2026-12-24).
 *   2026-12-23 — A request says what its approval does to a peer held under the same id, with both keys, and
 *     that the server was removed here before (security review portion 47).
 *   v2.2.0 — 2026-12-22 — "Join a server" first among the doors: asking another server to become a peer
 *     (federation-tab.join.js).
 *   v2.1.0 — 2026-10-01 — Under a peer's rung, how it arrived when no operator added it (a package
 *     sale and who asked, a seller, an install set), so the operator finds such a peer on the page.
 *   v2.0.0 — 2026-09-27 — Library components, no class: the peers, the requests and the history
 *     are Lists (each cell says its column on a narrow screen; the peers turn into one block each at
 *     1100px, as before), the state and the version keep their status colours as Tinted words, the
 *     empty lines are quiet notes, the requests stand in the settings box.
 *   2026-09-13 -- Compose the shared aside role and its documented cuts.
 *   v1.1.0 — 2026-09-13 — Compose section headings from the shared poster B1 shape.
 *   v1.0.0 — 2026-09-12 — Initial (the Federation page in the poster face).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { num, dt } from './shared.js';
import PeerPolicyCell, { TierLadderLegend } from './federation-peer-policy.js';
import { Section } from '/components/Section.js';
import { List, Row as ListRow, Name, Desc, Cell, When, Doors } from '/components/List.js';
import { Tinted } from '/components/Figure.js';
import { Action } from '/components/Action.js';
import { SettingBox } from '/components/Box.js';
import { Split, Space } from '/components/Layout.js';
import { Note } from '/components/Note.js';
import { Label } from '/components/Mark.js';

const S = (key, params) => t('admin.fed.' + key, params);

/** The capabilities a row summarises, in the order the ladder escalates them. */
const MAY = [
  ['allow_messaging', 'messaging'],
  ['share_catalogue', 'catalogue'],
  ['allow_broadcast', 'broadcast'],
  ['allow_settlement', 'settle'],
  ['replicate_memory', 'replicate'],
  ['allow_routing', 'relay'],
  ['allow_federated_auth', 'signin'],
];

/** The state words' tones: fine, needs a look, or bad. */
const TONE = { good: 'fine', wait: 'warn', bad: 'danger' };

/**
 * What this peer may do here, and what it may not, in one cell.
 *
 * Reading the SAME flags the policy panel writes: this is the summary, that is the control. A row
 * that only listed what was allowed could not be told apart from a row with nothing allowed.
 */
function MayDo({ peer }) {
  const may = MAY.filter(([f]) => peer[f] === true).map(([, w]) => S('peers.may_' + w));
  const mayNot = MAY.filter(([f]) => peer[f] !== true).map(([, w]) => S('peers.may_' + w));
  return html`
    <${Desc} sub=${mayNot.length ? S('peers.mayNot', { list: mayNot.join(', ') }) : undefined}>
      ${may.length ? may.join(' · ') : html`<${Tinted} tone="dim">${S('peers.mayNothing')}<//>`}
    <//>`;
}

/** The state word, chosen by what the operator would do about it rather than by the schema. */
function stateOf(p) {
  if (!p.public_key) return { word: S('peers.state_nokey'), why: S('peers.stateWhy_nokey'), tone: 'bad', stuck: true };
  if (p.status === 'pending' || p.status === 'approved') {
    return { word: S('peers.state_awaiting'), why: S('peers.stateWhy_awaiting'), tone: 'wait', stuck: true };
  }
  if (p.status === 'active') return { word: S('peers.state_active'), why: S('peers.stateWhy_active', { at: dt(p.added_at) }), tone: 'good' };
  if (p.status === 'degraded') return { word: S('peers.state_degraded'), why: S('peers.stateWhy_degraded'), tone: 'wait' };
  // A person's own computer is off every night: a state, not a fault.
  if (p.status === 'offline' && p.tier === 'home') return { word: S('peers.state_offline'), why: S('peers.stateWhy_offlineHome'), tone: '' };
  if (p.status === 'offline') return { word: S('peers.state_offline'), why: S('peers.stateWhy_offline'), tone: 'bad' };
  if (p.status === 'depeering') return { word: S('peers.state_leaving'), why: S('peers.stateWhy_leaving', { at: dt(p.depeer_grace_end) }), tone: 'bad' };
  if (p.status === 'suspended') return { word: S('peers.state_stopped'), why: p.tier === 'home' ? S('peers.stateWhy_stoppedHome') : null, tone: 'bad' };
  return { word: p.status || '—', why: null, tone: '' };
}

/**
 * How the peer arrived, when no operator added it: a package sale, a seller, an install set. Shown
 * under its rung, because the rung is what that arrival gave it. Nothing for a peer the operator or a
 * federation handshake added (GET /v1/federation/peers `origin`, services/peer-origin-view.ts).
 */
function arrivedBy(o) {
  if (!o || o.kind === 'operator_or_federation') return undefined;
  if (o.kind === 'inferred') return S('peers.origin_inferred');
  return S('peers.origin_' + String(o.source).replace(/-/g, '_'), { by: o.by });
}

/** A version, how far behind the newest it is (in the warn colour), or that it is the newest. */
function Version({ version, behind, newest }) {
  const same = !behind && version && newest && version === newest;
  return html`
    <${Cell} meta sub=${same ? S('peers.newest') : undefined}>
      ${version || '—'}
      ${behind ? html` <${Tinted} strong tone="warn">${S('peers.behind', { n: num(behind), of: newest })}<//>` : null}
    <//>`;
}

export function PeerTable({ peers, overview, onActivate, onPromote, onRemove, onEmergency, onPolicy, onAdd, onTest, onJoin }) {
  const newest = overview.newest_version;

  return html`
    <${Section} id="adm-fed-03" num="03" title=${S('peers.title')}
      doors=${html`
        <${Action} small onClick=${onJoin}>${t('admin.fed.joinOut.open')}<//>
        <${Action} small soft onClick=${onAdd}>${S('peers.add')}<//>
        <${Action} small soft onClick=${onTest}>${S('peers.test')}<//>`}>
      <${Note} kind="lead">${S('peers.lead')}<//>
      <${TierLadderLegend} />
      ${(overview.support?.support_waiting || []).map(w => html`
        <${Note} kind="state" tone="attention" key=${w.node_id}>${tn('admin.fed.peers.supportWaiting', w.messages, { node: w.node_id, when: dt(w.oldest_given_up_at) })}<//>`)}

      <${List} cols="name-state-kind-code-when-desc-edit-doors" labels empty=${S('peers.empty')}
        head=${[S('peers.colNode'), S('peers.colState'), S('peers.colRung'), S('peers.colVersion'),
          S('peers.colHeard'), S('peers.colMay'), S('peers.colChange'), '']}>
        ${peers.map(p => {
    const st = stateOf(p);
    return html`
          <${ListRow} key=${p.node_id} rail=${st.stuck ? 'warn' : undefined}>
            <${Name} asKey meta=${p.url || '—'}>${p.node_id}<//>
            <${Desc} sub=${st.why || undefined}>
              <${Tinted} strong tone=${TONE[st.tone]}>${st.word}<//>
            <//>
            <${Desc} sub=${arrivedBy(p.origin)}>${t('dashboard.fedTier_' + (p.tier || 'member')) || p.tier || 'member'}<//>
            <${Version} version=${p.software_version} behind=${p.versions_behind} newest=${newest} />
            <${When}>${dt(p.last_seen)}<//>
            <${MayDo} peer=${p} />
            <${Cell}><${PeerPolicyCell} peer=${p} onUpdate=${(field, value) => onPolicy(p.node_id, field, value)} /><//>
            <${Doors}>
              ${(p.status === 'pending' || p.status === 'approved') && p.public_key
      ? html`<${Action} small soft onClick=${() => onActivate(p.node_id)}>${S('peers.switchOn')}<//>`
      : null}
              ${p.tier === 'visiting'
      ? html`<${Action} small soft
                  title=${p.promotion_eligible ? S('peers.promoteReady') : S('peers.promoteNotYet', { why: (p.promotion_failing || []).join(', ') })}
                  onClick=${() => onPromote(p)}>${S('peers.promote')}<//>`
      : null}
              ${(p.status === 'active' || p.status === 'degraded')
      ? html`<${Action} small soft onClick=${() => onRemove(p.node_id)}>${S('peers.depeer')}<//>`
      : null}
              ${(p.status === 'active' || p.status === 'degraded' || p.status === 'offline' || p.status === 'depeering')
      ? html`<${Action} small tone="danger" onClick=${() => onEmergency(p.node_id)}>${S('peers.cutOff')}<//>`
      : null}
            <//>
          <//>`;
  })}
      <//>
      <${Note}>${S('peers.relayNote')}<//>
    <//>`;
}

/** A held peer this node works with, up or down: its own request updates the address and nothing else. */
const IN_USE = ['active', 'degraded', 'offline', 'unreachable'];

/**
 * What approving this request does beyond adding a peer, one line per fact: the peer held under the same
 * id, and a removal the operator made before. Empty for a server that is new here.
 */
function requestFacts(r) {
  const held = r.held_peer;
  const tier = t('dashboard.fedTier_' + (r.tier || 'member')) || r.tier;
  return [
    ...(r.replaces_held_peer ? [
      S('ask.heldOther'),
      S('ask.heldKey', { url: held.url || '—', key: held.public_key }),
      S('ask.askedKey', { url: r.target_url || r.from_node_url || '—', key: r.public_key || '—' }),
      S('ask.ifReplace'),
      S('ask.ifRefuse'),
    ] : []),
    ...(held && !r.replaces_held_peer && IN_USE.includes(held.status) ? [S('ask.heldSame')] : []),
    ...(held && !r.replaces_held_peer && ['depeering', 'suspended'].includes(held.status) ? [S('ask.heldStopped', { tier })] : []),
    ...(r.removed_before ? [S('ask.removed', { when: dt(r.removed_before) })] : []),
  ];
}

/**
 * Section 05: who is asking to join, and what approving actually does.
 *
 * A REQUEST HAS A DIRECTION and one table holds both. A row this node SENT — we asked somebody
 * else — was rendered here as an arrival with Approve and Refuse beside it, naming this node as
 * the asker. Nothing about it is waiting on the operator: it is waiting on them.
 */
export function AskingToJoin({ overview, historyOpen, onToggleHistory, history, onApprove, onReject, onDelete }) {
  const pending = overview.requests.pending;
  const sent = overview.requests.sent || [];

  return html`
    <${Section} id="adm-fed-05" num="05" title=${S('join.title')}
      doors=${html`<${Action} small soft expanded=${!!historyOpen} onClick=${onToggleHistory}>
        ${historyOpen ? S('join.hideHistory') : S('join.showHistory', { n: num(overview.requests.history) })}
      <//>`}>

      ${!pending.length
    ? html`<${Note} kind="quiet">${S('join.none')}<//>`
    : html`<${SettingBox} label=${S('join.label', { n: num(pending.length) })}>
        <${List} cols="name-doors">
          ${pending.map(r => html`
            <${ListRow} key=${r.id}>
              <${Name} asKey meta=${r.from_node_url || '—'}
                desc=${[r.message || S('join.noMessage'), S('join.asked', { when: dt(r.created_at), tier: t('dashboard.fedTier_' + (r.tier || 'member')) || r.tier }), ...requestFacts(r)]}>
                ${r.from_node_id || r.from_node_url}
              <//>
              <${Doors}>
                ${r.replaces_held_peer
    ? html`<${Action} small tone="danger" onClick=${() => onApprove(r)}>${S('ask.replace')}<//>`
    : html`<${Action} small soft onClick=${() => onApprove(r)}>${S('join.approve')}<//>`}
                <${Action} small tone="danger" onClick=${() => onReject(r.id)}>${S('join.refuse')}<//>
              <//>
            <//>`)}
        <//>
      <//>`}

      ${sent.length > 0 && html`
        <${Split} above="large">
          <${Label} block>${S('join.sentLabel', { n: num(sent.length) })}<//>
          <${Note}>${S('join.sentWhy')}<//>
          <${List} cols="name-doors">
            ${sent.map(r => html`
              <${ListRow} key=${r.id} faded>
                <${Name} asKey meta=${r.target_url || '—'} desc=${S('join.sentAsked', { when: dt(r.created_at) })}>
                  ${r.to_node_id || r.target_url || '—'}
                <//>
                <${Doors}>
                  <${Action} small tone="danger" onClick=${() => onDelete(r.id)}>${S('join.withdraw')}<//>
                <//>
              <//>`)}
          <//>
        <//>`}

      <${Note}>${S('join.twoPresses')}<//>

      ${historyOpen && html`
        <${Space} above="large">
          <${List} cols="name-code-state-when-doors" labels empty=${S('join.historyEmpty')}
            head=${[S('join.colNode'), S('join.colWhere'), S('join.colOutcome'), S('join.colWhen'), '']}>
            ${history.map(r => html`
              <${ListRow} key=${r.id}>
                <${Name} asKey>${r.from_node_id || '—'}<//>
                <${Cell} meta>${r.target_url || r.from_node_url || '—'}<//>
                <${Desc}>${S('join.outcome_' + r.status) || r.status}<//>
                <${When}>${dt(r.created_at)}<//>
                <${Doors}><${Action} small tone="danger" onClick=${() => onDelete(r.id)}>${S('join.forget')}<//><//>
              <//>`)}
          <//>
        <//>`}
    <//>`;
}
