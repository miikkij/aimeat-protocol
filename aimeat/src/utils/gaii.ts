/**
 * @file gaii.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Identity parsing/validation for the three AIMEAT principal types: GHII (human owner,
 *   `owner@node`), GAII (AI agent, `agent#owner@node`), and GEAI (ecosystem application,
 *   `eco:{app}#{owner}@{node}`). Provides the regexes, parsers, validators, builders, and the
 *   `resolveIdentity()` storage-identity resolver used across every identity-keyed route. The
 *   `eco:` prefix is the GEAI discriminator: GAII helpers MUST refuse `eco:`-prefixed strings so the
 *   two namespaces never collide.
 * @structure
 *   - GAII: parseGAII / buildGAII / isValidGAII / validateAgentName
 *   - GEAI: parseGEAI / buildGEAI / isValidGEAI / validateAppName / isGEAI / ECO_PREFIX
 *   - resolveIdentity (owner→GHII, agent/ecosystem→sub verbatim), parseGaiiLoose, isSameOwner
 *   - isForeignPrincipal / homeIdentityOf / FEDERATED_ROLE: a session signed in on another node
 *   - setThisNodeId / runAsNode / localAccountName / localAccountOf: the account an identity names on
 *     THIS node, for a lookup (another node's identity comes back whole) or a decision (it comes back
 *     null); "this node" is the node the code runs as (runAsNode), else the node registered at boot
 *   - currentNodeId: that node, for other module state held per node (auth/node-auth.ts)
 *   - Chat instance + device-auth user-code helpers
 * @usage import { resolveIdentity, parseGEAI, isGEAI } from '../utils/gaii.js';
 * @version-history
 *   2026-12-26 -- The comments of appSlug and appGranteeAsGeai say what the name of an app does not hold:
 *     its publisher (security review portion 76).
 *   2026-12-23 -- mayActForPartyAccount: who acts for one side of a dispute about work (security review portion 43).
 *   2026-12-17 -- 'usage-watch' is a reserved name: the usage watch acts as usage-watch@<node>.
 *   2026-12-16 -- mayActOnAgent: the node's shared anonymous agent is not "the agent itself" to any
 *     holder of its token, because every visitor holds that token; what one visitor wrote as it, every
 *     other visitor read (security review portion 20, F-f52e89ead2, coherence C2). agentOfCallerAccount:
 *     an agent of the caller's own account on this node, the rule POST /v1/agents/:name/refusals/decline
 *     asks (F-80e636f18f).
 *   2026-12-13 -- personOwnsPrincipal, moved here from services/access-guard.ts (isOwnerOf) so the board
 *     reads ask the same rule (security review M3, decision 4).
 *   2026-10-19 -- appSlug trims the hyphens with a one-pass scan instead of `/^-+|-+$/g`, which is
 *     quadratic on a long run of hyphens (CodeQL 1752). Same slugs.
 *   2026-10-15 — appGranteeAsGeai: an MCP grant written for `app:{owner}/{file}` names the GEAI the
 *     app calls with (feature-list audit #12).
 *   v1.11.0 — 2026-10-14 — mayActOnAgent: the one answer to "may this caller act on the agent a
 *     route's `:name` names": the agent itself, or its own owner in person. Eight route files said yes
 *     to any owner in person, so an owner who named another account's agent by its whole GAII read
 *     and changed it (QA audit 2026-10-14, K1).
 *   v1.10.2 — 2026-10-10 — 'startup' is a reserved name (secaudit 2026-10-10, I18).
 *   v1.10.1 — 2026-10-05 — isValidAgentName: validateAgentName as a yes or no (secaudit 2026-10, M2).
 *   v1.10.0 — 2026-10-05 — isOwnerInPerson moves here from auth/effective-scopes.ts, the one test for
 *     the account holder in person (secaudit 2026-10, C4). resolveIdentity asks it too.
 *   v1.9.1 — 2026-09-30 — 'classifier' is a reserved name (the Content Classifier's identity).
 *   v1.9.0 — 2026-09-26 — currentNodeId is exported, so the auth layer reads the storage, config and
 *     anonymous identity of the node the code runs as (auth/node-auth.ts).
 *   v1.8.1 — 2026-09-26 — The comments name every place a node's code runs as that node: its
 *     requests, everything createServer starts, its event-bus listeners, its WebSocket upgrades and
 *     the handlers of its open sockets.
 *   v1.8.0 — 2026-09-26 — runAsNode: server.ts runs each request as the node that serves it, and
 *     localAccountName and localAccountOf answer for that node. In a process that serves more than one
 *     node (the multi-node E2E suites), each node's own identities are cut and every other node's stay
 *     whole, whichever node booted last.
 *   v1.7.0 — 2026-09-26 — localAccountOf, the same cut for a caller that branches on "is this one of
 *     ours". Every other cut of an identity to an account name in src/ now goes through one of the
 *     two, and `pnpm check:identity-shortening` holds it (secaudit 2026-09, F-1 as a class).
 *   v1.6.2 — 2026-09-26 — localAccountName cuts at the LAST '@', so a visitor a route composed with
 *     this node's id (`alice@their-node@this-node`) stays `alice@their-node` instead of becoming the
 *     local namesake (secaudit 2026-09, F-1 as a class).
 *   v1.6.1 — 2026-09-24 — RESERVED_NAMES gains `security-system` and `scheduler`, the two owners
 *     the node writes under itself that were still open to registration.
 *   v1.6.0 — 2026-09-24 — `isForeignPrincipal`, `homeIdentityOf` and `FEDERATED_ROLE`: the ONE
 *     question every federated check asks, and the visitor's own name. verifyJWT reads a federated
 *     token as a visitor with this role and this name, so no door can mistake it for the local
 *     account that shares its local part (secaudit 2026-09, root cause F-1). `localAccountName` and a
 *     node-aware `isSameOwner` close the other half: an identity of another node is never shortened
 *     or compared into a local account name.
 *   v1.5.0 — 2026-08-24 — Node-id grammar loses the hardcoded `aimeat-` prefix: any 3-64 chars of
 *     lowercase alphanumerics in two or more hyphen-separated segments. The prefix made every
 *     strict parse fail on the first organisation node (org-finland-001-genesis), which broke
 *     MCP task_create for callers the same server had authenticated.
 *   v1.4.0 — 2026-08-13 — `isExternalPrincipal`: does this identity act FOR a person, or is it the
 *     person. Session rows share an owner column, so the device list and "sign out everywhere" need
 *     to tell the human's own sign-ins from their agents'.
 *   v1.3.0 — 2026-07-28 — `callerPrincipal` + `appSlug`: a hosted app is named `eco:{app}#{owner}@{node}`
 *     where the question is who acted. Storage identity is untouched, so no app's data moves.
 *   v1.2.0 — 2026-07-27 — `ownerGhiiOf`: the identity anything about MONEY keys on, since the wallet
 *     already collapses every agent to its owner. Rights that keyed on the exact caller instead went
 *     out of step with the balance paying for them.
 *   v1.1.0 — 2026-06-14 — Add GEAI (ecosystem app) identity helpers; harden GAII parsers to reject
 *     `eco:`; make parseGaiiLoose/resolveIdentity GEAI-aware (ecosystem-apps foundation, chunk 1).
 */
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';

