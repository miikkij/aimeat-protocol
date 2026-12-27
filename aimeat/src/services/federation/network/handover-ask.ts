/**
 * @file src/services/federation/network/handover-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The choice "ask me before a handover" on a network agreement (Jouni, 2026-12-23). A
 *   handover (agreement-handover.ts) makes the partner's members members of this network with no code. With
 *   `ask_handover` on this network's own record of the agreement, a handover that names this network waits:
 *   no server joins before this network's decider said yes. Without it, and on every agreement made before
 *   the choice existed, a handover is taken at once as it always was.
 *
 *   THE CHOICE is this network's own. It is no part of the signed text and the partner is not asked. It is
 *   made when the agreement is proposed or approved, or later until a handover arrived.
 *
 *   WHILE IT WAITS a server of the partner that asks to join is refused with HANDOVER_WAITS, after its
 *   credential was checked in full. A member of any version keeps that refusal, shows it to its operator and
 *   asks again at its next round, so a yes lets it in with no step of its own. A no is HANDOVER_REFUSED, in
 *   words, on the same path; it may be turned into a yes later. A yes is final: to stop after it, the
 *   decider ends the agreement and withdraws the servers that joined.
 *
 *   THE DECIDERS (the operators, and the owners of the network's organism) get one notification when the
 *   handover arrives, with the number of servers and their roles; a handover sent again does not ask again.
 *
 *   THE OTHER HUB is told of the decision with a `handover-answer` message and shows it on its agreement. A
 *   hub of an older version has no such route: it is told again in the round until it takes it, and until
 *   then its members carry the words of the refusal.
 * @structure setHandoverChoice() · decideHandover() · handoverGate() · noteAsked() · notifyHandoverAsk() ·
 *   closeHandoverQuestion() · notifyHandoverGone() · receiveHandoverAnswer() · tellHandover() · tellHandovers()
 * @usage
 *   const held = await handoverGate(deps, join);          // in admitByHandover, before anything is issued
 *   await decideHandover(deps, agreementId, 'accept', by); // on the network that was asked
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { notify } from '../../notify.js';
import { approverGhiis, closeQuestion } from '../../permission/approval-standard.js';
import type { AnswerOutcome } from '../../notifications/answers.js';
import { organismOwners } from '../../place/owners.js';
import { getHubNetwork } from './store.js';
import { nextTry, sendToHub, type AgreementDeps } from './internal/agreement-send.js';
import {
  agreementHolds, agreementView, getAgreement, handedWay, handoverOwed, handoverUndecided, handoverWaitsView, listAgreements, moveAgreement,
  type AgreementRecord, type AgreementView,
} from './agreement.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export const HANDOVER_ASK_TYPE = 'network_handover_ask';
const FEDERATION_PAGE = '/v1/admin?tab=federation';
const ORGANISMS_PAGE = '/v1/profile#organisms';
const questionRef = (id: string): string => `network-handover:${id}`;
/** This network's own handover gave way to the partner's. */
const HANDOVER_GONE_TYPE = 'network_handover_gone';
const goneRef = (id: string): string => `network-handover-gone:${id}`;
/** At most this many servers that asked while the handover waited are kept, for the count. */
const MAX_ASKED = 500;

const NO_AGREEMENT = refuse(404, 'NOT_FOUND', 'No active agreement under that id.');

/** Choose whether a handover of the partner of agreement `id` waits for this network's decider. */
export async function setHandoverChoice(deps: AgreementDeps, id: string, ask: boolean): Promise<{ ok: true; agreement: AgreementView } | Refusal> {
  let notNow: Refusal = NO_AGREEMENT;
  const out = await moveAgreement(deps.storage, id, cur => {
    if (!cur || (cur.state !== 'proposed' && !agreementHolds(cur))) { notNow = NO_AGREEMENT; return null; }
    if (handedWay(cur.handover, deps.config.nodeId) === 'in') {
      notNow = handoverUndecided(cur, deps.config.nodeId)
        ? refuse(409, 'HANDOVER_WAITS', `${cur.partner.network} handed itself over already and waits for your decision. Accept or refuse that handover.`)
        : refuse(409, 'HANDOVER_DECIDED', `${cur.partner.network} handed itself over already, so the choice has nothing left to decide. To stop more servers from joining, end the agreement.`);
      return null;
    }
    return { ...cur, ask_handover: ask };
  });
  if (!out) return notNow;
  emitChange('federation');
  return { ok: true, agreement: agreementView(out, deps.config.nodeId) };
}

