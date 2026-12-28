/**
 * @file src/services/home-link/account-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission of a home computer to act in the account that joined it, at the AIMEAT it
 *   joined. The person gives it on a page here, signed in themselves; it is kept with the computer's own
 *   record (`access` in home.computer.<id>), so the removal of the computer and the erasure of the account
 *   end it too. So do a home move (endEveryHomeAccount, from owner/lifecycle.ts) and the acts that end the
 *   person's own sign-ins: a password reset, a password change and "sign out everywhere"
 *   (owner/own-computers.ts). A closed account keeps it, refused while the account is closed.
 *
 *   ONE HOME ACCOUNT. The permission names one account on the computer and when it was made; another
 *   user of the same computer, and a later account of the same name, get nothing. It is given only for
 *   a computer the same account joined.
 *
 *   EVERY CALL ASKS AGAIN (homeAccountFor), so what the person changes holds from the next call: the
 *   operator's setting, the record, the 90 idle days, the account, and the right the tool is under.
 * @structure homeAccountFor · approveHomeAccount · setHomeAccountRights · endHomeAccount ·
 *   endEveryHomeAccount · accountAskRefusal · answerAccountAsk · noteHomeAccountUse
 * @usage const home = await homeAccountFor(deps, peer, { ghii, created_at, tool });
 * @version-history
 *   2026-12-28 — A password reset, a password change and "sign out everywhere" call endEveryHomeAccount too
 *     (owner/own-computers.ts; Jouni, 2026-12-28).
 *   2026-12-26 — answerAccountAsk names the organisms only while the permission may be used (security
 *     review, portion 80).
 *   2026-12-25 — endEveryHomeAccount: a home move ends the permission of every home computer (security
 *     review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-24 — Initial (a home account connected to the person's account on the internet).
 */