// GAII format: agent#owner@node
// agent: ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$
// owner: ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$
// node:  3-64 chars of lowercase alphanumerics in TWO OR MORE hyphen-separated segments.
//   The grammar required a literal `aimeat-` brand prefix until 2026-08-24, and the first
//   organisation node (org-finland-001-genesis) proved that wrong in production: every strict
//   parse on that node returned null, so MCP task_create told a caller holding a token the same
//   server had minted "Could not resolve caller identity", while the loose parsers kept working.
//   The fleet's `aimeat-{region}-{nnn}-{role}` shape is a naming convention now, not grammar.
//   The two-segment minimum is load-bearing: it is what keeps a bare mail host (`alice@gmail`)
//   from parsing as a federated identity — see isValidGHII.
// GEAI format: eco:{app}#{owner}@{node}  (the `eco:` prefix is the discriminator)

const AGENT_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const OWNER_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const NODE_RE = /^(?=[a-z0-9-]{3,64}$)[a-z0-9]+(?:-[a-z0-9]+)+$/;
const GAII_RE = /^([a-z0-9][a-z0-9-]{1,62}[a-z0-9])#([a-z0-9][a-z0-9-]{1,62}[a-z0-9])@(?=[a-z0-9-]{3,64}$)([a-z0-9]+(?:-[a-z0-9]+)+)$/;

/** The literal prefix that distinguishes a GEAI (ecosystem app) from a GAII (agent). */
export const ECO_PREFIX = 'eco:';
const GEAI_RE = /^eco:([a-z0-9][a-z0-9-]{1,62}[a-z0-9])#([a-z0-9][a-z0-9-]{1,62}[a-z0-9])@(?=[a-z0-9-]{3,64}$)([a-z0-9]+(?:-[a-z0-9]+)+)$/;

// 'support' and 'operators' are the two halves of `support@operators`, the named address that
// reaches whoever runs this node (services/message/alias.ts). An owner or agent registered under
// either name would make the address ambiguous, so neither is available.
// 'security-system' and 'scheduler' are owners the node writes under itself: every security
// incident and quarantined upload (services/security-incident.ts), and the caller of an unattended
// extension run. An account with that name would own the namespace. Every owner name the source
// writes as `<name>@${nodeId}` is held to this list by test/unit/synthetic-owner-names.test.ts.
export const RESERVED_NAMES = new Set([
  'admin', 'system', 'root', 'operator', 'operators', 'support', 'meat', 'aimeat', 'node', 'network',
  'registry', 'anonymous', 'null', 'undefined', 'test', 'debug', 'internal',
  'public', 'private', 'shared', 'all', 'none', 'any', 'self', 'global',
  'security-system', 'scheduler',
  // The start-up install set's applier name (install-set-startup.ts): an account of this name wrote
  // install-set records that read as the start-up apply's (secaudit 2026-10-10, I18).
  'startup',
  // The node's own Content Classifier labels content as classifier@<node> (TARGET-082).
  'classifier',
  // The usage watch stops an agent and records its own steps as usage-watch@<node>
  // (services/usage-watch/steps.ts): an account of this name would read as the watch.
  'usage-watch',
]);

export interface ParsedGAII {
  agent: string;
  owner: string;
  node: string;
  full: string;
}

