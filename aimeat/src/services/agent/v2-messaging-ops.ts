/**
 * @file src/services/agent/v2-messaging-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AUTHORISED operations behind Agent v2 messaging: validate, resolve, refuse, then
 *   act. Every door calls these — the REST route, the node MCP tool, the connector tool and the CLI
 *   dispatch — so the fences are written once.
 *
 *   WHY THIS FILE EXISTS AND NOT JUST THE ROUTE. A tool that reaches storage directly is a second
 *   implementation of the same capability, and this repository has already paid for that three
 *   times inside one MCP tool: `aimeat_memory_write` had its schema locks, its write target and its
 *   provenance each fixed once, in one place, while the other surface kept the old behaviour. The
 *   split here is deliberate: agent-v2-messaging.ts is the MECHANISM (store the turn, notify), this
 *   file is the DECISION (may this principal do that, to that recipient), and a door is a shape.
 *
 *   A REFUSAL IS DATA, NOT AN EXCEPTION. Each operation answers `{ ok: false, status, code,
 *   message }`, because the four doors present a refusal four different ways — a status code, an
 *   MCP isError, a CLI exit — and a thrown error would make each of them guess which one this was.
 *
 * @structure OpResult · resolveRecipient() · sendTurn() · turnReadScope() · listTurns() · readTurns() · getTurn() ·
 *   setPushTarget() · listPushTargets() · pushTargetFor() · deletePushTarget()
 * @usage const out = await sendTurn(storage, config, req.auth!, req.body);
 * @version-history
 *   2026-12-26 — sendTurn takes `opensTask` for the message that made a task over A2A (security review
 *     portion 62, CA3).
 *   2026-12-26 — setPushTarget takes the task a target is for (`forTask`), so the A2A registration stores
 *     its row once (security review portion 62).
 *   2026-12-25 — setPushTarget stores the token and the credentials sealed with the node's data key, and a
 *     read opens the token it answers (outbound-secrets.ts; security review portion 61b, F-7edfe092d0).
 *   2026-12-25 — A delivery target is stored only while the account it is for stands (security review
 *     portion 58, C1).
 *   2026-12-23 — An agent that reads the account holder's own turns writes the owner's feed line
 *     (security review portion 38, F-910faa33af).
 *   2026-12-22 — setPushTarget refuses an address this node may not call (400 INVALID_PUSH_CONFIG with the
 *     reason), as the agent webhook does (security review portion 32, C8).
 *   2026-12-16 — readTurns: the body of listTurns after its limit clamp, so the A2A Task history reads
 *     turns by both rules (turnReadScope and the stop cut) and a stopped agent no longer reads there the
 *     turns sent to it after its stop (security review portion 21, coherence C2). listTurns answers as before.
 *   2026-12-16 — turnReadScope reads the owner's agents through loadOwnerAgents (services/owner-scope/owner-identity.ts),
 *     once per read scope (check:owner-agent-reads).
 *   2026-12-16 — listTurns and getTurn answer a caller only the turns turnReadScope admits: its own, an
 *     agent's with agent:write, the owner's with messages:read-as-owner; the account holder in person
 *     and an app grant every turn. Any principal holding messages:read read every turn of the account
 *     before (F-9acf308bd5). A stopped agent's own list ends at its stop, and a turn sent to it after
 *     is refused AGENT_STOPPED (services/agent/own-work-reads.ts, coherence C5). pushTargetFor: one
 *     target by its id under the list's rule, for the A2A read (coherence C2). Security review portion 19.
 *   2026-12-16 — setPushTarget records who registered the target and when that credential was issued
 *     (registrantOf), on a new target and on a replace; Principal carries the token's iat and iatMs.
 *     A key rotation or a migration then ends only the targets the agent's old credential registered
 *     (services/agent/credential-cut.ts; Lifecycle Central decision of 2026-12-16, security review
 *     portion 19).
 *   v1.1.0 — 2026-12-12 — An agent holding agent:write may set, list and remove another agent's delivery
 *     targets on the same account (mayManageTargetsOf), so the person's own AI wires up an agent in a
 *     conversation; a replace by id is refused when the row belongs to a principal the caller may not
 *     manage, which an agent naming a sibling's id could do before.
 *   v1.0.1 — 2026-11-15 — The cross-account refusal says "Agent messages carry turns", not "This road carries turns".
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V4).
 *   v1.0.1 — 2026-09-26 — resolveRecipient names the recipient's account with localAccountName, so a
 *     principal of another node that shares the owner's name is cross-owner (secaudit 2026-09, F-1).
 *   v1.0.2 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AgentV2MessageRecord, AgentV2PushConfigRecord } from '../../storage/interface.js';
import { resolveIdentity, localAccountName, isGEAI, isOwnerInPerson, isValidGAII, isSameOwner, ownerGhiiOf } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { accountsNow } from '../account/late-write.js';
import { credentialKind } from '../caller-facts.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { ownTurnsWhileStopped, ownTurnHeld, ownWaitsRefusal } from './own-work-reads.js';
import { tokenIssuedAt } from '../../auth/credential-age.js';
import { validateMessageInput, validatePushConfigInput, publicPushConfig } from '../../models/agent-v2-message.js';
import { sendAgentV2Message } from '../agent-messages/v2-messaging.js';
import { sealPushSecret, withOpenToken } from '../agent-messages/outbound-secrets.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { validateOutboundUrl } from '../../utils/url-validator.js';

/** What every door is authenticated as. The same shape `req.auth` carries. */
export interface Principal {
  sub: string;
  owner: string;
  roles: string[];
  /** The caller's permission words; a sibling's delivery targets need agent:write (mayManageTargetsOf). */
  scopes?: string[];
  /** The credential's issue time, as a verified token carries it (seconds, and milliseconds where the
   *  token has `iat_ms`). A delivery target records it (registrantOf). */
  iat?: number;
  iatMs?: number;
}