/** The decider's yes or no to the handover that waits on agreement `id`. `partner_told` says whether the other hub took the answer. */
export async function decideHandover(
  deps: AgreementDeps, id: string, decision: 'accept' | 'refuse', by: string,
): Promise<{ ok: true; agreement: AgreementView; partner_told: boolean } | Refusal> {
  const state = decision === 'accept' ? 'accepted' : 'refused';
  let notNow: Refusal = NO_AGREEMENT;
  let same: AgreementRecord | null = null;
  const out = await moveAgreement(deps.storage, id, cur => {
    same = null;
    if (!cur || !agreementHolds(cur)) { notNow = NO_AGREEMENT; return null; }
    if (handedWay(cur.handover, deps.config.nodeId) !== 'in') {
      notNow = refuse(404, 'NO_HANDOVER', `${cur.partner.network} has not handed itself over under this agreement, so there is nothing to decide.`);
      return null;
    }
    if (cur.handover_decision?.state === state) { same = cur; return null; }
    if (!cur.ask_handover || cur.handover_decision?.state === 'accepted') {
      notNow = refuse(409, 'HANDOVER_DECIDED', `The handover of ${cur.partner.network} was taken already and its servers join. To stop more servers from joining, end the agreement; withdraw the ones that joined on the network's member list.`);
      return null;
    }
    return { ...cur, handover_decision: { state, at: new Date().toISOString(), by }, handover_untold: { next: nextTry(0), tries: 0 } };
  });
  const settled = out ?? same as AgreementRecord | null;
  if (!settled) return notNow;
  if (out) await closeHandoverQuestion(deps, out, state === 'accepted' ? 'allowed' : 'declined', by);
  const partner_told = settled.handover_untold ? await tellHandover(deps, settled) : true;
  emitChange('federation');
  return { ok: true, agreement: agreementView(settled, deps.config.nodeId), partner_told };
}

/**
 * Whether a server of the partner may join under the handover on agreement `id` now: null when it may. Read
 * from the record as it stands at the admission, so a decision made while the server's credential was
 * checked counts. `nodeId` and `role` (its role in the partner network) are noted for the decider's count.
 */
export async function handoverGate(deps: AgreementDeps, id: string, nodeId: string, role: string): Promise<Refusal | null> {
  const cur = await getAgreement(deps.storage, id);
  if (!cur || !agreementHolds(cur) || handedWay(cur.handover, deps.config.nodeId) !== 'in') return refuse(404, 'NO_HANDOVER', 'This hub holds no handover under that agreement.');
  if (!cur.ask_handover || cur.handover_decision?.state === 'accepted') return null;
  if (cur.handover_decision) {
    return refuse(403, 'HANDOVER_REFUSED', `The network ${cur.network} did not accept the handover of ${cur.partner.network}, so this server does not join it. Its place in ${cur.partner.network} is as it was.`);
  }
  await noteAsked(deps, cur, nodeId, role);
  return refuse(409, 'HANDOVER_WAITS', `The network ${cur.network} decides first whether it takes over ${cur.partner.network}. Nothing is needed here: this server asks again by itself, and joins when the answer is yes.`);
}

async function noteAsked(deps: AgreementDeps, rec: AgreementRecord, nodeId: string, role: string): Promise<void> {
  const known = (a: AgreementRecord): boolean => a.handover_asked?.[nodeId] === role
    || (!a.handover_asked?.[nodeId] && Object.keys(a.handover_asked ?? {}).length >= MAX_ASKED);
  if (known(rec)) return;
  const out = await moveAgreement(deps.storage, rec.id, cur => (
    cur && handoverUndecided(cur, deps.config.nodeId) && !known(cur) ? { ...cur, handover_asked: { ...cur.handover_asked, [nodeId]: role } } : null));
  if (out) emitChange('federation');
}

/** Who gets the question: this node's operators and the owners of the network's organism, each with a page they can open. */
async function deciders(deps: AgreementDeps, network: string): Promise<Array<{ to: string; link: string }>> {
  const operators = await approverGhiis({ storage: deps.storage, config: deps.config as AimeatConfig }, `system@${deps.config.nodeId}`, 'operators');
  const organismId = (await getHubNetwork(deps.storage, network))?.organismId;
  const organism = organismId ? await deps.storage.getOrganism(organismId) : null;
  const owners = organism ? organismOwners(organism).map(n => (n.includes('@') ? n : `${n}@${deps.config.nodeId}`)) : [];
  return [
    ...operators.map(to => ({ to, link: FEDERATION_PAGE })),
    ...owners.filter(o => !operators.includes(o)).map(to => ({ to, link: ORGANISMS_PAGE })),
  ];
}