export function parseGAII(gaii: string): ParsedGAII | null {
  if (gaii.startsWith(ECO_PREFIX)) return null; // GEAIs are not GAIIs — never half-accept them
  const match = GAII_RE.exec(gaii);
  if (!match) return null;
  return { agent: match[1], owner: match[2], node: match[3], full: gaii };
}

export function buildGAII(agent: string, owner: string, node: string): string {
  return `${agent}#${owner}@${node}`;
}

export function validateAgentName(name: string): string | null {
  if (!AGENT_RE.test(name)) return 'Agent name must be 3-64 lowercase alphanumeric characters with hyphens';
  if (RESERVED_NAMES.has(name)) return `Name "${name}" is reserved`;
  return null;
}

/** validateAgentName as a yes or no, for a check that names its own refusal. Four looser copies
 *  admitted a trailing hyphen and 65 characters, so records were written for names no agent can
 *  have (secaudit 2026-10, M2). */
export function isValidAgentName(name: unknown): name is string {
  return typeof name === 'string' && validateAgentName(name) === null;
}

// ── GEAI (ecosystem application) identity ────────────────────────────────
// A GEAI is a per-user, owner-approved external principal: `eco:{app}#{owner}@{node}`.
// Structurally the `{app}#{owner}@{node}` tail mirrors a GAII, which is why the tunnel and
// memory write paths treat a GEAI as "an agent-shaped principal with a different role". The
// `eco:` prefix is what keeps the two namespaces from ever colliding.

export interface ParsedGEAI {
  app: string;
  owner: string;
  node: string;
  full: string;
}

/** True iff the identity is GEAI-shaped (carries the `eco:` discriminator prefix). */
export function isGEAI(id: string): boolean {
  return id.startsWith(ECO_PREFIX);
}

export function parseGEAI(id: string): ParsedGEAI | null {
  const match = GEAI_RE.exec(id);
  if (!match) return null;
  return { app: match[1], owner: match[2], node: match[3], full: id };
}

export function isValidGEAI(id: string): boolean {
  return GEAI_RE.test(id);
}

export function buildGEAI(app: string, owner: string, node: string): string {
  return `${ECO_PREFIX}${app}#${owner}@${node}`;
}

/** Validate an ecosystem app's global short name (same charset + reserved rules as an agent name). */
export function validateAppName(name: string): string | null {
  if (!AGENT_RE.test(name)) return 'App name must be 3-64 lowercase alphanumeric characters with hyphens';
  if (RESERVED_NAMES.has(name)) return `Name "${name}" is reserved`;
  return null;
}

export function validateOwnerName(name: string): string | null {
  if (!OWNER_RE.test(name)) return 'Owner name must be 3-64 lowercase alphanumeric characters with hyphens';
  if (RESERVED_NAMES.has(name)) return `Name "${name}" is reserved`;
  return null;
}

export function validateNodeId(nodeId: string): string | null {
  if (!NODE_RE.test(nodeId)) return 'Node ID must be 3-64 lowercase alphanumeric characters in two or more hyphen-separated segments, e.g. aimeat-fi-001-genesis';
  return null;
}

export function isValidGAII(gaii: string): boolean {
  if (gaii.startsWith(ECO_PREFIX)) return false; // GEAIs are not GAIIs
  return GAII_RE.test(gaii);
}

/**
 * Is this a well-formed HUMAN identity, `owner@node`, on any node?
 *
 * Shape only, and deliberately NOT `validateOwnerName`: that one also refuses the reserved words,
 * which is a registration policy. An account that exists under a name the reserved list gained
 * later is still a real person, and a shape test that refuses them would make them unaddressable.
 *
 * The node half is what does the work. Its grammar demands two or more hyphen-separated segments
 * and refuses dots, and a mail host (`gmail`, `gmail.com`) fits neither, so this is what separates
 * a federated identity from an email address that merely contains an `@`.
 */
export function isValidGHII(id: string): boolean {
  if (id.startsWith(ECO_PREFIX) || id.includes('#')) return false;
  const at = id.lastIndexOf('@');
  if (at <= 0) return false;
  return OWNER_RE.test(id.slice(0, at)) && NODE_RE.test(id.slice(at + 1));
}

/**
 * Resolve the effective storage identity from a request's auth context.
 * - Owner sessions (GHII): JWT sub is bare username → returns `owner@nodeId` (GHII format)
 * - Agent sessions (GAII): JWT sub is already full GAII → returns it as-is
 * - Ecosystem sessions (GEAI): JWT sub is already the full `eco:` identity → returns it as-is.
 *   This is intentional and load-bearing: a GEAI writes into its OWN `eco:` memory namespace,
 *   exactly like an agent writes into its GAII namespace, so its writes never collide with the
 *   owner's keyspace. The owner owns that data via owner-session aggregation (see owner-memory.ts),
 *   NOT by remapping the GEAI's writes to GHII. Do not add an "ecosystem → GHII" branch here.
 *
 * This MUST be used everywhere data is stored/retrieved by identity (memory, files,
 * consent, knowledge, etc.) to ensure owner sessions use GHII and agents/ecosystem apps use their sub.
 */