/**
 * Who registers a delivery target, as the target records it: the caller's resolved identity, and when
 * the credential it acts on was issued. A key rotation or a migration ends every credential of the
 * agent issued before its `credentialsValidAfter` stamp (auth/agent-alive.ts), and the targets whose
 * credential it ended go with them (services/agent/credential-cut.ts). The issue time is the one fact
 * every agent credential carries: an MCP OAuth access token has no session row and no key id, and an
 * agent may hold several credentials at once, so a session id or the key on record would miss some.
 * A caller whose credential time this door does not carry is recorded at the registration instant,
 * which is never earlier than the credential's issue, so the cut still tells a credential it ended
 * from one issued after it.
 */
function registrantOf(auth: Principal, self: string, now: string): Pick<AgentV2PushConfigRecord, 'registeredBy' | 'registeredCredentialIssuedAt'> {
  const issued = tokenIssuedAt(auth);
  return { registeredBy: self, registeredCredentialIssuedAt: issued ? new Date(issued.ms).toISOString() : now };
}

export type OpResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

/** The largest page a listing answers with, whatever was asked for. */
const MAX_LIST_LIMIT = 200;

/**
 * Is `principal` a real principal of `owner` on this node? Three shapes qualify: the owner's own
 * GHII, one of their agents, one of their ecosystem apps.
 *
 * THE OWNER SEGMENT IS CHECKED FIRST, so a principal on somebody else's account is answered as
 * cross-owner rather than as "no such thing" — the second answer is a membership oracle, and this
 * door would otherwise let anyone enumerate another account's agents one guess at a time.
 *
 * And it is a LOOKUP, not a parse: a well-formed identity naming the right owner is not evidence
 * that the principal exists, and a turn addressed to an agent nobody created is a turn nothing will
 * ever read, reported as accepted.
 */
