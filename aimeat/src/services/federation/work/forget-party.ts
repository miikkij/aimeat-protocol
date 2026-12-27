/**
 * @file src/services/federation/work/forget-party.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of an erased person in finished work that another server holds (Jouni, 2026-12-24).
 *   Each of the two servers keeps a row of the same work item. An erasure puts a pseudonym in place of the
 *   person on this server's row; this file asks the other server to do the same on its own.
 *
 *   THE REQUEST NAMES NOBODY. It is a signed step (`forget`, wire.ts) with the tracking codes of the items
 *   and the pseudonym the erasure drew. The other server knows from its own row who the person of the
 *   asking server is, so the erased name is neither sent nor kept for the sending.
 *
 *   WHAT IS TO BE ASKED IS READ FROM THE ROWS. A row whose party here is a pseudonym and whose other server
 *   has not confirmed it is asked (storage listWorkToForget). The erasure writes the pseudonym in its own
 *   transaction, so an erasure that commits is asked about and one that is rolled back is not, also when the
 *   server stops in between, and an erasure from before this existed is asked about too. How far it has come
 *   is on the row (`federation.forget`), and every try is signed again.
 *
 *   SEVEN DAYS. The job tries after 5 minutes, 30 minutes and then every 2 hours, until the other server's
 *   signed confirmation. A server of an earlier version answers that it does not know the step; it is asked
 *   again, because it may be updated in that time. After seven days the asking ends, and the operator sees
 *   which server did not confirm and for how many items (forgetStanding, on the federation overview).
 *
 *   ON THE SERVER THAT IS ASKED (receiveForget). The step passed the signature, the audience, the
 *   five-minute window and the single use (wire.ts readWorkStep). Only items this server holds with the
 *   server that signed are touched, only the person of that server on them, and only finished ones: an open
 *   item is named back in the confirmation and asked about again. A code of another server's item changes
 *   nothing. The answer does not say that the code exists here.
 * @structure runForgetAsks(deps) · receiveForget(deps, fromNode, step) · forgetStanding(storage)
 * @usage await runForgetAsks({ storage, config });   // the federation outbox job (services/core-jobs/core-jobs.ts)
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, WorkForgetAsk, WorkToForget } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { isErasedPartyPseudonym } from '../../../storage/erased-party.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { storeWaitingCalls } from '../../usage/usage-buffer.js';
import { signWorkStep, type WorkStep } from './wire.js';
import { sendWorkStep } from './send.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };

/** How long the other server is asked. */
export const FORGET_ASK_MS = 7 * 24 * 3600_000;
/** Waits after each try: 5 minutes, 30 minutes, then every 2 hours. */
const WAITS_MS = [300_000, 1_800_000, 7_200_000];
/** The most items one step names. */
export const FORGET_ITEMS_MAX = 200;
/** Other servers asked at the same time: one that is slow holds back its own items only. */
const SERVERS_AT_ONCE = 8;

/** What one step came to, for the items it named. */
type Outcome = { confirmed: string[]; left: string[]; last?: WorkForgetAsk['last'] };

/** One signed request to `peerNode`; only its signed confirmation counts. */
async function ask(deps: Deps, peerNode: string, pseudonym: string, codes: string[]): Promise<Outcome> {
  const signed = await signWorkStep(deps.storage, deps.config.nodeId, { step: 'forget', tracking_code: codes[0]!, to_node: peerNode, tracking_codes: codes, pseudonym });
  if (!signed) return { confirmed: [], left: codes, last: 'no_route' };
  const sent = await sendWorkStep(deps, peerNode, signed);
  if (!sent.ok) return { confirmed: [], left: codes, last: sent.code === 'UNREACHABLE' ? 'no_answer' : 'no_route' };
  if (!sent.ack) return { confirmed: [], left: codes, last: sent.status >= 500 ? 'no_answer' : 'not_confirmed' };
  const open = new Set(Array.isArray(sent.ack.step.open) ? sent.ack.step.open : []);
  return { confirmed: codes.filter(c => !open.has(c)), left: codes.filter(c => open.has(c)), ...(open.size ? { last: 'open_there' as const } : {}) };
}