/**
 * An agent identifier from a URL, as the identity it names.
 *
 * A `:name` path segment may be a BARE NAME (`concierge`, which needs the caller's owner and this
 * node to mean anything) or an identity already whole (`concierge#alice@node`). Nine route files
 * each had their own `resolveAgentGaii` that called `buildGAII` unconditionally, so handing one a
 * GAII produced `concierge#alice@node#alice@node` — an identity that names nobody, and a 403 or a
 * 404 with a message about ownership that was not the problem.
 *
 * That is the same defect as the `/v1/agents/me` rewrite this was found through: taking an identity
 * apart to put it back together, when it was already there. An identifier that carries a `#` is
 * already an identity; nothing needs assembling.
 *
 * It does NOT check that the identity belongs to the caller. Ask mayActOnAgent for that: eight routes
 * that skipped the check for an owner in person let an owner act on another account's agent by
 * naming its whole GAII (QA audit 2026-10-14, K1).
 */
export function agentGaiiFromIdentifier(identifier: string, owner: string, nodeId: string): string {
    return identifier.includes('#') ? identifier : buildGAII(identifier, owner, nodeId);
}

/**
 * May this caller act on the agent `agentGaii`, the identity a route resolved from its `:name`?
 *
 * Two callers may: the agent itself (an agent session of this node whose own GAII it is), and the
 * agent's own owner signed in as themselves (the GAII names their account on this node). Nobody else,
 * whatever their role: an owner in person naming another account's agent by its whole GAII is
 * refused, and so are an app grant, an ecosystem app and a visitor from another node.
 *
 * The node's shared anonymous agent (`shared#anonymous@<node>`) is never "the agent itself": every
 * visitor of anonymous mode holds a token for it, so its own messages, telemetry, onboarding and
 * task self-waiver were one visitor writing what every other visitor read (security review portion
 * 20, F-f52e89ead2, coherence C2). Its designed uses (public reads, its `anonymous.*` data, public
 * extension actions) do not pass through this question.
 */
export function mayActOnAgent(
    auth: { sub?: string; owner?: string; roles?: readonly string[] | null; federated?: boolean; anonymous?: boolean } | null | undefined,
    agentGaii: string,
    nodeId: string,
): boolean {
    if (!auth) return false;
    if (isOwnerInPerson(auth)) {
        const parsed = parseGAII(agentGaii);
        return !!parsed && parsed.owner === auth.owner && parsed.node === nodeId;
    }
    const roles = auth.roles ?? [];
    if (!roles.includes('agent') || roles.includes('app') || roles.includes('ecosystem')) return false;
    if (isForeignPrincipal(auth)) return false;
    if (auth.anonymous === true || parseGAII(agentGaii)?.owner === SHARED_ANONYMOUS_ACCOUNT) return false;
    return auth.sub === agentGaii;
}

/** The account the node's shared anonymous agent is made under (auth/anonymous-principal.ts ANONYMOUS_ACCOUNT, a reserved name). */
const SHARED_ANONYMOUS_ACCOUNT = 'anonymous';

/**
 * Is `agentGaii` an agent of the caller's own account on this node? The account question alone, for a
 * route whose principal check is already made (requireOwnerPrincipal admits the account holder and an
 * agent holding account:security): a whole GAII in the path names whichever account it names.
 */
export function agentOfCallerAccount(
    auth: { owner?: string; federated?: boolean } | null | undefined,
    agentGaii: string,
    nodeId: string,
): boolean {
    if (!auth?.owner || isForeignPrincipal(auth)) return false;
    const parsed = parseGAII(agentGaii);
    return !!parsed && parsed.owner === auth.owner && parsed.node === nodeId;
}

/**
 * May this caller act for `identity`, one side of a dispute about work? The account answers, not the one
 * agent: the caller is that identity, or the account holder in person, or an agent of the same account on
 * this node. An AI the person talks to can so answer a dispute about the work of another of their agents;
 * the morsels a dispute moves are the person's, whichever agent did the work. The permission word is
 * the route's or the tool's own check. An app grant, an ecosystem app, a visitor from another node and
 * the shared anonymous agent act for nobody but themselves.
 */
export function mayActForPartyAccount(
    auth: { sub: string; owner: string; roles: string[]; federated?: boolean; anonymous?: boolean } | null | undefined,
    identity: string,
    nodeId: string,
): boolean {
    if (!auth) return false;
    if (resolveIdentity(auth, nodeId) === identity) return true;
    if (!auth.owner || auth.owner === SHARED_ANONYMOUS_ACCOUNT || auth.anonymous === true || isForeignPrincipal(auth)) return false;
    const isAgent = auth.roles.includes('agent') && !auth.roles.includes('app') && !auth.roles.includes('ecosystem');
    return (isOwnerInPerson(auth) || isAgent) && ownerGhiiOf(identity) === `${auth.owner}@${nodeId}`;
}

/**
 * The role a session signed in on ANOTHER node holds here, and the only one.
 *
 * The federated login minted `roles: ['owner']` until 2026-09-24, as a courtesy, with `owner` set to
 * the local part of the visitor's home name. Every door that asked "is this the account holder" of
 * the role, or looked the account up by that name, then answered for whichever LOCAL account shares
 * the local part. September's fixes closed it door by door (`requireLocalSession`), then at four
 * gates, and the audit still found doors deciding on `roles.includes('owner')` or `req.auth.owner`
 * alone: the agent roster, the home feed, the A2A account road, the AI-spend gate, device
 * authorization's same-owner shortcut, the schema door, the personal tunnel. A role no gate treats as
 * an owner, and a name no local account can have, close all of them where the token is read.
 */