export async function resolveRecipient(
  storage: Storage, nodeId: string, owner: string, principal: string,
): Promise<OpResult<string>> {
  // The account comes from localAccountName, which keeps an identity of another node whole, so a
  // principal elsewhere that shares the owner's name is answered as cross-owner.
  const account = principal.includes('@') ? localAccountName(principal) : '';
  if (!account) {
    return { ok: false, status: 400, code: 'INVALID_RECIPIENT', message: `${principal} is not an identity this node can address.` };
  }
  if (account !== owner) {
    return {
      ok: false, status: 403, code: 'ACCESS_DENIED',
      message: 'Agent messages carry turns between principals of one account. To reach another person, use a direct message.',
    };
  }
  const exists = principal === `${owner}@${nodeId}`
    || (isGEAI(principal) ? !!(await storage.getEcosystemApp(principal)) : !!(await storage.getAgent(principal)));
  if (!exists) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: `No principal named ${principal} on this account. List them with GET /v1/agents.` };
  }
  return { ok: true, value: principal };
}

/**
 * Send one turn. The body is whatever the endpoint received, unvalidated. `opensTask`: the same message
 * was just stored as the task the turn is filed on, so the turn takes the metadata the task took.
 */
export async function sendTurn(
  storage: Storage, config: AimeatConfig, auth: Principal, body: unknown, opts: { opensTask?: boolean } = {},
): Promise<OpResult<AgentV2MessageRecord>> {
  const parsed = validateMessageInput(body, opts);
  if (!parsed.ok || !parsed.message) {
    return {
      ok: false, status: 400, code: 'INVALID_MESSAGE',
      message: 'This turn cannot be sent as written. Every defect is listed in details.defects; fix them and send it again.',
      details: { defects: parsed.defects },
    };
  }
  const input = parsed.message;
  const recipient = await resolveRecipient(storage, config.nodeId, auth.owner, input.to);
  if (!recipient.ok) return recipient;

  // A taskId is an ADDRESS, so it is checked the same way a recipient is: a turn filed against a
  // task that does not exist is a turn nobody reading that task will ever find, reported as sent.
  if (input.taskId) {
    const task = await storage.getAgentV2Task(auth.owner, input.taskId);
    if (!task) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: `No task ${input.taskId} on this account.` };
    }
  }

  const message = await sendAgentV2Message(storage, {
    owner: auth.owner,
    from: resolveIdentity(auth, config.nodeId),
    to: input.to,
    role: input.role,
    parts: input.parts,
    contextId: input.contextId,
    taskId: input.taskId,
    metadata: input.metadata,
  }, config);
  return { ok: true, value: message };
}

export interface TurnFilter {
  context_id?: string;
  task_id?: string;
  to?: string;
  from?: string;
  since?: string;
  limit?: number;
}

/**
 * WHOSE TURNS A CALLER READS: null for every turn of the account, or the principals a turn must name as
 * its sender or recipient. The rule the classic surface asks for an agent's work (security review
 * portion 19, F-9acf308bd5; until 2026-12-16 any principal of the account holding messages:read read
 * every turn of it):
 *   - the account holder in person, and an app grant (it acts as the owner, and messages:read is its
 *     word for the owner's mail; services/owner/mailbox-reads.ts): every turn;
 *   - any other caller: the turns it sent or received;
 *   - an agent holding agent:write, the word that already stops, starts and re-routes another agent of
 *     the same owner (mayManageTargetsOf, task-rules.ts mayManageSiblingTasks): also every turn another
 *     agent of the owner sent or received;
 *   - an agent holding messages:read-as-owner: also the owner's own turns, which on an agent
 *     `messages:read` does not reach (utils/scope-coverage.ts).
 * An ecosystem app and a visitor read their own turns only.
 */
