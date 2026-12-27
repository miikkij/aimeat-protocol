/**
 * @file src/services/home-link/home-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description This AIMEAT as a home computer whose person connects their account here to their account
 *   at the AIMEAT the computer joined, so their own AI at home works in both.
 *
 *   startAccountLink() signs a request that names the account here, and answers the address where the
 *   person, signed in there, allows it and chooses what it may do. This node learns the answer by
 *   asking (refreshAccountLink): when the other AIMEAT says something changed (its membership notice),
 *   each time the connection opens, and when the person asks again. The other AIMEAT holds the
 *   permission and checks it at every call; the record here only says where the calls may go.
 *
 *   ONE ACCOUNT of this computer is connected at a time. Another person who uses the same computer has
 *   no way into the account there.
 * @structure accountLinkView · startAccountLink · endAccountLink · refreshAccountLink · linkedAccount · accountLinkAsks ·
 *   organismsThere · accountEndedThere · forgetLinkedAccount · notConnectedRefusal
 * @usage const out = await startAccountLink(deps, caller.ownerGhii);
 * @version-history
 *   2026-12-24 — forgetLinkedAccount leaves the connection of the next holder of the name (security review,
 *     item 51.4b).
 *   v1.0.0 — 2026-12-24 — Initial (a home account connected to the person's account on the internet).
 */
import { sign } from '../../auth/keypair.js';
import { logger } from '../../utils/logger.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import {
  cleanOrganisms, forgetMemberNode, recordMembershipsWhile, sameAccount,
} from '../federation/member-act/memberships.js';
import { type MemberOrganism } from '../member-account/memberships.js';
import { signNodeRequest } from '../signed-node-request.js';
import {
  accountAskFields, accountRequestText, encodeAccountRequest, HOME_ACCOUNT_ASK_PATH, HOME_ACCOUNT_PAGE,
  type AccountAsk, type AccountStanding,
} from '../home-link-record/account-contract.js';
import { JOIN_WINDOW_MS } from '../home-link-record/contract.js';
import { changeAccountLink, forgetAccountLink, readAccountLink, readLink, type HomeAccountLink, type StoreDeps } from '../home-link-record/link-store.js';

type Refusal = { ok: false; status: number; code: string; message: string };
type Out = { ok: true; status?: number; data: Record<string, unknown> } | Refusal;
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const inTurn = <T>(deps: StoreDeps, run: () => Promise<T>): Promise<T> => serialByKey(`home-account ${deps.config.nodeId}`, run);
const tooLate = (a: HomeAccountLink): boolean => a.state === 'waiting' && Date.now() > Date.parse(a.expires_at ?? '');

/** The connected account as the page and the operator's AI read it. */
export async function accountLinkView(deps: StoreDeps): Promise<Record<string, unknown>> {
  const a = await readAccountLink(deps);
  if (!a) return { state: 'none' };
  const state = tooLate(a) ? 'expired' : a.state;
  return {
    state, ghii: a.ghii, node_id: a.node_id, asked_at: a.asked_at,
    ...(state === 'waiting' ? { approve_url: a.approve_url, expires_at: a.expires_at } : {}),
    ...(a.linked_at ? { account: a.account, rights: a.rights, linked_at: a.linked_at } : {}),
    ...(state === 'ended' ? { ended_at: a.ended_at, ended_why: a.ended_why } : {}),
  };
}