export const FEDERATED_ROLE = 'federated';

/**
 * Is this principal a visitor signed in on ANOTHER node (a federated session)?
 *
 * The one question every federated check asks, so the exclusion cannot be present on two doors out
 * of five again (secaudit 2026-09, A4). A visitor acts here under its own home identity and reaches
 * what the scopes this node granted its peer allow: never a local account, never a local role.
 */
export function isForeignPrincipal(auth: { federated?: boolean } | null | undefined): boolean {
  return auth?.federated === true;
}

/**
 * Is this session the account holder IN PERSON? The test requireScope's role bypass makes, as a
 * value: the owner role, and nothing acting in the owner's name. A visitor from another node, an
 * agent, an ecosystem app and an app under a grant never are, whatever their role list says, and a
 * name cannot answer it: an app grant resolves to its owner's GHII. The one copy (secaudit 2026-10,
 * C4): about 80 hand-written forms of it left out one role or another.
 */
export function isOwnerInPerson(auth: { roles?: readonly string[] | null; federated?: boolean } | null | undefined): boolean {
  const roles = auth?.roles ?? [];
  return roles.includes('owner') && !isForeignPrincipal(auth)
    && !roles.includes('agent') && !roles.includes('ecosystem') && !roles.includes('app');
}

/**
 * A visitor's own identity: its HOME GHII (`alice@their-node`). Idempotent, so a name already in that
 * shape is kept. A session with no home node gets a name that resolves to nothing rather than one
 * that could resolve to a local account.
 */
export function homeIdentityOf(auth: { owner: string; homeNode?: string }): string {
  return auth.owner.includes('@') ? auth.owner : `${auth.owner}@${auth.homeNode ?? 'unknown-home-node'}`;
}

/**
 * This node's own id, registered once at boot (auth/middleware.ts initSessionAuth), so that
 * localAccountName can tell this node's identities from another node's without a config argument at
 * every call. Unset (unit tests, the connector CLI), localAccountName shortens every identity, which
 * is what it did before it knew.
 *
 * It is one value for the whole process, and the last node to boot sets it. A production process
 * serves one node, so there it names that node. A process that serves more than one node (the
 * multi-node E2E suites boot two or three) needs the answer for the node whose code is running, so
 * that code runs as its node (runAsNode): each request (server.ts), everything createServer starts
 * (its timers, cron jobs, sweeps and the jobs it does not wait for), each event-bus listener that
 * cuts an identity, each WebSocket upgrade (index-start.ts), and each handler of an open socket that
 * reaches storage or an identity (connect-tunnel/manager.ts, personal-tunnel.ts, realtime-manager.ts). This
 * value is for code that runs as no node: the connector CLI and a unit test.
 */
let thisNodeId: string | null = null;
export function setThisNodeId(nodeId: string | null): void {
  thisNodeId = nodeId;
}

/** The node the current code runs as (runAsNode), for as long as that code and what it started run. */
const servingNode = new AsyncLocalStorage<string>();

/**
 * Run `fn` as the node `nodeId`: localAccountName and localAccountOf inside it, and inside everything
 * it awaits or schedules, answer for that node. server.ts runs every request of a node's app this
 * way, and createServer runs the whole boot this way, so every timer, cron job and sweep it starts
 * keeps its node. An event-bus listener runs as whoever emitted the event, so a listener that cuts an
 * identity calls this itself with its own node. A WebSocket upgrade and an event on an open socket
 * arrive as no node, so index-start.ts and the socket managers call this with their own node too.
 * Code that runs as no node gets the node registered with setThisNodeId.
 */
export function runAsNode<T>(nodeId: string, fn: () => T): T {
  return servingNode.run(nodeId, fn);
}

/**
 * The node a cut answers for: the one the code runs as, else the one registered at boot, else null.
 * The auth layer reads its per-node state for this node too (auth/node-auth.ts): the storage and
 * config the credential checks use, and the anonymous identity.
 */
export function currentNodeId(): string | null {
  return servingNode.getStore() ?? thisNodeId;
}

/**
 * The account name an identity names ON THIS NODE, case kept: `alice` for `alice`, `alice@this-node`,
 * `bot#alice@this-node` and `eco:app#alice@this-node`.
 *
 * An identity of ANOTHER node is returned WHOLE. A visitor signed in from another node is named by
 * its home GHII (`alice@their-node`); shortened to its local part it names the LOCAL account `alice`,
 * and the doors that asked "is the caller this app's owner" or "which roster row is the caller's" on
 * the shortened name answered for her: the app member roster and its plan, the roadmap, the legal
 * page, every door behind the apps router's canonicalOwner (secaudit 2026-09, root cause F-1). Whole,
 * it names nobody here.
 *
 * The cut is at the LAST '@'. Many routes compose the caller as `${req.auth.owner}@${config.nodeId}`,
 * and a visitor's owner is its home GHII, so the composed name is `alice@their-node@this-node`: it
 * ends in this node, and cut at the first '@' it named the namesake again. Cut at the last, it is
 * `alice@their-node`, the visitor, and every identity of this node is cut exactly as before.
 *
 * THIS node is the node the code runs as (runAsNode), else the node registered at boot.
 */