/** Ask the deciders, once, when the handover arrived. A failure leaves the handover waiting on the page. */
export async function notifyHandoverAsk(deps: AgreementDeps, rec: AgreementRecord): Promise<void> {
  const view = handoverWaitsView(rec, deps.config.nodeId);
  if (!view) return;
  const roleNames = new Map((await getHubNetwork(deps.storage, rec.network))?.roles.map(r => [r.id, r.name]));
  const perRole: Record<string, number> = {};
  for (const s of view.servers) if (s.role) perRole[s.role] = (perRole[s.role] ?? 0) + s.count;
  const roles = Object.entries(perRole).map(([r, count]) => `${roleNames.get(r) ?? r}: ${count}`).join(', ');
  const counted = view.counted_from === 'hub';
  const vars = { partner: rec.partner.network, hub: rec.partner.hub, network: rec.network, count: view.joining, roles: roles || '0' };
  const act = (decision: 'accept' | 'refuse') => ({
    id: decision, label: decision === 'accept' ? 'Accept' : 'Refuse', kind: 'api' as const, method: 'POST' as const,
    endpoint: `/v1/federation/agreements/${rec.id}/handover-${decision}`, body: {}, style: decision === 'accept' ? 'primary' as const : 'default' as const,
    i18n: { key: `${HANDOVER_ASK_TYPE}.${decision}` },
  });
  try {
    for (const { to, link } of await deciders(deps, rec.network)) {
      await notify(deps.storage, to, {
        type: HANDOVER_ASK_TYPE,
        title: `${rec.partner.network} wants to hand its servers over to ${rec.network}`,
        body: (counted
          ? `${view.joining} servers of ${rec.partner.network} would become members of ${rec.network} (${vars.roles}). `
          : `The servers of ${rec.partner.network} would become members of ${rec.network}. Its hub did not say how many there are. `)
          + 'If you accept, they join by themselves. If you refuse, none of them joins, and you can still accept later.',
        link, ref: questionRef(rec.id),
        i18n: { key: counted ? HANDOVER_ASK_TYPE : `${HANDOVER_ASK_TYPE}_open`, vars },
        actions: [act('refuse'), act('accept')],
      });
    }
  } catch (err) {
    logger.warn('A handover waits and its deciders were not notified; it waits on the Federation page', { agreement: rec.id, error: String(err) });
  }
}

/** Mark the deciders' notifications of the handover on `rec` as answered. Nothing when it was never asked about. */
export async function closeHandoverQuestion(deps: AgreementDeps, rec: AgreementRecord, outcome: AnswerOutcome, by: string | null): Promise<void> {
  if (!rec.ask_handover || handedWay(rec.handover, deps.config.nodeId) !== 'in') return;
  await answerDeciders(deps, rec, questionRef(rec.id), outcome, by);
}

async function answerDeciders(deps: AgreementDeps, rec: AgreementRecord, ref: string, outcome: AnswerOutcome, by: string | null): Promise<void> {
  await closeQuestion({ storage: deps.storage }, {
    recipients: (await deciders(deps, rec.network)).map(d => d.to), ref, outcome, decidedBy: by,
    change: { link: FEDERATION_PAGE, key: 'approval_change.federation' },
  });
}

/**
 * Tell the deciders that this network's own handover does not happen, because the partner's was signed first:
 * they handed the network over, and nothing else would say that its servers stay.
 */
export async function notifyHandoverGone(deps: AgreementDeps, rec: AgreementRecord): Promise<void> {
  try {
    for (const { to, link } of await deciders(deps, rec.network)) {
      await notify(deps.storage, to, {
        type: HANDOVER_GONE_TYPE,
        title: `The network ${rec.network} did not move its servers to ${rec.partner.network}`,
        body: `${rec.partner.network} moved its servers to ${rec.network} first, and one agreement holds one handover. The servers of ${rec.network} stay where they are. To go the other way, end the agreement and make a new one.`,
        link, ref: goneRef(rec.id),
        i18n: { key: HANDOVER_GONE_TYPE, vars: { partner: rec.partner.network, network: rec.network } },
      });
    }
  } catch (err) {
    logger.warn('This network\'s handover gave way to the partner\'s, and the deciders were not notified', { agreement: rec.id, error: String(err) });
  }
}

/** The hub that handed over learns what the partner decided. The partner's yes is final, so a no that arrives after it changes nothing. */
export async function receiveHandoverAnswer(
  deps: AgreementDeps, msg: { kind: string; body: Record<string, unknown>; record?: AgreementRecord },
): Promise<{ ok: true; state: string } | Refusal> {
  if (msg.kind !== 'handover-answer' || !msg.record) return refuse(400, 'VALIDATION_ERROR', 'This route takes the answer to a handover of an agreement this hub holds.');
  const state = msg.body.decision === 'accept' ? 'accepted' as const : 'refused' as const;
  let notNow: Refusal | null = null;
  await moveAgreement(deps.storage, msg.record.id, cur => {
    notNow = null;
    if (!cur || !agreementHolds(cur)) { notNow = refuse(409, 'AGREEMENT_NOT_ACTIVE', 'The agreement is not active: it ended, or its term ran out.'); return null; }
    if (handedWay(cur.handover, deps.config.nodeId) !== 'out') { notNow = refuse(404, 'NO_HANDOVER', 'This network was not handed over under that agreement.'); return null; }
    if (cur.handover_answer?.state === state || cur.handover_answer?.state === 'accepted') return null;
    return { ...cur, handover_answer: { state, at: new Date().toISOString() } };
  });
  if (notNow) return notNow;
  emitChange('federation');
  return { ok: true, state };
}