/** Ask the joined AIMEAT how the permission of this account stands, or tell it that it ends. */
async function ask(deps: StoreDeps, to: { url: string; node_id: string }, body: AccountAsk): Promise<{ ok: true; standing: AccountStanding } | Refusal> {
  const headers = await signNodeRequest(deps.storage, deps.config, to.node_id, accountAskFields(body));
  const answer = await peerFetch(`${to.url}${HOME_ACCOUNT_ASK_PATH}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs });
  if (!answer.ok) return refuse(502, 'NODE_UNREACHABLE', `${to.url} did not answer (${answer.reason}). Check the internet connection and try again.`);
  if (answer.status === 404) return refuse(409, 'HOME_ACCOUNT_UNSUPPORTED', `${to.url} runs an older version that does not connect home accounts yet.`);
  const e = (answer.json ?? {}) as { data?: AccountStanding; error?: { code?: string; message?: string } };
  if (answer.status >= 400 || !e.data) {
    return refuse(502, e.error?.code ?? 'NODE_REFUSED', e.error?.message ?? `${to.url} did not answer the question about the account.`);
  }
  return { ok: true, standing: e.data };
}

/** Is `ghii` still the account of this computer that the record names, connected to `node`? */
async function stands(deps: StoreDeps, ghii: string, node: string): Promise<boolean> {
  const a = await readAccountLink(deps);
  return a?.state === 'linked' && a.ghii === ghii && a.node_id === node && await sameAccount(deps.storage, ghii, a.created_at);
}

/** The account is connected there: write it, and the organisms its map has. Nothing for an account erased meanwhile. */
async function connected(deps: StoreDeps, tryId: string, standing: AccountStanding): Promise<HomeAccountLink | null> {
  const at = standing.account;
  const asked = await readAccountLink(deps);
  if (!at || !asked || !await sameAccount(deps.storage, asked.ghii, asked.created_at)) return null;
  const written = await changeAccountLink(deps, tryId, a => a && a.state !== 'ended' ? {
    ...a, state: 'linked', account: String(at.ghii).slice(0, 320), linked_at: String(at.allowed_at),
    rights: { write: at.rights?.write === true, notes: at.rights?.notes === true, messages: at.rights?.messages === true },
    approve_url: undefined, expires_at: undefined,
  } : null);
  if (written) {
    const { ghii, node_id } = written;
    await recordMembershipsWhile(deps.storage, ghii, node_id, cleanOrganisms(standing.organisms), () => stands(deps, ghii, node_id));
  }
  return written;
}

/** Connect the account `ownerGhii` of this computer to the account that joined it. */
export function startAccountLink(deps: StoreDeps, ownerGhii: string): Promise<Out> {
  return inTurn(deps, async () => {
    const { config, storage } = deps;
    const link = await readLink(deps);
    if (link?.state !== 'joined') return refuse(409, 'NOT_JOINED', 'This computer has not joined an AIMEAT on the internet yet. Join one first, then connect your account.');
    const createdAt = (await storage.getGHII(ownerGhii))?.createdAt;
    if (!createdAt) return refuse(404, 'NOT_FOUND', `There is no account ${ownerGhii} here.`);
    const now = await readAccountLink(deps);
    if (now?.state === 'linked' && now.ghii !== ownerGhii) {
      return refuse(409, 'HOME_ACCOUNT_TAKEN', `${now.ghii} is connected already, and one account of this computer can be. End that connection first.`);
    }
    const body: AccountAsk = { ask: 'status', ghii: ownerGhii, created_at: new Date(createdAt).toISOString() };
    const asked = await ask(deps, link, body);
    if (!asked.ok) return asked;
    if (!asked.standing.enabled) return refuse(409, 'HOME_ACCOUNT_OFF', `The operator of ${link.url} does not let home computers act in people's accounts.`);
    const key = await storage.getNodeKey();
    if (!key?.privateKey) return refuse(503, 'NODE_KEY_MISSING', 'This AIMEAT has no key yet, so it cannot sign the request. Try again in a minute.');

    const at = new Date();
    const request = { to: link.node_id, node_id: config.nodeId, ghii: ownerGhii, created_at: body.created_at, at: at.toISOString() };
    const signature = await sign(key.privateKey, accountRequestText(request));
    const waiting: HomeAccountLink = {
      try_id: signature.slice(0, 24), state: 'waiting', ghii: ownerGhii, created_at: body.created_at, url: link.url, node_id: link.node_id,
      asked_at: request.at, approve_url: `${link.url}${HOME_ACCOUNT_PAGE}?r=${encodeAccountRequest({ ...request, signature })}`,
      expires_at: new Date(at.getTime() + JOIN_WINDOW_MS).toISOString(),
    };
    await changeAccountLink(deps, null, () => waiting);
    // Allowed there already (this end had lost it): connected at once, with nothing to press.
    await connected(deps, waiting.try_id, asked.standing);
    return { ok: true, status: 201, data: { account: await accountLinkView(deps) } };
  });
}

/** Ask how the permission stands, when this computer has one or waits for one. Never throws. */
export function refreshAccountLink(deps: StoreDeps): Promise<void> {
  return inTurn(deps, async () => {
    const a = await readAccountLink(deps);
    if (!a || a.state === 'ended') return;
    const asked = await ask(deps, a, { ask: 'status', ghii: a.ghii, created_at: a.created_at });
    if (!asked.ok) return;
    if (asked.standing.account) await connected(deps, a.try_id, asked.standing);
    else if (a.state === 'linked') await ended(deps, a, 'ended_there');
  }).catch((err) => { logger.warn('home-link: how the connected account stands could not be asked', { error: String(err) }); });
}