/** What the row of `item` says after a try that came to `end` or `last`. */
function noted(item: WorkToForget, at: number, last: WorkForgetAsk['last'], end?: 'answered'): WorkForgetAsk {
  const asked = item.forget?.asked_at ?? new Date(at).toISOString();
  const tries = (item.forget?.tries ?? 0) + 1;
  const over = !end && at - Date.parse(asked) >= FORGET_ASK_MS;
  return {
    asked_at: asked, tries, last_at: new Date(at).toISOString(),
    next_at: new Date(at + WAITS_MS[Math.min(tries, WAITS_MS.length) - 1]!).toISOString(),
    ...(last ? { last } : {}), ...(end ? { end } : over ? { end: 'given_up' as const } : {}),
  };
}

/** Everything due for one other server. A try it did not answer holds for the rest of its items in this round. */
async function askServer(deps: Deps, peerNode: string, items: WorkToForget[]): Promise<{ confirmed: number; given_up: number }> {
  const out = { confirmed: 0, given_up: 0 };
  const note = async (list: WorkToForget[], last: WorkForgetAsk['last'], end?: 'answered'): Promise<void> => {
    // Items asked about together have the same history, so one write serves each group.
    const groups = new Map<string, { ask: WorkForgetAsk; codes: string[] }>();
    const at = Date.now();
    for (const item of list) {
      const next = noted(item, at, last, end);
      const key = JSON.stringify(next);
      const g = groups.get(key) ?? { ask: next, codes: [] };
      g.codes.push(item.trackingCode);
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      await deps.storage.setWorkForgetAsk(g.codes, g.ask);
      if (g.ask.end === 'given_up') {
        out.given_up += g.codes.length;
        logger.warn('Another server did not confirm in seven days that an erased person\'s name is out of finished work; it is not asked any more', { node: peerNode, items: g.codes.length, last: g.ask.last });
      }
    }
  };
  // One pseudonym a step: the items of one erasure.
  const byPseudonym = new Map<string, WorkToForget[]>();
  for (const item of items) byPseudonym.set(item.pseudonym, [...(byPseudonym.get(item.pseudonym) ?? []), item]);
  const batches = [...byPseudonym].flatMap(([pseudonym, list]) =>
    Array.from({ length: Math.ceil(list.length / FORGET_ITEMS_MAX) }, (_, i) => ({ pseudonym, list: list.slice(i * FORGET_ITEMS_MAX, (i + 1) * FORGET_ITEMS_MAX) })));
  for (const [i, { pseudonym, list }] of batches.entries()) {
    const got = await ask(deps, peerNode, pseudonym, list.map(x => x.trackingCode));
    const confirmed = new Set(got.confirmed);
    await note(list.filter(x => confirmed.has(x.trackingCode)), undefined, 'answered');
    await note(list.filter(x => !confirmed.has(x.trackingCode)), got.last);
    out.confirmed += confirmed.size;
    if (!confirmed.size && got.last !== 'open_there') {
      await note(batches.slice(i + 1).flatMap(b => b.list), got.last);
      break;
    }
  }
  return out;
}

/** The job: every item that is due is asked about once. */
export async function runForgetAsks(deps: Deps): Promise<{ confirmed: number; given_up: number }> {
  const due = await deps.storage.listWorkToForget({ dueAt: new Date().toISOString() });
  const byServer = new Map<string, WorkToForget[]>();
  // A value the backfill of held names wrote for an app may have another form; only what an erasure draws is sent.
  for (const item of due) if (isErasedPartyPseudonym(item.pseudonym)) byServer.set(item.peerNode, [...(byServer.get(item.peerNode) ?? []), item]);
  const out = { confirmed: 0, given_up: 0 };
  const servers = [...byServer];
  await Promise.all(Array.from({ length: Math.min(SERVERS_AT_ONCE, servers.length) }, async () => {
    for (let next = servers.shift(); next; next = servers.shift()) {
      try {
        const r = await askServer(deps, next[0], next[1]);
        out.confirmed += r.confirmed;
        out.given_up += r.given_up;
      } catch (err) {
        logger.warn('Another server could not be asked to forget an erased person in finished work', { node: next[0], error: (err as Error).message });
      }
    }
  }));
  // The operator's Federation page lists what is not confirmed.
  if (due.length) emitChange('federation');
  return out;
}