export async function turnReadScope(storage: Storage, config: AimeatConfig, auth: Principal): Promise<string[] | null> {
  if (isOwnerInPerson(auth) || credentialKind(auth) === 'app') return null;
  const self = resolveIdentity(auth, config.nodeId);
  const parties = [self];
  if (credentialKind(auth) !== 'agent' || !isValidGAII(self) || isGEAI(self)) return parties;
  const scopes = Array.isArray(auth.scopes) ? auth.scopes : [];
  if (scopeIsCovered(scopes, 'messages:read-as-owner')) {
    // The owner's feed line of an agent admitted on the word (services/ai-standing/use.ts).
    noteStandingUse(self, ['messages:read-as-owner']);
    parties.push(ownerGhiiOf(self));
  }
  if (scopeIsCovered(scopes, 'agent:write')) {
    for (const agent of await loadOwnerAgents(storage, auth.owner)) {
      if (agent.gaii !== self && isSameOwner(self, agent.gaii)) parties.push(agent.gaii);
    }
  }
  return parties;
}

/** The refusal of a turn the caller may not read, naming the words that would let it. */
const TURN_NOT_YOURS = {
  ok: false as const, status: 403, code: 'ACCESS_DENIED',
  message: 'This turn is between other principals of this account. An agent reads the turns it sent or received; another agent\'s turns need agent:write, and the account holder\'s own turns need messages:read-as-owner. The account holder gives these on the agent\'s page.',
};

export async function listTurns(
  storage: Storage, config: AimeatConfig, auth: Principal, filter: TurnFilter,
): Promise<OpResult<AgentV2MessageRecord[]> & { agentStopped?: boolean }> {
  const raw = Number(filter.limit ?? 50);
  const limit = Number.isFinite(raw) ? Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(raw))) : 50;
  const own = await readTurns(storage, config, auth, { ...filter, limit });
  return { ok: true, value: own.turns, ...(own.agentStopped ? { agentStopped: true } : {}) };
}

/**
 * The turns a caller reads, by the two rules every read of turns asks: the turns turnReadScope admits,
 * and, for a stopped agent's own read, only those from before its stop (services/agent/own-work-reads.ts,
 * start point 9). `filter.limit` is taken as given; listTurns clamps it first. `scope` is turnReadScope's
 * answer when the caller already has it (the A2A handler asks it once per request). listTurns and the A2A
 * Task history read through this (coherence C2: the history asked the first rule only).
 */
export async function readTurns(
  storage: Storage, config: AimeatConfig, auth: Principal, filter: TurnFilter, scope?: string[] | null,
): Promise<{ turns: AgentV2MessageRecord[]; agentStopped: boolean }> {
  const parties = scope === undefined ? await turnReadScope(storage, config, auth) : scope;
  const messages = await storage.listAgentV2Messages(auth.owner, {
    contextId: filter.context_id, taskId: filter.task_id,
    to: filter.to, from: filter.from, since: filter.since, limit: filter.limit,
    ...(parties ? { involving: parties } : {}),
  });
  return ownTurnsWhileStopped(storage, resolveIdentity(auth, config.nodeId), messages);
}

export async function getTurn(storage: Storage, config: AimeatConfig, auth: Principal, messageId: string): Promise<OpResult<AgentV2MessageRecord>> {
  const message = await storage.getAgentV2Message(auth.owner, messageId);
  if (!message) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such turn on this account.' };
  const scope = await turnReadScope(storage, config, auth);
  if (scope && !scope.includes(message.from) && !scope.includes(message.to)) return TURN_NOT_YOURS;
  if (await ownTurnHeld(storage, resolveIdentity(auth, config.nodeId), message)) return { ok: false, ...ownWaitsRefusal('turn') };
  return { ok: true, value: message };
}

export interface PushTargetResult {
  config: ReturnType<typeof publicPushConfig>;
  /** Whether this call created it, so a door can answer 201 rather than 200. */
  created: boolean;
}

/**
 * May this caller manage the delivery targets of `target`, another principal of the same account?
 * The account holder in person may, for any principal. Another AGENT of the same owner may for an
 * agent when it holds `agent:write`: the word that already stops, starts and re-routes that agent
 * (task-rules.ts mayManageSiblingTasks), so the person's own AI can wire up an agent in a conversation.
 * Never for the owner, an ecosystem app or a principal of another owner.
 */
