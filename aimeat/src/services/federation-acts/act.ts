/**
 * @file src/services/federation-acts/act.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node where a person has a member account runs one tool call their home node
 *   forwarded (federation phase 3, decisions V1, V3 and V7 of 2026-12-13). POST /v1/federation/act
 *   (routes/federation-sync/member-act.ts) declares the credential kind 'member-act', which is
 *   memberActRefusal(); the handler then calls runMemberAct().
 *
 *   WHAT IS CHECKED, before anything is read or written, in this order: the request is signed by an
 *   active peer with the key this node holds for it, once (signed-node-request.ts checkNodeRequest,
 *   over wire.ts actSignedFields, so the input cannot change on the way); the person and the acting
 *   agent are that very peer's own; this node holds member accounts for that peer, and lets it sign
 *   its people in (the operator closes forwarding for one peer by closing its sign-ins on the
 *   Federation page); the tool is one that is forwarded (tool-catalog/member-node.ts); the person
 *   has a member account here that this peer manages, made for the home account of the same creation
 *   time (FED-35), and it is not closed.
 *
 *   AS WHOM IT RUNS (V1). As an agent of the member account, never as its owner: the relay agent
 *   (relay-agent.ts), one per agent at home, so the call is recorded under it and the person sees
 *   it among their agents here. Its scopes are what the agent may do at home, narrowed to the scope
 *   list the operator set for that peer when there is one, and without the operator's words. The
 *   call runs with a token of a minute for that agent through the node's own dispatch
 *   (services/node/invoke.ts): every route, gate, scope check and classification of this node
 *   applies, exactly as for a local agent. The token carries `relay` (auth/jwt.ts), so what may not
 *   leave an organism stays here (classification/reader.ts).
 *
 *   THE ANSWER. The tool's result or its refusal, the member account's organisms here (the home
 *   node's map, memberships.ts), and the receipt this node signs over the result (wire.ts). The call
 *   is recorded here as a usage row of the surface `federation` (V7).
 * @structure memberActRefusal() · takeForwardedCall() · runMemberAct() · receiptQueryRefusal()
 * @usage const checked = await memberActRefusal({ config, storage, peers }, req.headers, req.body);
 * @version-history
 *   2026-12-28 — A home computer's call asks the person's permission again when its turn comes, and an account
 *     with its full number of agents answers 409 AGENT_LIMIT with its words (security review portion 89).
 *   2026-12-24 — A home computer's call runs in the account that joined it, within the rights the person gave (home-link/account-access.ts).
 *   2026-12-23 — The usage row of a money charge has the time the receipt signs (security review portion 47, prover round 2).
 *   2026-12-23 — A call that can pace or charge runs once per request id and its receipt is kept for the home to ask
 *     (act-ledger.ts, receiptQueryRefusal); the call's token is made when its turn comes, and a call whose home waits no
 *     more is not run (security review portion 46, F-e8f42fc428, F-479b0b1ee5).
 *   2026-12-22 — A call whose removed relay agent is not all cleared answers 503 RETRY in its receipt and
 *     runs nothing (services/agent/free-name.ts; security review portion 31, round 11).
 *   2026-12-17 — The forwarded tool runs with the member account's name as its owner (services/node/invoke.ts
 *     InvokeArgs.owner): aimeat_organism_list listed no private organism of the member account.
 *   2026-12-16 — A forwarded call of a tool its home node's role does not name is refused, CALL_NOT_IN_ROLE (federation phase D.2).
 *   2026-12-16 — The offerings a call used are recorded under their providers with the home server and its networks
 *     (use-from.ts, federation phase A.4).
 *   2026-12-16 — Money a call is charged is held to the room the person's limit leaves at home (`money_room`), signed in
 *     the receipt (`money`) and written as usage rows for the money statement (federation phase A.3).
 *   2026-12-16 — A call that holds morsels of the person's home balance runs with them lent to the member account,
 *     within the home's settlement room, and the receipt signs what it used (`paced`, federation phase A.2).
 *   2026-12-14 -- A member account that follows its person to a new home renames the relay agents of the person's agents (federation-accounts/moved-notice.ts followRelayAgents; federation phase 4).
 *   2026-12-14 — The persistent identifier: checked against the person's log, and the member account found
 *     by it first; under one address a different identifier is a different person (federation phase 4, 4.1).
 *   v1.0.1 — 2026-12-13 — A member account made for a home account of another creation time runs nothing
 *     (FED-35): a newcomer under a freed home name opened the former person's account (change-prover).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { checkNodeRequest } from '../signed-node-request.js';
import { buildGAII, isValidGHII, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { isMemberNodeTool } from '../../tool-catalog/member-node.js';
import { roleCallsFor } from '../federation/network/role-calls.js';
import { coerceTier, isHomePeer, tierCeiling } from '../federation-record/tiers.js';
import { followMemberAccount, memberAccountsAllowed, sameTime } from '../federation-accounts/account.js';
import { findMemberAccount, findMemberAccountByPerson, FEDERATION_SINCE_KEY, PERSON_PROVIDER } from '../member-account/lookup.js';
import { vouchedPerson } from '../identity-record/person-vouch.js';
import { followRelayAgents } from '../federation-accounts/moved-notice.js';
import type { GHIIRecord } from '../../storage/types/identity.js';
import { intersectScopes } from '../../auth/effective-scopes.js';
import { issueJWT } from '../../auth/jwt.js';
import { OPERATOR_WORDS } from '../permission-ask.js';
import { invokeNodeCapability } from '../node/invoke.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { logger } from '../../utils/logger.js';
import { actSignedFields, actWaitMs, inputHash, receiptQueryFields, signReceipt, type ActBody, type ActReceipt } from '../federation/member-act/wire.js';
import { withoutPress } from './internal/consent.js';
import { keepReceipt, takeCall } from '../federation/member-act/act-ledger.js';
import { PACED_TOOLS, withLentHold } from '../federation/member-act/pacing.js';
import { ensureRelayAgent, relayAgentName } from '../federation/member-act/relay-agent.js';
import { AgentLimitError } from '../agent/agent-limit.js';
import { NameNotReadyError } from '../agent/free-name.js';
import { withMemberMoney } from '../federation/member-act/money.js';
import { recordUsesFrom } from '../federation/member-act/use-from.js';
import { networkRelations } from '../federation/network/relations.js';
import { addMoneyUse, utcDayOf } from '../federation-record/use-counter.js';
import { homeAccountFor, noteHomeAccountUse, type HomeAccount } from '../home-link/account-access.js';
import { homeAccountInput, homeAccountWords, wordsOfCall } from '../home-link-record/account-rights.js';
import { memberOrganisms, noticeDepsOf, sendMembershipNotice } from '../federation/member-act/memberships.js';
import { type MemberOrganism } from '../member-account/memberships.js';

type Refusal = { ok: false; status: number; code: string; message: string; details?: unknown };

export interface CheckedAct {
  body: ActBody;
  peer: PeerInfo;
  /** The member account here: its owner name and its GHII. */
  account: { name: string; ghii: string };
  /** The home node's signature over the request, kept with the usage row. */
  homeSignature: string;
  /** Epoch ms when the home stops waiting for the answer: a call still in the queue then is not run. */
  deadline?: number;
  /** A home computer's call: `account` is the person's own account here, within the rights they gave. */
  home?: HomeAccount;
}