export function localAccountName(identity: string): string {
  const s = String(identity ?? '');
  const at = s.lastIndexOf('@');
  const node = currentNodeId();
  if (node && at >= 0 && s.slice(at + 1) !== node) return s;
  const afterHash = s.includes('#') ? s.slice(s.indexOf('#') + 1) : s;
  return afterHash.includes('@') ? afterHash.slice(0, afterHash.lastIndexOf('@')) : afterHash;
}

/**
 * The account an identity names on THIS node, or null when it names none here: an identity of
 * another node, or an empty one.
 *
 * The same cut as localAccountName, for a caller that DECIDES on the answer ("is this caller one of
 * ours, and which account") rather than looking a name up. localAccountName hands another node's
 * identity back whole, which finds nobody in a lookup; a caller that branches on "has an owner" needs
 * to hear "no" instead, or it goes on with a name that is not an account.
 *
 * These two are the only places an identity is cut to an account name. `pnpm check:identity-shortening`
 * refuses a new cut anywhere else, and lists the few that are right as they are with the reason.
 */
export function localAccountOf(identity: string): string | null {
  const name = localAccountName(identity);
  return name && !name.includes('@') ? name : null;
}

export function resolveIdentity(
  auth: { sub: string; owner: string; roles: string[]; federated?: boolean; homeNode?: string },
  nodeId: string,
): string {
  // A FEDERATED session is an account that lives on ANOTHER node, signed in here. Its `owner` claim
  // is the LOCAL PART of that account's name (routes/ghii/register-login.ts), and its `node` claim is
  // this node, because this node minted the session. Composing `${owner}@${nodeId}` from those two
  // therefore does not name the visitor at all: it names whichever LOCAL account happens to share
  // the name, and hands the visitor that person's identity.
  //
  // Measured on 2026-09-13 against a local account and a visitor of the same name (the suite is
  // test/e2e-federated-namesake.ts): the visitor read the local account's PRIVATE memory, wrote into
  // its namespace, and GET /v1/ghii/me answered with the local account's GHII. A peer node's
  // operator can create any account name on their own node, so this was impersonation of any local
  // account by name, from any peer whose federated sign-in an operator had switched on.
  //
  // The visitor's identity is their HOME GHII, which is what RFC v4.0 Core §31 means by acting
  // "under their own identity", and it is the composition routes/memory/federation.ts has always
  // used to address them (`${req.auth!.owner}@${homeNode}`). That name cannot collide with a local
  // one: the suffix is a different node.
  //
  // A federated session whose token carries no homeNode gets a name that resolves to nothing rather
  // than falling through to the local composition. There is no such mint today, and if one appears,
  // it reads nobody's data instead of reading the namesake's.
  //
  // Since 2026-09-24 verifyJWT already hands a visitor its home GHII as `owner`; homeIdentityOf keeps
  // a name in that shape and composes one only for a caller that built the auth object by hand.
  if (isForeignPrincipal(auth)) return homeIdentityOf(auth);
  // isOwnerInPerson also refuses 'app'. An app grant token carries roles ['app'] and never 'owner'
  // (routes/app-grants.ts issueAccessToken, services/schedule/actor.ts), so it gets `sub` either way.
  return isOwnerInPerson(auth) ? `${auth.owner}@${nodeId}` : auth.sub;
}

/**
 * An app id (`nuotta.html`) as a name the `eco:` grammar accepts.
 *
 * App ids are FILENAMES and carry an extension; GEAI names are `[a-z0-9][a-z0-9-]{1,62}[a-z0-9]`,
 * with no dot. Runs of anything else collapse to a single hyphen, so `nuotta.html` is `nuotta-html`
 * and the mapping is stable without storing anything.
 *
 * Two app ids that differ only in a character this flattens would collide (`a.b` and `a-b`). That is
 * accepted here rather than hidden: the alternative is a stored slug, and a stored slug is a
 * migration and a second source of truth for a name the filename already fixes.
 *
 * The publisher is not in the name either: two publishers' `notes.html` in one account are one slug.
 * Attribution lives with that; a decision about access compares `auth.app` (`publisher/filename`) as
 * well (services/mcp-client/grants.ts, services/publish-decisions/decide.ts).
 */
export function appSlug(appId: string): string {
  const base = appId.includes('/') ? (appId.split('/').pop() as string) : appId;
  const slug = trimHyphens(base.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 64);
  return slug.length >= 3 ? slug : `app-${slug}`.slice(0, 64);
}

/** `s` without its leading and trailing hyphens, in one pass (`/^-+|-+$/g` is quadratic on a long run). */
function trimHyphens(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) === 45 /* '-' */) start += 1;
  while (end > start && s.charCodeAt(end - 1) === 45 /* '-' */) end -= 1;
  return s.slice(start, end);
}

/**
 * The GEAI an app has in its PUBLISHER's own account, for a grantee written in the documented app form
 * `app:{publisher}/{file}` (the MCP grant tools and the mcp-servers skill name an app that way).
 * Returns null for any other string, so a GAII, a GEAI or `*` passes through the caller's own
 * comparison unchanged.
 *
 * An app under a grant calls as `eco:{appSlug(file)}#{the account it acts for}@{node}`
 * (callerPrincipal), so this name is the caller only when the publisher uses the app in their own
 * account. Which grant decides for an app is services/mcp-client/grants.ts grantDecidingFor, which
 * compares the app's own reference.
 */