function mayManageTargetsOf(auth: Principal, self: string, target: string): boolean {
  if (target === self) return true;
  if (isOwnerInPerson(auth)) return true;
  if (!isValidGAII(self) || !isValidGAII(target) || isGEAI(target) || !isSameOwner(self, target)) return false;
  return Array.isArray(auth.scopes) && scopeIsCovered(auth.scopes, 'agent:write');
}

/**
 * Register or replace a delivery target.
 *
 * A principal may register one for ITSELF; the account holder may register one for any principal on
 * the account, which is how a person wires up an agent that is not running yet; and an agent holding
 * `agent:write` may register one for another agent of the same owner (mayManageTargetsOf).
 */
export async function setPushTarget(
  storage: Storage, config: AimeatConfig, auth: Principal, body: unknown,
  /** The one task the target is for (services/a2a/handler.ts). Without it a new target hears every task. */
  forTask?: string,
): Promise<OpResult<PushTargetResult>> {
  const parsed = validatePushConfigInput(body);
  if (!parsed.ok || !parsed.config) {
    return {
      ok: false, status: 400, code: 'INVALID_PUSH_CONFIG',
      message: 'This delivery target cannot be registered as written. Every defect is listed in details.defects.',
      details: { defects: parsed.defects },
    };
  }
  const input = parsed.config;
  const self = resolveIdentity(auth, config.nodeId);
  const asked = (body && typeof body === 'object' && typeof (body as Record<string, unknown>).principal === 'string')
    ? ((body as Record<string, string>).principal).trim() : '';
  const target = asked !== '' ? asked : self;

  if (!mayManageTargetsOf(auth, self, target)) {
    return {
      ok: false, status: 403, code: 'ACCESS_DENIED',
      message: 'A principal may register a delivery target for itself. For another principal it is the account holder’s to do, or another agent of the same owner’s that holds agent:write.',
    };
  }
  const accounts = await accountsNow(storage, self, [target]);
  const recipient = await resolveRecipient(storage, config.nodeId, auth.owner, target);
  if (!recipient.ok) return recipient;

  // A SUPPLIED ID MUST ALREADY BE THIS ACCOUNT'S. The store upserts on the id alone, so a caller
  // naming an id that belongs to somebody else would OVERWRITE their delivery target — a
  // cross-owner write dressed as a configuration change, and the read that would have caught it is
  // exactly the one being skipped.
  const existing = input.id ? await storage.getAgentV2PushConfig(auth.owner, input.id) : null;
  if (input.id && !existing) {
    return {
      ok: false, status: 409, code: 'ID_NOT_AVAILABLE',
      message: 'An id you send must be one already registered on this account. Omit `id` to be assigned one.',
    };
  }
  // A replace changes the row the id names: the caller must be one who may manage the targets of the
  // principal that row belongs to now. With no principal named, the row stays that principal's, so a
  // replace never moves another agent's target to the caller.
  if (existing && !mayManageTargetsOf(auth, self, existing.principal)) {
    return {
      ok: false, status: 403, code: 'ACCESS_DENIED',
      message: 'That delivery target belongs to another principal on this account.',
    };
  }
  const holder = existing && asked === '' ? existing.principal : target;

  // The address rule the send applies (utils/url-validator.ts), asked now, so the caller hears at once
  // that this node will never call it, as PUT /v1/agents/:name/webhook answers. A name that does not
  // resolve today is kept: a target may be registered before its host is up, and every send asks again.
  const address = await validateOutboundUrl(input.url);
  if (!address.valid && !/^DNS resolution/.test(address.reason ?? '')) {
    const reason = `This node may not call that address: ${address.reason ?? 'the address is not allowed'}.`;
    return {
      ok: false, status: 400, code: 'INVALID_PUSH_CONFIG', message: `This delivery target cannot be registered. ${reason}`,
      details: { defects: [{ field: 'url', reason }] },
    };
  }

  const now = new Date().toISOString();
  const id = existing?.id ?? randomUUID();
  const record: AgentV2PushConfigRecord = {
    id,
    principal: holder,
    // The REST and MCP registrations never bind a target to a task; the A2A one names it.
    taskId: forTask ?? existing?.taskId ?? null,
    owner: auth.owner,
    url: input.url,
    // Both secrets are stored sealed with the node's data key (outbound-secrets.ts).
    token: sealPushSecret(config, id, 'token', input.token),
    authSchemes: input.schemes,
    // Omitting credentials on a replace CLEARS them rather than keeping the old secret. A caller
    // that has stopped sending one has said something, and quietly continuing to send the previous
    // secret to a URL they may also have changed is the wrong reading of it.
    authCredentials: sealPushSecret(config, id, 'credentials', input.credentials),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastSuccessAt: existing?.lastSuccessAt ?? null,
    lastFailureAt: null,
    failCount: 0,
    disabledAt: null,
    // A replace is a registration too: the replacer chose the address from now on.
    ...registrantOf(auth, self, now),
  };
  await accounts.write(() => storage.upsertAgentV2PushConfig(record));
  return { ok: true, value: { config: publicPushConfig(withOpenToken(config, record)), created: !existing } };
}