interface ActDeps { config: AimeatConfig; storage: Storage; peers: ReadonlyMap<string, PeerInfo> | undefined }

/** Does this node let `peer` sign its people in? The same questions a member's sign-in asks. */
function signInsOpenFor(config: Pick<AimeatConfig, 'federationAuthPolicy'>, peer: PeerInfo): boolean {
  if (config.federationAuthPolicy === 'disabled') return false;
  if (config.federationAuthPolicy === 'specific_peers' && !peer.allowFederatedAuth) return false;
  return tierCeiling(coerceTier(peer.tier)).allowFederatedAuth;
}

/** The forwarded call a peer may make, or the refusal. Nothing is read beyond what each step needs. */
export async function memberActRefusal(
  deps: ActDeps, headers: Record<string, string | string[] | undefined>, body: ActBody,
): Promise<{ ok: true; act: CheckedAct } | Refusal> {
  const received = Date.now();
  const given = headers['x-signature'];
  const homeSignature = Array.isArray(given) ? given[0] ?? '' : given ?? '';
  const ghii = body.ghii.trim().toLowerCase();
  if (!isValidGHII(ghii)) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: 'ghii is a person of the node that sends the call: <account>@<node id>.' };
  const homeNode = ghii.slice(ghii.lastIndexOf('@') + 1);
  let peer: PeerInfo | undefined;
  const checked = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields: actSignedFields(body),
    keyOf: (source) => {
      const p = deps.peers?.get(source);
      if (!p || p.status !== 'active' || !p.publicKey) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node forwards a call here.' };
      if (source !== homeNode) return { ok: false, status: 403, code: 'NOT_THEIR_PERSON', message: 'A node forwards calls only for its own people.' };
      peer = p;
      return { publicKey: p.publicKey, pqPublicKey: p.pqPublicKey ?? null, pqPinnedAt: p.pqPinnedAt ?? null };
    },
    missingMessage: 'A forwarded call is signed by the home node (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The forwarded call is not signed with the key this node holds for that peer, or its input changed on the way.',
  });
  if (!checked.ok) return checked;
  if (!peer) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node forwards a call here.' };
  // The acting agent is the person's own: their GAII at home, or the person in person.
  if (ownerGhiiOf(body.agent) !== ghii) {
    return { ok: false, status: 403, code: 'NOT_THEIR_AGENT', message: 'The acting agent is not an agent of the person the call names.' };
  }
  // A person's own computer has no member accounts: it acts in the account that joined it, when the
  // person let it (services/home-link/account-access.ts), and this node's own balance paces the call.
  if (isHomePeer(peer)) {
    const at = await homeAccountFor(deps, peer, { ghii, created_at: body.ghii_created_at, tool: body.tool, input: body.input });
    if (!at.ok) return at;
    const { pacing_hold: _hold, money_room: _room, ...own } = body;
    void _hold; void _room;
    return { ok: true, act: {
      body: { ...own, ghii, input: homeAccountInput(body.tool, body.input) }, peer, home: at.home,
      account: { name: localAccountName(at.home.ownerGhii), ghii: at.home.ownerGhii }, homeSignature, deadline: received + actWaitMs(headers),
    } };
  }
  if (!memberAccountsAllowed(deps.config, peer) || !signInsOpenFor(deps.config, peer)) {
    return { ok: false, status: 403, code: 'FORWARDING_CLOSED', message: `${deps.config.nodeId} does not run calls for the people of ${peer.nodeId}. Its operator allows member accounts and sign-ins for that server on the Federation page.` };
  }
  if (!isMemberNodeTool(body.tool)) {
    return { ok: false, status: 400, code: 'NOT_FORWARDED', message: `${body.tool} is not one of the tools a home node forwards; the person uses it on their home node.` };
  }
  // A role that names its calls lets its node's people call only those tools here (federation phase D.2).
  const allowed = await roleCallsFor(deps.storage, deps.config.nodeId, peer.nodeId);
  if (allowed && !allowed.includes(body.tool)) {
    return { ok: false, status: 403, code: 'CALL_NOT_IN_ROLE', message: `The people of ${peer.nodeId} may call here only what its role in the network names: ${allowed.join(', ') || 'nothing'}.` };
  }
  // The persistent identifier, when the home sends it, is checked against the person's log: this
  // home is their home now (federation phase 4, services/identity-record/person-vouch.ts). The member
  // account is found by it first, and follows the person to a new address or home.
  let found: GHIIRecord | null = null;
  if (body.person_id) {
    const vouched = await vouchedPerson({ storage: deps.storage, config: deps.config }, { peer: { nodeId: peer.nodeId, url: peer.url, publicKey: peer.publicKey }, personId: body.person_id, ghii });
    if (!vouched.ok) return vouched;
    const byPerson = await findMemberAccountByPerson(deps.storage, body.person_id);
    const byPersonOwner = byPerson ? await deps.storage.getOwner(byPerson.ownerName) : null;
    if (byPerson && byPersonOwner) {
      const moved = byPersonOwner.managedBy !== `federation:${peer.nodeId}`;
      found = await followMemberAccount(deps.storage, byPerson, byPersonOwner, peer.nodeId, { ghii, since: body.ghii_created_at });
      if (moved) await followRelayAgents(deps, byPerson.ownerName, peer.nodeId, vouched.state.agentMoves);
      // A person who moved their home: the new home learns which teams they are in here.
      const notices = moved ? noticeDepsOf(deps.storage) : undefined;
      if (notices) void sendMembershipNotice(notices, found.ghii);
    }
  }
  found = found ?? await findMemberAccount(deps.storage, ghii);
  const heldPerson = found?.externalIdentities?.[PERSON_PROVIDER];
  if (found && body.person_id && heldPerson && heldPerson !== body.person_id) {
    return { ok: false, status: 404, code: 'NO_MEMBER_ACCOUNT', message: `${ghii} has no member account of their own on ${deps.config.nodeId} yet. They get one by signing in here once with their home account.` };
  }
  const owner = found ? await deps.storage.getOwner(found.ownerName) : null;
  if (!found || !owner || owner.managedBy !== `federation:${peer.nodeId}`) {
    return { ok: false, status: 404, code: 'NO_MEMBER_ACCOUNT', message: `${ghii} has no member account on ${deps.config.nodeId}. They get one by signing in here once with their home account.` };
  }
  // The account was made for a home account made at another time: the name was freed at home and
  // somebody else holds it now, so this account is not theirs (FED-35). Their own sign-in here
  // closes it and makes them one of their own; until then nothing runs in it.
  if (!(body.person_id && heldPerson) && sameTime(found.externalIdentities?.[FEDERATION_SINCE_KEY], body.ghii_created_at) === false) {
    return { ok: false, status: 404, code: 'NO_MEMBER_ACCOUNT', message: `${ghii} has no member account of their own on ${deps.config.nodeId} yet. They get one by signing in here once with their home account.` };
  }
  if (owner.disabledAt) {
    return { ok: false, status: 403, code: 'ACCOUNT_DISABLED', message: `The member account of ${ghii} on ${deps.config.nodeId} is closed, so nothing runs in its name.` };
  }
  return {
    ok: true,
    act: {
      body: { ...body, ghii }, peer, account: { name: owner.name, ghii: found.ghii }, homeSignature,
      deadline: received + actWaitMs(headers),
    },
  };
}

