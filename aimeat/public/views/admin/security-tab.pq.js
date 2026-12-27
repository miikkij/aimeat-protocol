/**
 * @file security-tab.pq.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Security page's post-quantum section: whether this node is protected against
 *   a quantum computer, read from the overview's `post_quantum` block (services/security/internal/crypto-posture.ts),
 *   the same answer an operator's AI gets from aimeat_admin_security_overview. Four readings in words:
 *   the node's TLS edge (does its public address accept the post-quantum key exchange), the node's
 *   signing keys, the node's own tokens, and the peers pinned to a post-quantum key. A reading that
 *   needs the operator carries an attention mark; the section's question mark explains the concept.
 * @structure PostQuantumSection({ ov, number, switchPage })
 * @usage html`<${PostQuantumSection} ov=${ov} number=${n()} switchPage=${switchPage} />`
 * @version-history
 *   v1.1.0 — 2026-12-03 — Peers still on the old signature are information ("Waiting for peers"), not a task.
 *   v1.0.0 — 2026-12-03 — Initial (wish-ask-your-ai-whether-the-node-is-post-quantum-safe-crypto-sta).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { num } from './shared.js';
import { Section } from '/components/Section.js';
import { Action } from '/components/Action.js';
import { Mark } from '/components/Mark.js';
import { Readings } from '/components/Readings.js';
import { HelpTip } from '/components/HelpTip.js';

const html = htm.bind(h);
const S = (key, params) => t('admin.security.pq.' + key, params);

/** A status mark in words: fine, or something that needs the operator. */
const mark = (fine) => html`<${Mark} kind="status" tone=${fine ? 'fine' : 'attention'}>${S(fine ? 'markFine' : 'markAttention')}<//>`;

/** Information, not a task: something that changes without the operator, said in grey words. */
const waiting = () => html`<${Mark} kind="word" tone="ink">${S('markWaiting')}<//>`;

/** The TLS edge's reading: accepted, refused, or not asked (an http base address, or no answer). */
function edgeRow(kx) {
  if (kx.hybrid === true) return { key: 'edge', name: S('edge.on', { host: kx.host }), why: S('edge.onWhy'), mark: mark(true) };
  if (kx.hybrid === false) return { key: 'edge', name: S('edge.off', { host: kx.host }), why: S('edge.offWhy'), mark: mark(false) };
  // The server's `reason`, in the reader's language; its English `detail` is for an AI or a log.
  return { key: 'edge', name: S('edge.unknown'), why: S(kx.reason === 'unreachable' ? 'edge.unreachableWhy' : 'edge.unknownWhy') };
}

/**
 * The peers' reading: none, every one pinned, or some still on the old signature alone. The last is
 * information: only the peer's own update changes it, so it never says the operator must act.
 */
function peersRow(peers, switchPage) {
  const active = peers.federation.active + peers.genesis.active;
  const pinned = peers.federation.pinned + peers.genesis.pinned;
  const door = html`<${Action} small soft onClick=${() => switchPage('federation')}>${t('dashboard.federation')}<//>`;
  if (active === 0) return { key: 'peers', name: S('peers.none'), why: S('peers.noneWhy'), end: door, last: true };
  const all = pinned === active;
  return {
    key: 'peers',
    name: S(all ? 'peers.all' : 'peers.some', { pinned: num(pinned), active: num(active) }),
    why: S(all ? 'peers.allWhy' : 'peers.someWhy', { old: num(active - pinned) }),
    mark: all ? mark(true) : waiting(),
    end: door,
    last: true,
  };
}

/** The post-quantum section, or nothing on a node whose overview has no such block (an older node). */
export function PostQuantumSection({ ov, number, switchPage }) {
  const pq = ov.post_quantum;
  if (!pq) return null;
  const hasPq = pq.node_keys.some(k => k.alg === 'ML-DSA-65');
  return html`
    <${Section} id="adm-sec-pq" num=${number}
      title=${html`${S('title')} <${HelpTip} term="concept.postQuantum" label=${S('title')} />`}>
      <${Readings} rows=${[
        edgeRow(pq.key_exchange),
        { key: 'keys', name: S(hasPq ? 'keys.both' : 'keys.none'), why: S('keys.why'), mark: hasPq ? mark(true) : undefined },
        { key: 'tokens', name: S('tokens.name'), why: S('tokens.why'), mark: mark(true) },
        peersRow(pq.peers, switchPage),
      ]} />
    <//>`;
}