/** A `forget` step from `fromNode`, whose signature and single use are verified: its own person leaves the finished work this server holds with it. */
export async function receiveForget(deps: Deps, fromNode: string, step: WorkStep): Promise<{ status: number; body: unknown }> {
  const { storage, config } = deps;
  const codes = step.tracking_codes;
  if (!Array.isArray(codes) || codes.length === 0 || codes.length > FORGET_ITEMS_MAX || codes.some(c => typeof c !== 'string' || !c || c.length > 512) || codes[0] !== step.tracking_code) {
    return { status: 400, body: error(config.nodeId, 'VALIDATION_ERROR', `A forget step names 1 to ${FORGET_ITEMS_MAX} tracking codes, the first of them as its own.`) };
  }
  if (!isErasedPartyPseudonym(step.pseudonym)) {
    return { status: 400, body: error(config.nodeId, 'VALIDATION_ERROR', 'A forget step names the pseudonym that takes the person\'s place: `erased:` and 24 hexadecimal digits.') };
  }
  // The usage rows of the last steps may still wait in memory, with the name on them.
  await storeWaitingCalls();
  const { renamed, open } = await storage.forgetWorkParty([...new Set(codes)], fromNode, step.pseudonym);
  const ack = await signWorkStep(storage, config.nodeId, {
    step: 'ack', tracking_code: step.tracking_code, to_node: fromNode, of: step.id, now: 'forgotten', ...(open.length ? { open } : {}),
  });
  if (!ack) return { status: 503, body: error(config.nodeId, 'NODE_KEY_MISSING', 'This server has no node key yet.') };
  if (renamed) {
    logger.info('A person another server erased is out of the finished work held here', { node: fromNode, items: renamed });
    emitChange('work');
  }
  return { status: 200, body: success(config.nodeId, { ack }) };
}

/** The items one other server has not confirmed. */
export interface ForgetUnanswered {
  node_id: string;
  /** Items it is still asked about, and items the seven days ended for. */
  waiting: number;
  given_up: number;
  /** The first try of the oldest item, the last try of any, and when the asking about the oldest one ends; null before the first try. */
  asked_at: string | null;
  last_try_at: string | null;
  ends_at: string | null;
  /** What the last try met (storage/types/commerce.ts WorkForgetAsk.last). */
  last: WorkForgetAsk['last'] | null;
  /** Tracking codes for the other server's operator, at most twenty. */
  tracking_codes: string[];
}

const CODES_SHOWN = 20;
const LAST_WORDS: Record<NonNullable<WorkForgetAsk['last']>, string> = {
  no_answer: 'it did not answer',
  no_route: 'no link or network leads to it now',
  not_confirmed: 'it answered without a confirmation, which a server of an earlier version does',
  open_there: 'the work is still open there',
};

/** What the operator reads: each server that still names an erased person in finished work, as far as this server knows. */
export async function forgetStanding(storage: Storage): Promise<{ unanswered: ForgetUnanswered[]; note: string | null }> {
  const by = new Map<string, ForgetUnanswered>();
  for (const item of await storage.listWorkToForget()) {
    const row = by.get(item.peerNode) ?? { node_id: item.peerNode, waiting: 0, given_up: 0, asked_at: null, last_try_at: null, ends_at: null, last: null, tracking_codes: [] };
    const f = item.forget;
    if (f?.end === 'given_up') row.given_up++; else row.waiting++;
    if (f && (!row.asked_at || f.asked_at < row.asked_at)) {
      row.asked_at = f.asked_at;
      row.ends_at = new Date(Date.parse(f.asked_at) + FORGET_ASK_MS).toISOString();
    }
    if (f && (!row.last_try_at || f.last_at > row.last_try_at)) { row.last_try_at = f.last_at; row.last = f.last ?? null; }
    if (row.tracking_codes.length < CODES_SHOWN) row.tracking_codes.push(item.trackingCode);
    by.set(item.peerNode, row);
  }
  const unanswered = [...by.values()].sort((a, b) => a.node_id.localeCompare(b.node_id));
  const said = (r: ForgetUnanswered): string => {
    const n = r.waiting + r.given_up;
    const why = r.last ? `; at the last try ${LAST_WORDS[r.last]}` : '';
    return `${r.node_id} has not confirmed ${n} finished work ${n === 1 ? 'item' : 'items'}${r.given_up ? ` (${r.given_up} not asked about any more, after seven days)` : ''}${why}`;
  };
  return {
    unanswered,
    note: unanswered.length === 0 ? null
      : `An account was erased here, and its person's name may still be in finished work another server holds: ${unanswered.map(said).join('. ')}. `
        + 'This server asks for seven days. After that, ask that server\'s operator to update it or to remove the name, with the tracking codes.',
  };
}