/**
 * Mark a checked call that can pace or charge as taken; false when a call with its id was taken before, so a
 * call its home asks about later (act-ledger.ts) never runs twice. A call that can use nothing keeps no record.
 */
export async function takeForwardedCall(storage: Storage, act: CheckedAct): Promise<boolean> {
  const { body, peer, account } = act;
  if (!PACED_TOOLS.has(body.tool)) return true;
  return takeCall(storage, {
    request_id: body.request_id, home: peer.nodeId, account: account.ghii, ghii: body.ghii, agent: body.agent, tool: body.tool,
    hold: body.pacing_hold ?? 0, day: utcDayOf(),
  });
}

/** What the agent may do here: the home scopes, within the peer's list when the operator set one, without operator words. */
function narrowedScopes(body: ActBody, peer: PeerInfo): string[] {
  const ceiling = peer.federationAuthScopes?.length ? peer.federationAuthScopes : null;
  const scopes = ceiling ? intersectScopes(body.scopes, ceiling) : [...body.scopes];
  return [...new Set(scopes)].filter(s => !OPERATOR_WORDS.includes(s)).sort();
}

export interface ActAnswer {
  ok: boolean;
  status: number;
  result?: unknown;
  error?: { code: string; message: string; details?: unknown };
  memberships: MemberOrganism[];
  receipt: ActReceipt;
}