/** The state a hub answers a handover with, for the hub that handed over. */
const answeredState = (said: unknown): 'waiting' | 'accepted' | 'refused' => (said === 'waiting' || said === 'refused' ? said : 'accepted');

/**
 * Tell the partner what it has yet to learn of the handover on `rec`: the handover itself when this hub
 * handed over, the decision when this hub decided. Writes down whether it took it; answers that.
 */
export async function tellHandover(deps: AgreementDeps, rec: AgreementRecord): Promise<boolean> {
  const out = handedWay(rec.handover, deps.config.nodeId) === 'out';
  const decided = rec.handover_decision?.state;
  // Nobody has decided about the partner's handover, so there is nothing to tell.
  if (!out && !decided) {
    await moveAgreement(deps.storage, rec.id, cur => {
      if (!cur?.handover_untold || cur.handover_decision || handedWay(cur.handover, deps.config.nodeId) === 'out') return null;
      const rest = { ...cur };
      delete rest.handover_untold;
      return rest;
    });
    return true;
  }
  const sent = out
    ? await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/handover', { kind: 'handover', agreement_id: rec.id, handover: rec.handover })
    : await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/handover-answer', { kind: 'handover-answer', agreement_id: rec.id, decision: decided === 'accepted' ? 'accept' : 'refuse' });
  if (!sent.ok) logger.warn('The partner hub did not take a message about a handover; it is told again later', { agreement: rec.id, code: sent.code });
  let went = false;
  let putBack: AgreementRecord | null = null;
  await moveAgreement(deps.storage, rec.id, cur => {
    went = false; putBack = null;
    // The partner took this hub's own handover, and the partner's arrived here before that answer did: a hub of
    // a version that stores the last one it gets. This hub's own one is the one it holds, so it stands here too.
    if (cur && out && sent.ok && !cur.handover_decision && agreementHolds(cur) && handedWay(cur.handover, deps.config.nodeId) === 'in') {
      putBack = cur;
      const own: AgreementRecord = { ...cur, handover: rec.handover, handover_answer: { state: answeredState(sent.data.state), at: new Date().toISOString() } };
      delete own.handover_received_at; delete own.handover_asked; delete own.handover_untold;
      return own;
    }
    // A decision that changed while this one was on its way is still to be told.
    const owed = cur ? handoverOwed(cur, deps.config.nodeId) : undefined;
    if (!cur || !owed || cur.handover_decision?.state !== decided || cur.handover?.text !== rec.handover?.text) return null;
    // The partner handed itself over first and that handover stands: this hub's own one goes, and the partner's
    // arrives, or is here already (agreement-handover.ts).
    if (!sent.ok && out && sent.code === 'HANDOVER_CROSSED') {
      went = true;
      const rest = { ...cur };
      delete rest.handover; delete rest.handover_untold; delete rest.handover_answer;
      return rest;
    }
    if (!sent.ok) return { ...cur, handover_untold: { next: nextTry(owed.tries + 1), tries: owed.tries + 1 } };
    const rest = { ...cur };
    delete rest.handover_untold;
    // The decision may have arrived before this answer did: what the partner decided stays.
    return out && !rest.handover_answer ? { ...rest, handover_answer: { state: answeredState(sent.data.state), at: new Date().toISOString() } } : rest;
  });
  if (went) await notifyHandoverGone(deps, rec);
  if (putBack) {
    await closeHandoverQuestion(deps, putBack, 'outdated', null);
    await answerDeciders(deps, putBack, goneRef(rec.id), 'outdated', null);
  }
  return sent.ok;
}

/** Tell again, in the hub's own round, the handovers and the answers to them that a partner has not taken. */
export async function tellHandovers(deps: AgreementDeps, now = Date.now()): Promise<number> {
  let told = 0;
  for (const rec of await listAgreements(deps.storage)) {
    const owed = handoverOwed(rec, deps.config.nodeId);
    if (!owed || !agreementHolds(rec, now) || Date.parse(owed.next) > now) continue;
    if (await tellHandover(deps, rec)) told++;
  }
  return told;
}