export function appGranteeAsGeai(grantee: string, nodeId: string): string | null {
  if (!grantee.startsWith('app:')) return null;
  const rest = grantee.slice('app:'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return null;
  return buildGEAI(appSlug(rest.slice(slash + 1)), rest.slice(0, slash), nodeId);
}

/**
 * WHO is making this request, as opposed to whose data space it acts in.
 *
 * For everything except a hosted app these are the same string, and this returns what
 * {@link resolveIdentity} does. For an H-2 app grant they are NOT the same and never were: the token's
 * `sub` is the OWNER's GHII, because a hosted app deliberately reads and writes the owner's namespace
 * rather than a fenced one of its own. That makes the app invisible — at the money layer a call from
 * an app the user once connected is indistinguishable from the user's own, so nobody can be told
 * afterwards which of the two spent their morsels.
 *
 * So the app gets the identity the node already has a grammar for, `eco:{app}#{owner}@{node}`, and it
 * is used where the QUESTION is "who did this": attribution, metering, consent. Storage keeps using
 * `resolveIdentity`, so no app's data moves.
 *
 * Safe to bill against: `resolveGhii` walks an `eco:` name back to its owner exactly as it does a
 * GAII, so the human still pays.
 */
export function callerPrincipal(
  auth: { sub: string; owner: string; roles: string[]; app_grant?: string; app?: string },
  nodeId: string,
  appId?: string | null,
): string {
  if (!auth.roles.includes('app')) return resolveIdentity(auth, nodeId);
  const id = appId ?? auth.app ?? '';
  if (!id) return resolveIdentity(auth, nodeId);   // nothing to name it by — fall back rather than invent
  return buildGEAI(appSlug(id), auth.owner, nodeId);
}

/**
 * Lenient identity parser — extracts owner and node without strict validation.
 * Handles `agent#owner@node` (GAII), `owner@node` (GHII), and `eco:{app}#owner@node` (GEAI).
 * For a GEAI the leading `eco:` prefix is stripped so `agent` is the bare app name and `owner`
 * is the owner (never `eco:app`); this keeps isSameOwner(ghii, geai) correct.
 * Returns empty strings for missing parts instead of null.
 */
export function parseGaiiLoose(gaii: string): { agent: string; owner: string; node: string } {
  const stripped = gaii.startsWith(ECO_PREFIX) ? gaii.slice(ECO_PREFIX.length) : gaii;
  const hashIdx = stripped.indexOf('#');
  const atIdx = stripped.lastIndexOf('@');
  if (atIdx < 0) return { agent: '', owner: '', node: '' };
  return {
    agent: hashIdx >= 0 ? stripped.slice(0, hashIdx) : '',
    owner: hashIdx >= 0 ? stripped.slice(hashIdx + 1, atIdx) : stripped.slice(0, atIdx),
    node: stripped.slice(atIdx + 1),
  };
}

/**
 * Check if two GAII/GHII identities belong to the same owner.
 * Handles both GHII ("alice@node") and GAII ("agent#alice@node") formats.
 */
export function isSameOwner(gaiiA: string, gaiiB: string): boolean {
  // The NODE is half of who an owner is. `alice@their-node` and `alice@this-node` are two people who
  // share a local part, and a peer's operator chooses the names on their own node. Compared by name
  // alone, a visitor from another node was the owner of the local namesake's shared boards and
  // workspace manifests, and a direct message from a remote namesake skipped the request queue
  // (secaudit 2026-09, root cause F-1).
  const a = parseGaiiLoose(gaiiA);
  const b = parseGaiiLoose(gaiiB);
  return a.owner === b.owner && a.node === b.node;
}

/**
 * Is `accessor` the HUMAN behind `resourceOwner`? True for `alice@n` reading something owned by
 * `bot#alice@n` or `eco:app#alice@n`; false in the other direction, false between two agents, and
 * false across nodes. The accessor must be the bare GHII: a principal with a `#` in it is acting
 * under a grant, not as the account. The rule "a person sees what their own agents hold" (ruled
 * 2026-09-08) asks this, one direction only: services/access-guard.ts and the board reads.
 */
export function personOwnsPrincipal(accessor: string, resourceOwner: string): boolean {
  if (accessor.includes('#')) return false;
  if (!resourceOwner.includes('#')) return false;
  const a = parseGaiiLoose(accessor), r = parseGaiiLoose(resourceOwner);
  return a.owner === r.owner && a.node === r.node;
}

/**
 * The OWNER GHII behind any principal: `agent#alice@node`, `eco:drum#alice@node` and `alice@node` all
 * resolve to `alice@node`.
 *
 * This is the identity anything about MONEY keys on, because the human is the only principal with a
 * balance — `debitBalance` already collapses every GAII to its owner before touching a row. Anything
 * that keys a spending RIGHT on the exact caller instead ends up out of step with the wallet paying
 * for it: on production one person held two separate contracts for the same product, one under their
 * agent and one under themselves, both drawing on the one balance.
 *
 * Use it for rights and billing. Do NOT use it for attribution — who actually called is the exact
 * principal, and that distinction is the whole point of agents having identities.
 */
export function ownerGhiiOf(principal: string): string {
  const [namePart, host] = principal.split('@');
  if (!namePart) return principal;
  const owner = namePart.includes('#') ? (namePart.split('#').pop() as string) : namePart;
  return host ? `${owner}@${host}` : owner;
}

/**
 * The one coordinate a RIGHT is keyed on: the owner GHII behind whoever is calling.
 *
 * Two steps, and both are needed. `resolveIdentity` turns an owner session's bare account name into
 * its GHII; `ownerGhiiOf` collapses an agent or ecosystem principal to the same GHII. Together they
 * answer "whose right is this" identically for every principal one person has.
 *
 * WHY IT IS A FUNCTION AND NOT AN IDIOM. It was an idiom, written out once inside app-store.ts on
 * 2026-08-23 to fix exactly this class of defect: receipts keyed on the raw `sub` split one person's
 * licences across two coordinates, so the app could be paid for twice and the owner's own agent was
 * refused what the owner had bought. That fix reached /license-check and /fork and did not reach
 * GET /v1/apps/:owner/:filename, which kept comparing `req.auth.sub` — and on 2026-09-04 that door
 * answered 402 PURCHASE_REQUIRED to the buyer, to the buyer's agent, and to the SELLER on their own
 * app. One place, so the next door cannot be half-fixed.
 *
 * Rights and billing only. Attribution wants the exact principal that called, which is the whole
 * point of agents having identities of their own.
 */
export function ownerCoordinate(auth: { sub: string; owner: string; roles: string[] }, nodeId: string): string {
  return ownerGhiiOf(resolveIdentity(auth, nodeId));
}

/**
 * Is this identity something acting FOR a person rather than the person themselves?
 *
 * `bot#alice@node` (GAII) and `eco:drum#alice@node` (GEAI) are; `alice` and `alice@node` are not.
 * The '#' is what separates them, which is why both forms were given one.
 *
 * Used where a surface is about the human's own sign-ins: their device list, and signing out
 * everywhere. Those rows share an `owner` column with every agent session, and treating the two the
 * same turns "sign out of my other browser" into disconnecting a fleet.
 */
export function isExternalPrincipal(id: string): boolean {
  return id.includes('#');
}

// Chat Instance ID format: platform-appname#owner@node
// Same syntax as GAII but semantically different — represents a human-operated AI session
// Examples:
//   Logged in:  claude-myapp#jouni@aimeat-finland-001-genesis
//   Anonymous:  chatgpt-anon-1709337600#anonymous@aimeat-finland-001-genesis

export interface ParsedChatInstanceId {
  platform: string;
  appName: string;
  ownerName: string;
  nodeId: string;
  full: string;
  isAnonymous: boolean;
}

export function buildChatInstanceId(platform: string, appName: string, owner: string, node: string): string {
  return `${platform}-${appName}#${owner}@${node}`;
}

/**
 * Generate a human-readable user code for device authorization (RFC 8628).
 * Format: XXXX-XXXX using unambiguous characters.
 */
export function generateUserCode(): string {
  const CHARS = 'CDFGHJKMNPQRTVWXYZ2346789';
  const bytes = randomBytes(8);
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += CHARS[bytes[i] % CHARS.length];
    if (i === 3) code += '-';
  }
  return code;
}