/** How long the token the call runs with lives. The call itself is bounded by the request. */
const ACT_TOKEN_SECONDS = 60;

/** Run the checked call as the member account's relay agent, and sign the receipt. */
export async function runMemberAct(deps: { config: AimeatConfig; storage: Storage }, act: CheckedAct): Promise<ActAnswer> {
  const { config, storage } = deps;
  const { body, peer, account, home } = act;
  const started = Date.now();
  const scopes = home ? homeAccountWords(home.rights, body.scopes) : narrowedScopes(body, peer);
  const relay = { name: relayAgentName(body.agent), gaii: buildGAII(relayAgentName(body.agent), account.name, config.nodeId) };
  // A removed relay agent that is not all cleared makes no new one yet, and an account with its full number of
  // agents makes none: the call is refused with the reason, and goes home signed.
  const waits = await ensureRelayAgent(storage, config, { account: account.name, homeAgent: body.agent, homeNode: peer.nodeId, scopes,
    ...(home ? { description: `Acts here for ${body.agent}, from your home computer "${home.name}". To stop it, end the permission of that computer in the Data Wallet; removed here, it comes back with that agent's next request.` } : {}) })
    .then(() => null, (err: unknown) => { if (err instanceof NameNotReadyError || err instanceof AgentLimitError) return err; throw err; });
  // Run when the call's turn comes. The token is made here, so a call that waited in the queue has its whole
  // minute. The person may have ended a home computer's permission, or turned a right off, while the call waited:
  // it is asked again, and the token has the words of the rights as they are now.
  let endedMeanwhile = false;
  const runNow = async (): ReturnType<typeof invokeNodeCapability> => {
    let words = scopes;
    if (home) {
      const at = await homeAccountFor(deps, peer, { ghii: body.ghii, created_at: body.ghii_created_at, tool: body.tool, input: body.input });
      endedMeanwhile = !at.ok || at.home.ownerGhii !== account.ghii;
      if (!at.ok) return at;
      if (endedMeanwhile) return { ok: false, status: 403, code: 'HOME_ACCOUNT_NOT_CONNECTED', message: `This computer joined another account on ${config.nodeId} while the call waited, so the call was not run.` };
      words = wordsOfCall(body.tool, at.home.rights, homeAccountWords(at.home.rights, body.scopes));
    }
    const bearer = await issueJWT({ sub: relay.gaii, owner: account.name, node: config.nodeId, roles: ['agent'], scopes: words, relay: peer.nodeId }, ACT_TOKEN_SECONDS);
    return invokeNodeCapability(config, { id: body.tool, input: body.input, bearer, agentName: relay.name, owner: account.name });
  };
  // A hold the home sent is lent to the member account for the call, within the room the settlement
  // ceiling leaves that home today; what the call used goes in the receipt (federation phase A.2).
  const hold = body.pacing_hold ?? 0;
  // Money the call is charged is collected for the receipt and held to the person's room at home (phase A.3).
  const ran = waits
    ? { refused: true as const, status: waits.status, code: waits.code, message: waits.message }
    : await withLentHold({ config, storage }, { accountGhii: account.ghii, home: peer.nodeId, hold, requestId: body.request_id, ...(act.deadline !== undefined ? { deadline: act.deadline } : {}) },
      () => withMemberMoney({ relayGaii: relay.gaii, home: peer.nodeId, requestId: body.request_id, room: body.money_room ?? null, noMoney: !!home }, runNow));
  const out: Awaited<ReturnType<typeof invokeNodeCapability>> = ran.refused
    ? { ok: false, status: ran.status, code: ran.code, message: ran.message }
    : ran.result.result;
  const paced = ran.refused ? 0 : ran.paced;
  const charges = ran.refused ? [] : ran.result.charges;
  const uses = ran.refused ? [] : ran.result.uses;
  // A refusal goes back with its code and words; an allow address of THIS node's would send the
  // person to a page that is not theirs to use, so it is left out of what goes home.
  const error = out.ok ? undefined : {
    code: out.code, message: out.message,
    ...(out.details && typeof out.details === 'object' ? { details: withoutPress(out.details) } : {}),
  };
  const status = out.ok ? (out.status ?? 200) : out.status;
  const result = out.ok ? out.result : null;
  const key = await storage.getNodeKey();
  if (!key?.privateKey) throw new Error('This node has no signing key');
  const receipt = await signReceipt(key.privateKey, {
    request_id: body.request_id, node: config.nodeId, home: peer.nodeId, ghii: body.ghii, agent: body.agent,
    tool: body.tool, status, result_hash: inputHash(out.ok ? result : error), at: new Date().toISOString(),
    ...(hold > 0 ? { paced } : {}),
    ...(charges.length ? { money: charges } : {}),
  });
  // Kept for a home that stopped waiting and asks later how the call ended (act-ledger.ts).
  if (PACED_TOOLS.has(body.tool)) {
    try {
      await keepReceipt(storage, peer.nodeId, account.ghii, receipt);
    } catch (err) {
      logger.error('The receipt of a forwarded call could not be kept', { home: peer.nodeId, requestId: body.request_id, error: (err as Error).message });
    }
  }
  recordUsageCall({
    ownerGhii: account.ghii, actorGaii: relay.gaii, actorKind: 'agent', surface: 'federation',
    coordinate: `${body.tool}@${peer.nodeId}`, outcome: out.ok ? 'ok' : status === 403 || status === 401 ? 'refused' : 'error',
    reason: out.ok ? '' : out.code, durationMs: Date.now() - started,
    ...(paced > 0 ? { chargedUnits: paced, unit: 'morsels' } : {}),
    meta: { request_id: body.request_id, direction: 'in', home_agent: body.agent, home_signature: act.homeSignature, receipt_signature: receipt.signature, ...(hold > 0 ? { pacing_hold: hold, paced } : {}) },
  });
  // Each money charge is one usage row the money statement lists, and the day's counter for the home. It has
  // the time the receipt signs, as the home's own row does, so both servers count it in one period.
  for (const c of charges) {
    recordUsageCall({
      ownerGhii: account.ghii, actorGaii: relay.gaii, actorKind: 'agent', surface: 'federation', ts: receipt.at,
      coordinate: `money:${body.tool}@${peer.nodeId}`, outcome: 'ok', reason: '', chargedUnits: c.amount, unit: 'money', currency: c.currency,
      meta: { tracking_code: c.id, direction: 'in', call: body.request_id },
    });
    await addMoneyUse(storage, { peer: peer.nodeId, day: utcDayOf(), direction: 'in', currency: c.currency, amount: c.amount });
  }
  // The providers whose offerings the call used learn which server and networks it came from (phase A.4).
  // A home computer is the person's own, so the use is the account's.
  if (uses.length && !home) {
    try {
      const networks = (await networkRelations(storage, config, peer.nodeId)).map(p => p.ref.network);
      await recordUsesFrom(storage, peer.nodeId, networks, uses);
    } catch (err) {
      logger.warn('Where a forwarded call came from could not be recorded', { home: peer.nodeId, error: (err as Error).message });
    }
  }
  if (home && !endedMeanwhile) {
    await noteHomeAccountUse({ storage }, home).catch(err => logger.warn('home-link: the last use of a home account could not be written', { error: (err as Error).message }));
  }
  logger.info(home ? 'A home computer\'s call ran in its person\'s account' : 'A forwarded call ran for a member account', { home: peer.nodeId, tool: body.tool, ok: out.ok, status });
  const memberships = await memberOrganisms(storage, account.name);
  return out.ok
    ? { ok: true, status, result, memberships, receipt }
    : { ok: false, status, error, memberships, receipt };
}

/** The question of a home about the receipt of a call it sent (POST /v1/federation/act/receipt). */
export interface ReceiptQuery { home: string; requestId: string }

/**
 * An active peer's signed question how a call it forwarded here ended, or the refusal. It is answered for
 * the calls of that very peer alone: the ledger's key names the home (act-ledger.ts receiptOf).
 */
export async function receiptQueryRefusal(
  deps: Pick<ActDeps, 'config' | 'peers'>, headers: Record<string, string | string[] | undefined>, body: { request_id: string },
): Promise<{ ok: true; query: ReceiptQuery } | Refusal> {
  const checked = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields: receiptQueryFields(body.request_id),
    keyOf: (source) => {
      const p = deps.peers?.get(source);
      if (!p || p.status !== 'active' || !p.publicKey) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node asks about a call it forwarded here.' };
      return { publicKey: p.publicKey, pqPublicKey: p.pqPublicKey ?? null, pqPinnedAt: p.pqPinnedAt ?? null };
    },
    missingMessage: 'The question about a forwarded call is signed by the home node (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The question is not signed with the key this node holds for that peer.',
  });
  if (!checked.ok) return checked;
  return { ok: true, query: { home: checked.nodeId, requestId: body.request_id } };
}