/**
 * What is registered. An agent sees its own targets; the account holder sees the account's, or one
 * principal's when they name it; an agent that may manage another agent's targets (mayManageTargetsOf)
 * sees that agent's when it names it. Any other agent naming another principal gets its own back
 * rather than a refusal: "what is registered for somebody else" is not a question it is answered.
 */
export async function listPushTargets(
  storage: Storage, config: AimeatConfig, auth: Principal, askedPrincipal?: string,
): Promise<OpResult<ReturnType<typeof publicPushConfig>[]>> {
  const self = resolveIdentity(auth, config.nodeId);
  const asked = askedPrincipal && askedPrincipal.trim() !== '' ? askedPrincipal.trim() : undefined;
  const principal = isOwnerInPerson(auth)
    ? asked
    : (asked && mayManageTargetsOf(auth, self, asked) ? asked : self);
  const configs = await storage.listAgentV2PushConfigs(auth.owner, principal);
  return { ok: true, value: configs.map(c => publicPushConfig(withOpenToken(config, c))) };
}

/**
 * One delivery target by its id, under the rule listPushTargets answers by: the caller's own, or a
 * principal's it may manage (mayManageTargetsOf). Any other target answers as one that does not
 * exist. The whole record, because the A2A method that reads it (services/a2a/handler.ts) adds the
 * task it is bound to; its credentials still never leave the store (projection.ts).
 */
export async function pushTargetFor(
  storage: Storage, config: AimeatConfig, auth: Principal, id: string,
): Promise<OpResult<AgentV2PushConfigRecord>> {
  const found = await storage.getAgentV2PushConfig(auth.owner, id);
  if (!found || !mayManageTargetsOf(auth, resolveIdentity(auth, config.nodeId), found.principal)) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such delivery target on this account.' };
  }
  return { ok: true, value: found };
}

export async function deletePushTarget(
  storage: Storage, config: AimeatConfig, auth: Principal, id: string,
): Promise<OpResult<string>> {
  const found = await storage.getAgentV2PushConfig(auth.owner, id);
  if (!found) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such delivery target on this account.' };
  if (!mayManageTargetsOf(auth, resolveIdentity(auth, config.nodeId), found.principal)) {
    return {
      ok: false, status: 403, code: 'ACCESS_DENIED',
      message: 'That delivery target belongs to another principal on this account.',
    };
  }
  await storage.deleteAgentV2PushConfig(auth.owner, found.id);
  return { ok: true, value: found.id };
}