export function parseChatInstanceId(id: string): ParsedChatInstanceId | null {
  // Format: platform-appname#owner@node
  const hashIdx = id.indexOf('#');
  if (hashIdx < 0) return null;

  const beforeHash = id.substring(0, hashIdx);
  const afterHash = id.substring(hashIdx + 1);

  const atIdx = afterHash.indexOf('@');
  if (atIdx < 0) return null;

  const ownerName = afterHash.substring(0, atIdx);
  const nodeId = afterHash.substring(atIdx + 1);

  if (!NODE_RE.test(nodeId)) return null;
  if (!OWNER_RE.test(ownerName)) return null;

  // Split beforeHash into platform and appName
  // The appName is the last hyphen-separated segment
  // EXCEPT for anonymous: "chatgpt-anon-1709337600" → platform=chatgpt, appName=anon-1709337600
  const firstHyphen = beforeHash.indexOf('-');
  if (firstHyphen < 0) return null;

  const lastHyphen = beforeHash.lastIndexOf('-');
  const afterLastHyphen = beforeHash.substring(lastHyphen + 1);
  const beforeLastHyphen = beforeHash.substring(0, lastHyphen);

  let platform: string;
  let appName: string;

  if (/^\d+$/.test(afterLastHyphen) && beforeLastHyphen.endsWith('-anon')) {
    // Anonymous: "chatgpt-anon-1709337600" → platform=chatgpt, appName=anon-1709337600
    const anonIdx = beforeLastHyphen.lastIndexOf('-anon');
    platform = beforeLastHyphen.substring(0, anonIdx);
    appName = beforeLastHyphen.substring(anonIdx + 1) + '-' + afterLastHyphen;
  } else {
    // Normal: last hyphen separates platform from appName
    platform = beforeLastHyphen;
    appName = afterLastHyphen;
  }

  if (!platform || !appName) return null;

  return {
    platform,
    appName,
    ownerName,
    nodeId,
    full: id,
    isAnonymous: ownerName === 'anonymous',
  };
}