async function ended(deps: StoreDeps, a: HomeAccountLink, why: NonNullable<HomeAccountLink['ended_why']>): Promise<void> {
  const written = await changeAccountLink(deps, a.try_id, live => live && live.state !== 'ended'
    ? { ...live, state: 'ended', approve_url: undefined, expires_at: undefined, ended_at: new Date().toISOString(), ended_why: why } : null);
  if (written) await forgetMemberNode(deps.storage, a.ghii, a.node_id);
}

/** This end stops it. `told` says whether the other AIMEAT heard it. */
export function endAccountLink(deps: StoreDeps): Promise<Out> {
  return inTurn(deps, async () => {
    const a = await readAccountLink(deps);
    if (!a || a.state === 'ended') return refuse(404, 'NOT_CONNECTED', 'No account of this computer is connected.');
    // Here first: from now on no call leaves, whether or not the other AIMEAT answers.
    await ended(deps, a, 'stopped');
    const told = (await ask(deps, a, { ask: 'end', ghii: a.ghii, created_at: a.created_at })).ok;
    return { ok: true, data: { account: await accountLinkView(deps), told,
      ...(told ? {} : { note: `${a.url} was not reached, so the permission is still on your list there. End it on the Data Wallet page of ${a.url}.` }) } };
  });
}

/** The computer is no longer joined, and the permission went with it. */
export function accountLeftWithComputer(deps: StoreDeps): Promise<void> {
  return inTurn(deps, async () => {
    const a = await readAccountLink(deps);
    if (a && a.state !== 'ended') await ended(deps, a, 'computer_left');
  });
}

/** Is the account `ownerGhii` connected to its person's account at `node`? */
export async function linkedAccount(deps: StoreDeps, ownerGhii: string, node: string): Promise<boolean> {
  const a = await readAccountLink(deps);
  return a?.state === 'linked' && a.ghii === ownerGhii && a.node_id === node;
}

/** Does the account `ghii` have, or wait for, a permission at `node`? Its word about the account is heard then. */
export async function accountLinkAsks(deps: StoreDeps, ghii: string, node: string): Promise<boolean> {
  const a = await readAccountLink(deps);
  return !!a && a.state !== 'ended' && a.ghii === ghii && a.node_id === node;
}

/** The organisms an answer of the joined AIMEAT named, on the map while the connection stands. */
export function organismsThere(deps: StoreDeps, ownerGhii: string, node: string, organisms: MemberOrganism[]): Promise<void> {
  return inTurn(deps, () => recordMembershipsWhile(deps.storage, ownerGhii, node, organisms, () => stands(deps, ownerGhii, node)));
}

/** The other AIMEAT said at a call that there is no permission. */
export function accountEndedThere(deps: StoreDeps, ownerGhii: string, node: string): Promise<void> {
  return inTurn(deps, async () => {
    const a = await readAccountLink(deps);
    if (a?.state === 'linked' && a.ghii === ownerGhii && a.node_id === node) await ended(deps, a, 'ended_there');
  });
}

/**
 * The account is erased here: the permission ends there, and nothing of it stays here. A connection of
 * the account that holds the name now is not the erased one's, and stays.
 */
export function forgetLinkedAccount(deps: StoreDeps, ownerGhii: string): Promise<void> {
  return inTurn(deps, async () => {
    const a = await readAccountLink(deps);
    if (a?.ghii !== ownerGhii || await sameAccount(deps.storage, ownerGhii, a.created_at)) return;
    await forgetAccountLink(deps);
    if (a.state === 'ended') return;
    const told = await ask(deps, a, { ask: 'end', ghii: a.ghii, created_at: a.created_at });
    if (!told.ok) logger.warn('home-link: the permission of an erased account could not be ended at the joined AIMEAT; it runs nothing for a later account of the name', { node: a.node_id, code: told.code });
  });
}

/** Why a call to the joined AIMEAT does not leave, when `node` is the one this computer joined; else null. */
export async function notConnectedRefusal(deps: StoreDeps, ownerGhii: string, node: string): Promise<Refusal | null> {
  const link = await readLink(deps);
  if (link?.state !== 'joined' || link.node_id !== node) return null;
  const page = `${deps.config.baseUrl.replace(/\/+$/, '')}/v1/admin?tab=federation`;
  return refuse(403, 'HOME_ACCOUNT_NOT_CONNECTED', `${ownerGhii} is not connected to an account on ${node}, so nothing runs there in the person's name. `
    + `The administrator of this computer connects their own account with "Connect your account" on ${page}, or with aimeat_admin_federation_join and tier home_account, and allows it on ${link.url}.`);
}