import { ownerRefuses, recordIssuedAt } from '../../auth/credential-age.js';
import { verify } from '../../auth/keypair.js';
import { isValidGHII, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import type { CallerContext } from '../caller-context.js';
import { emitChange } from '../event-bus.js';
import { sameTime } from '../member-account/lookup.js';
import { memberOrganisms, tellHomeOf } from '../federation/member-act/memberships.js';
import { isHomePeer } from '../federation-record/tiers.js';
import type { PeerInfo } from '../federation.js';
import { notify } from '../notify.js';
import { checkNodeRequest } from '../signed-node-request.js';
import { accountAskFields, accountRequestText, decodeAccountRequest, type AccountAsk, type AccountStanding } from '../home-link-record/account-contract.js';
import { rightOf, type HomeAccountRights } from '../home-link-record/account-rights.js';
import { JOIN_WINDOW_MS } from '../home-link-record/contract.js';
import type { HubDeps } from './internal/hub.js';
import { HOME_COMPUTERS_DOMAIN, accessView, homeComputerOfPeer, homeComputers, liveAccess, type HomeAccess, type HomeComputer } from '../home-link-record/store.js';

type Refusal = { ok: false; status: number; code: string; message: string };
type Outcome = { ok: true; status?: number; data: Record<string, unknown> } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

export const HOME_ACCOUNT_NOTICE = 'home_account_connected';
const WALLET_PAGE = '/v1/profile#dataWallet';
/** The last use is written at most this often. */
const USE_WRITTEN_EVERY_MS = 3_600_000;
const GONE = 'There is no such home computer on this account.';

export interface HomeAccount { id: string; name: string; ownerGhii: string; rights: HomeAccountRights }

/** The account the home computer `peer` may act in for the home account `ghii`, or the refusal. */
export async function homeAccountFor(
  deps: Pick<HubDeps, 'config' | 'storage'>, peer: PeerInfo, call: { ghii: string; created_at?: string; tool: string; input?: Record<string, unknown> },
): Promise<{ ok: true; home: HomeAccount } | Refusal> {
  const { config, storage } = deps;
  if (!config.homeComputersEnabled || !config.homeComputersAccountAccess) {
    return refuse(403, 'HOME_ACCOUNT_OFF', `${config.nodeId} does not let home computers act in people's accounts. Its operator turned this off.`);
  }
  const at = await homeComputerOfPeer(storage, peer);
  const access = at?.record ? liveAccess(at.record) : null;
  if (!at?.record || !access || access.ghii !== call.ghii || sameTime(access.created_at, call.created_at) !== true) {
    return refuse(403, 'HOME_ACCOUNT_NOT_CONNECTED', `${call.ghii} is not connected to an account on ${config.nodeId}, or the permission has ended. The person connects it from their home computer.`);
  }
  if (ownerRefuses(await storage.getOwner(localAccountName(at.ownerGhii)), recordIssuedAt(access.allowed_at))) {
    return refuse(403, 'ACCOUNT_DISABLED', `The account on ${config.nodeId} is not active, so nothing runs in its name.`);
  }
  const right = rightOf(call.tool, call.input);
  if (!right) return refuse(403, 'HOME_ACCOUNT_NEVER', `A home computer does not call ${call.tool} in the person's account on ${config.nodeId}. The person uses it there themselves, or with an AI connected there.`);
  if (right !== 'read' && !access.rights[right]) {
    return refuse(403, 'HOME_ACCOUNT_RIGHT_OFF', `The person has not let their home computer do this on ${config.nodeId} (${RIGHT_TEXT[right]}). They turn it on in the Data Wallet there: ${config.baseUrl.replace(/\/+$/, '')}${WALLET_PAGE}`);
  }
  return { ok: true, home: { id: at.record.id, name: at.record.name, ownerGhii: at.ownerGhii, rights: access.rights } };
}

const RIGHT_TEXT: Record<keyof HomeAccountRights, string> = {
  write: 'writing in shared spaces and apps', notes: 'reading their own notes', messages: 'reading and sending their messages',
};

class Gone extends Error {}

/** Change the record while the computer is still joined; null when it is not. */
async function change(deps: Pick<HubDeps, 'storage'>, ownerGhii: string, id: string, to: (live: HomeComputer) => HomeComputer): Promise<HomeComputer | null> {
  try {
    return await homeComputers(deps.storage).update(ownerGhii, id, (live) => {
      if (!live) throw new Gone();
      return to(live);
    });
  } catch (err) {
    if (err instanceof Gone) return null;
    throw err;
  } finally {
    emitChange(HOME_COMPUTERS_DOMAIN, ownerGhii);
  }
}

const inPerson = (c: CallerContext): Refusal | null => (c.isPerson && c.via === 'session' ? null
  : refuse(403, 'OWNER_IN_PERSON', 'Only the account holder, signed in themselves, decides what a home computer may do in the account.'));

/** The person lets their home computer act in their account for the home account the request names. */
export async function approveHomeAccount(deps: HubDeps, c: CallerContext, text: string, rights: HomeAccountRights): Promise<Outcome> {
  const { config, storage, peers } = deps;
  const no = inPerson(c);
  if (no) return no;
  if (!config.homeComputersEnabled || !config.homeComputersAccountAccess) return refuse(403, 'HOME_ACCOUNT_OFF', 'The operator of this AIMEAT does not let home computers act in people\'s accounts.');
  const invalid = refuse(400, 'ACCOUNT_REQUEST_INVALID', 'This link is not a home computer\'s request. Start again on the computer.');
  const r = decodeAccountRequest(text);
  if (!r || !isValidGHII(r.ghii) || !r.ghii.endsWith(`@${r.node_id}`) || !Number.isFinite(Date.parse(r.created_at))) return invalid;
  if (r.to !== config.nodeId) return refuse(400, 'ACCOUNT_REQUEST_ELSEWHERE', `This request is for ${r.to}, not for this AIMEAT.`);
  const peer = peers.get(r.node_id);
  const at = peer && isHomePeer(peer) ? await homeComputerOfPeer(storage, peer) : null;
  if (!peer || !at?.record || at.ownerGhii !== c.ownerGhii) {
    return refuse(404, 'NOT_YOUR_HOME_COMPUTER', 'This computer is not joined to your account. Sign in with the account that joined it.');
  }
  if (!await verify(peer.publicKey, accountRequestText(r), r.signature)) return invalid;
  const asked = Date.parse(r.at);
  if (!Number.isFinite(asked) || Math.abs(Date.now() - asked) > JOIN_WINDOW_MS) return refuse(410, 'ACCOUNT_REQUEST_EXPIRED', 'This link is too old. Start again on the computer.');

  const access: HomeAccess = { ghii: r.ghii, created_at: r.created_at, rights: only(rights), allowed_at: new Date().toISOString() };
  const written = await change(deps, c.ownerGhii, at.id, live => ({ ...live, access }));
  if (!written) return refuse(404, 'NOT_YOUR_HOME_COMPUTER', GONE);
  tellHomeOf(storage, c.owner);
  await notify(storage, c.ownerGhii, {
    type: HOME_ACCOUNT_NOTICE,
    title: 'Your home account is connected',
    body: `${r.ghii} on "${written.name}" can now act in your account. If you did not do this, end it in the Data Wallet.`,
    link: WALLET_PAGE,
    i18n: { key: HOME_ACCOUNT_NOTICE, vars: { name: written.name, account: r.ghii } },
  }).catch(err => logger.warn('home-link: the person could not be told of the connected account', { error: String(err) }));
  return { ok: true, status: 201, data: { computer: { id: written.id, name: written.name, node_id: written.node_id, account: accessView(written) } } };
}

const only = (r: HomeAccountRights): HomeAccountRights => ({ write: r.write, notes: r.notes, messages: r.messages });

async function mine(deps: HubDeps, c: CallerContext, id: string): Promise<HomeComputer | null> {
  return (await homeComputers(deps.storage).list(c.ownerGhii)).map(r => r.value).find(r => r.id === id || r.node_id === id) ?? null;
}

/** The person changes what the computer may do. */
export async function setHomeAccountRights(deps: HubDeps, c: CallerContext, id: string, rights: HomeAccountRights): Promise<Outcome> {
  const no = inPerson(c);
  if (no) return no;
  const found = await mine(deps, c, id);
  if (!found) return refuse(404, 'NOT_FOUND', GONE);
  let had = false;
  const written = await change(deps, c.ownerGhii, found.id, (live) => {
    had = !!liveAccess(live);
    return had ? { ...live, access: { ...live.access!, rights: only(rights) } } : live;
  });
  if (!written || !had) return refuse(404, 'HOME_ACCOUNT_NOT_CONNECTED', 'This computer has no permission in your account.');
  tellHomeOf(deps.storage, c.owner);
  return { ok: true, data: { id: written.id, account: accessView(written) } };
}

/** The person, or their agent, ends the permission. The computer stays joined. */
export async function endHomeAccount(deps: HubDeps, c: CallerContext, id: string): Promise<Outcome> {
  if (c.visitor || c.anonymous || c.kind === 'app' || c.kind === 'ecosystem') {
    return refuse(403, 'ACCESS_DENIED', 'Home computers belong to the account: its holder and their agents end this permission.');
  }
  const found = await mine(deps, c, id);
  if (!found) return refuse(404, 'NOT_FOUND', GONE);
  const ended = await drop(deps, c.ownerGhii, found.id);
  if (!ended) return refuse(404, 'HOME_ACCOUNT_NOT_CONNECTED', 'This computer has no permission in your account.');
  tellHomeOf(deps.storage, c.owner, { node: found.node_id, ghii: ended.ghii });
  return { ok: true, data: { ended: found.id, node_id: found.node_id } };
}

/**
 * End the permission of every home computer of the account: a home move and the acts that end the person's
 * own sign-ins do, as they end the approved backup computers. The computers stay joined, and the person may
 * allow each one again. Answers the names of the computers whose permission held until now.
 */
export async function endEveryHomeAccount(deps: Pick<HubDeps, 'storage'>, ownerGhii: string): Promise<string[]> {
  const ended: string[] = [];
  for (const { value } of await homeComputers(deps.storage).list(ownerGhii)) {
    if (!value.access) continue;
    const was = await drop(deps, ownerGhii, value.id);
    if (!was) continue;
    if (liveAccess({ access: was })) ended.push(value.name);
    tellHomeOf(deps.storage, localAccountName(ownerGhii), { node: value.node_id, ghii: was.ghii });
  }
  return ended;
}

/** Take the permission off the record. `ghii`: only when it is this home account's. Answers what was there. */
async function drop(deps: Pick<HubDeps, 'storage'>, ownerGhii: string, id: string, ghii?: string): Promise<HomeAccess | null> {
  let was: HomeAccess | null = null;
  await change(deps, ownerGhii, id, (live) => {
    was = live.access && (!ghii || live.access.ghii === ghii) ? live.access : null;
    if (!was) return live;
    const { access: _gone, ...rest } = live;
    void _gone;
    return rest;
  });
  return was;
}

/** A call ran: the 90 days start again. Never brings back a permission that ended meanwhile. */
export async function noteHomeAccountUse(deps: Pick<HubDeps, 'storage'>, home: HomeAccount, now = Date.now()): Promise<void> {
  const store = homeComputers(deps.storage);
  const live = (await store.get(home.ownerGhii, home.id))?.access;
  if (!live || now - Date.parse(live.used_at ?? '1970-01-01') < USE_WRITTEN_EVERY_MS) return;
  await change(deps, home.ownerGhii, home.id, r => (r.access ? { ...r, access: { ...r.access, used_at: new Date(now).toISOString() } } : r));
}

/** The question a home computer signs about one of its own accounts. */
export interface CheckedAccountAsk { body: AccountAsk; peer: PeerInfo }

/** A home computer's signed question about the permission of one of its people, or the refusal. */
export async function accountAskRefusal(
  deps: { config: HubDeps['config']; peers: ReadonlyMap<string, PeerInfo> | undefined },
  headers: Record<string, string | string[] | undefined>, body: AccountAsk,
): Promise<{ ok: true; asked: CheckedAccountAsk } | Refusal> {
  let peer: PeerInfo | undefined;
  const checked = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId, fields: accountAskFields(body),
    keyOf: (source) => {
      const p = deps.peers?.get(source);
      if (!p || !isHomePeer(p) || p.status !== 'active') return refuse(403, 'NOT_A_HOME_COMPUTER', 'Only a home computer that joined this AIMEAT, and is connected to it, asks this.');
      if (!body.ghii.endsWith(`@${source}`)) return refuse(403, 'NOT_THEIR_PERSON', 'A home computer asks only about its own people.');
      peer = p;
      return { publicKey: p.publicKey, pqPublicKey: p.pqPublicKey ?? null, pqPinnedAt: p.pqPinnedAt ?? null };
    },
    missingMessage: 'The question is signed by the home computer (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The question is not signed with the key this AIMEAT holds for that home computer.',
  });
  if (!checked.ok) return checked;
  return peer ? { ok: true, asked: { body, peer } } : refuse(403, 'NOT_A_HOME_COMPUTER', 'Only a home computer that joined this AIMEAT asks this.');
}

/** How the permission stands, after ending it when that is what the home computer asks. */
export async function answerAccountAsk(deps: HubDeps, asked: CheckedAccountAsk): Promise<AccountStanding> {
  const { config, storage } = deps;
  const enabled = config.homeComputersEnabled && config.homeComputersAccountAccess;
  const none: AccountStanding = { enabled, account: null, organisms: [] };
  const at = await homeComputerOfPeer(storage, asked.peer);
  if (!at?.record) return none;
  const { ask, ghii, created_at } = asked.body;
  if (ask === 'end') {
    await drop(deps, at.ownerGhii, at.id, ghii);
    return none;
  }
  const access = liveAccess(at.record);
  if (!access || access.ghii !== ghii || sameTime(access.created_at, created_at) !== true) return none;
  // The names of the account's organisms go only where homeAccountFor would let a call through.
  const usable = enabled && !ownerRefuses(await storage.getOwner(localAccountName(at.ownerGhii)), recordIssuedAt(access.allowed_at));
  return {
    enabled, account: { ghii: at.ownerGhii, rights: access.rights, allowed_at: access.allowed_at },
    organisms: usable ? await memberOrganisms(storage, localAccountName(at.ownerGhii)) : [],
  };
}
