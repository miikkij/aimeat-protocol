/**
 * @file sse-domain-scopes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Authorization for the SSE live-update stream: which change DOMAINS a given
 *   principal may be told about. The stream carries no payload (only domain names), but a
 *   domain name plus its timing is still metadata: an app granted `memory:read` must not
 *   learn that the owner's messages, wallet or agent tasks just changed. H-2 app-origin
 *   isolation fences an app's DATA access; this fences its CHANGE-NOTIFICATION access the
 *   same way, using the very same scope vocabulary the owner approved at sign-in.
 *
 *   Owner sessions (a human on the apex portal) see everything — the whole keyspace is
 *   theirs. Every other principal (app grant, agent, ecosystem app, anonymous) is RESTRICTED:
 *   a domain is forwarded only when the principal holds the scope that domain maps to, and a
 *   domain absent from the map is DENIED. Deny-by-default is deliberate: a new domain added
 *   elsewhere in the node must not silently start leaking to sandboxed apps. Adding the
 *   mapping is a one-line, reviewable decision.
 * @structure DOMAIN_SCOPE (domain → required scope) · isOwnerPrincipal · allowedDomains ·
 *   filterDomains
 * @usage
 *   const restricted = !isOwnerPrincipal(req.auth!);
 *   const allow = allowedDomains(req.auth!.scopes);        // Set<string> | null (null = all)
 *   const visible = filterDomains(['memory', 'wallet'], allow);
 * @version-history
 *   2026-12-24 — `team-proposals` → organism:read (what a person's AI proposes to a team of theirs).
 *   2026-12-23 — `learned-rules` → rules:write (learned rules).
 *   2026-12-23 — `matters` → matters:write (shared matters).
 *   2026-12-22 — One data package has a domain of its own, `datapackage:<name>`: heard with
 *     datapackage:read:<name>, or with storage:read as `datapackages` is.
 *   2026-12-15 — A '*' principal hears `secrets`, `secret-shares`, `help` and `kyc` only while it holds
 *     the word REST asks for them (secrets:manage, secrets:share, help:answer, compliance:read), as it
 *     already did for `operator-services`: WILDCARD_NEVER_OPENS is every domain whose word no wildcard
 *     carries. The owner in person hears them as before (F-9e539bd7bc).
 *   2026-12-14 — isOwnerPrincipal is marked deprecated: routes/sse.ts asks isOwnerInPerson, and the
 *     name is shared with the wider test in auth/account-security.ts (R7). Its answer is unchanged.
 *   v1.19.0 — 2026-12-12 — `app-feedback` → app:write: feedback on one of the owner's apps came in or changed.
 *   v1.18.0 — 2026-11-26 — `operator-services` → operator:service-provision (services/operator-services/
 *     events.ts), in WILDCARD_NEVER_OPENS: a '*' principal hears it only while holding that word too.
 *     Every other domain is answered for '*' as before.
 *   v1.17.0 — 2026-11-19 — `crew-try` → memory:read: a trial run of an agent's crew ended (feature audit
 *     2026-11-19, 4.6).
 *   2026-11-19 — `kyc`: customer due diligence (services/kyc/store.ts), on compliance:read.
 *   v1.16.0 — 2026-11-14 — `help` → help:answer (Ask someone who knows).
 *   v1.15.0 — 2026-11-14 — `secret-shares` → secrets:share.
 *   v1.14.0 — 2026-11-09 — An extension's own domain (`ext:<installer>/<name>`, sent by its ctx.changed())
 *     passes for a principal holding ext:invoke, the word a page needs to call the extension at all.
 *   v1.13.0 — 2026-11-07 — `ai-usage` passes for a principal holding ai:use: today's AI spend changed,
 *     so the sign-in pill's bolt reads it again.
 *   v1.12.0 — 2026-11-07 — `receivers` passes for a principal holding receivers:read (or receivers:manage).
 *   v1.11.0 — 2026-11-04 — isOwnerPrincipal reads isOwnerInPerson (utils/gaii.ts) of the roles instead
 *     of a copy of that test; the same answer for every role list (codebase analysis 2026-11-03, B1).
 *   v1.10.0 — 2026-11-01 — `app-parties` passes for a principal holding app:write: the people registered
 *     to an app without an account changed, so the owner's panels read the list again (WP9d).
 *   v1.9.0 — 2026-11-01 — `datapackages` passes for a principal holding storage:read: a data package of
 *     the owner was published or withdrawn (plan doc-mvwxcas3dom3, D6).
 *   v1.8.0 — 2026-10-29 — `app-plans` passes for a principal holding app:write: an app's plan changed,
 *     so its structure page re-reads (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 *   v1.7.0 — 2026-10-22 — `realtime-rooms` passes for a principal holding social:read: a realtime
 *     room appeared, closed, or a player came or went, so a lobby on screen re-reads the public room
 *     list instead of waiting for a Refresh (Band Jam). `realtime` itself stays infra: the
 *     operator's relay changes ride it (wish-realtime-huoneiden-muutokset-sovelluksille-aimeat-liven-kaut).
 *   v1.6.0 — 2026-10-20 — `contentclass` passes for a principal holding storage:read: the content
 *     class pipeline's facts changed (wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   v1.5.0 — 2026-10-18 — A workspace's own domain (`workspace:<organismId>/<ws>`) passes for a
 *     principal holding organism:read, as the `organisms` domain does.
 *   v1.0.0 — 2026-07-25 — Initial: scope-gated SSE domains (an app-grant stream no longer
 *     sees every domain in the owner's keyspace).
 *   v1.4.0 — 2026-09-19 — `ai-decisions` → ai:use: what the decision model decided (TARGET-080).
 *   v1.3.0 — 2026-09-16 — `mcp-servers` → mcp:read: the remote MCP servers this account has
 *     attached. The read word, not the manage word, because a list on screen goes stale otherwise.
 *   v1.2.0 — 2026-09-06 — `secrets` → secrets:manage: the owner's credential vault.
 *   v1.1.0 — 2026-08-08 — Domain wildcards are honoured, via utils/scope-coverage.ts. The lookup
 *     was exact-set only, so a principal holding `memory:*` passed every requireScope('memory:…')
 *     gate on the node and then heard nothing on the memory stream — the one place that read the
 *     wildcard as covering nothing.
 */

/**
 * Change domain → the scope a RESTRICTED principal must hold to be told about it.
 * Keys are the domain strings passed to `emitChange(domain, …)`. Anything not listed here
 * is invisible to restricted principals (operator/infra domains: config, features, admin-*,
 * federation, disputes, appeals, verification, totp, passkeys, ghii, owners, consent, flags,
 * instances, extensions, cortex, skills, portfolio, ecosystem-apps, presence, realtime).
 */
import { scopeIsCovered, isOutsideWildcard } from '../utils/scope-coverage.js';
import { isOwnerInPerson } from '../utils/gaii.js';
import { EXTENSION_DOMAIN_PREFIX, PACKAGE_DOMAIN_PREFIX, WORKSPACE_DOMAIN_PREFIX, packageDomain } from '../services/event-bus.js';
import { packageOfReadScope } from '../utils/package-read-scope.js';

export const DOMAIN_SCOPE: Readonly<Record<string, string>> = Object.freeze({
  // Owner data the app already reads
  memory: 'memory:read',
  personal: 'memory:read',
  files: 'storage:read',
  // A data package of the owner was published, ran again or was withdrawn (services/datapackage/
  // contract.ts DATAPACKAGES_DOMAIN): its versions and freshness changed. The word its reads ask.
  datapackages: 'storage:read',
  // The content class pipeline's facts about the owner's files and records (services/content/).
  contentclass: 'storage:read',

  // Structured spaces
  organisms: 'organism:read',
  schemas: 'organism:read',
  templates: 'organism:read',
  csm: 'organism:read',
  // An obliged organism's customer cards or suspicions changed (services/kyc/store.ts), sent only to that
  // organism's officers, staff and admins. The word the cards' own reads ask.
  kyc: 'compliance:read',
  msm: 'organism:read',

  // Public discovery surfaces
  catalogue: 'catalogue:read',
  apps: 'catalogue:read',
  // Feedback on one of the owner's apps came in or changed (services/app/feedback-ops.ts). The word
  // the feedback list asks: an agent that may handle the feedback hears that there is some.
  'app-feedback': 'app:write',
  // An app's plan changed: a choice on its structure page, or a line from the AI building it
  // (services/app/structure.ts). The word the plan's own read and write ask.
  'app-plans': 'app:write',
  // The people registered to an app without an account changed (services/app-parties/store.ts).
  // The word the list's own read asks (GET /v1/apps/{owner}/{filename}/parties).
  'app-parties': 'app:write',
  // The owner's receivers changed: made, approved, paused, rotated, stopped or deleted
  // (services/receivers/manage.ts). The word GET /v1/receivers asks; receivers:manage covers it.
  receivers: 'receivers:read',
  'app-store': 'catalogue:read',
  site: 'catalogue:read',

  // Social
  boards: 'social:read',
  groups: 'social:read',
  matches: 'social:read',
  // Realtime rooms came, went, or changed their player count. The room list it points at is
  // public (GET /v1/realtime/rooms needs no account), so the name tells an app nothing it could not
  // read; the read word still gates it, like every other social surface.
  'realtime-rooms': 'social:read',

  // Conversations
  messages: 'messages:read',
  'agent-messages': 'messages:read',
  chat: 'messages:read',

  // Economy
  wallet: 'wallet:read',
  finance: 'finance:read',
  outbound: 'outbound:send',
  signals: 'signals:read',
  companies: 'company:read',

  // Knowledge
  knowledge: 'knowledge:read',
  packages: 'knowledge:read',

  // The owner's fleet
  'agent-tasks': 'task:read',
  agents: 'task:read',
  work: 'task:read',
  actions: 'task:read',
  'agent-usage': 'task:read',
  // What the decision model decided (TARGET-080): the word every decide door already asks.
  'ai-decisions': 'ai:use',
  // Today's AI spend changed (services/ai/usage-record.ts): the sign-in pill's bolt reads it again.
  'ai-usage': 'ai:use',
  'agent-capabilities': 'task:read',
  'agent-directives': 'task:read',
  'agent-onboarding': 'task:read',
  // A trial run of an agent's crew ended (services/crews/ops.ts). The word the trial's own read asks
  // (GET /v1/agents/{name}/crew/try/{id}).
  'crew-try': 'memory:read',
  // The owner's agent goals (services/goals/): read with the same word as the tasks they become.
  goals: 'task:read',

  // Automation
  workflows: 'workflow:read',
  scheduler: 'workflow:read',

  // Nudges
  notifications: 'notifications:send',
  push: 'notifications:send',

  // The owner's secrets vault. The domain name alone says "a credential on this account changed",
  // which is exactly the kind of timing metadata this map exists to fence: only a principal the
  // owner ticked for the vault hears it. Deny-by-default would have handled it, but a name in the
  // map is a decision somebody made and an absence is a question nobody asked.
  secrets: 'secrets:manage',
  // Secret shares made by, waiting for, or asked of this account (services/secret-shares/). The same
  // fence as the vault: only a principal the owner ticked for shares hears that one changed.
  'secret-shares': 'secrets:share',
  // Ask someone who knows (services/help/): a question asked of this account, or one it asked,
  // changed. A principal that may answer for the owner hears it; the owner in person always does.
  help: 'help:answer',
  // Shared matters (services/matters/): one of this account's matters changed, by either person.
  matters: 'matters:write',
  // Learned rules (services/learned-rules/): a rule of this account was proposed, decided, checked or removed.
  'learned-rules': 'rules:write',
  // Team proposals (services/team/proposals.ts): what waits for this account's yes changed in a team.
  'team-proposals': 'organism:read',

  // Remote MCP servers. Gated on the READ word rather than the manage word, because the event says
  // "the set of attached servers changed" and that is what a reader of the list needs to hear —
  // an app holding mcp:use has a list on screen that would otherwise go stale until a reload.
  // The name alone is still timing metadata about this account's integrations, which is why it is
  // gated at all rather than left to deny-by-default.
  'mcp-servers': 'mcp:read',
  // The data an installed extension serves changed for this owner (services/extension-live/changed.ts).
  // This row stands for every `ext:<installer>/<name>` domain (filterDomains): the word is the one
  // a page needs to call an extension, so a page that cannot call it is not told about it either.
  'extension-data': 'ext:invoke',

  // The accounts an operator service covers changed, or the setting did (services/operator-services/
  // events.ts). Sent only to the operator accounts; among the things acting for them only the service's
  // credential, which holds this word no wildcard carries, hears it.
  'operator-services': 'operator:service-provision',
});

/**
 * True for a human owner session on the apex portal — the principal whose keyspace this is.
 * An app grant carries roles ['app'] (never 'owner'), so it is restricted even though it acts
 * on the owner's behalf; agents and ecosystem apps are restricted for the same reason.
 *
 * @deprecated Call isOwnerInPerson (utils/gaii.ts) instead. auth/account-security.ts exports a WIDER
 * function under this same name (the owner in person, or an account:security holder), and an import
 * of the wrong one would open every domain to such an agent. routes/sse.ts calls isOwnerInPerson
 * since 2026-12-14; this stays for the unit tests that import it by name.
 */
export function isOwnerPrincipal(auth: { roles?: string[] }): boolean {
  // The one role test (isOwnerInPerson), asked of the roles alone as this function always has: the
  // federated mark is not read here. A visitor's token carries the role `federated` and no `owner`
  // (utils/gaii.ts FEDERATED_ROLE), so it is restricted either way.
  return isOwnerInPerson({ roles: auth.roles ?? [] });
}

/**
 * The domains a wildcard scope ('*') never opens: a '*' principal hears one of these only while it
 * also holds the domain's own word (DOMAIN_SCOPE) exactly. Every domain whose word is outside every
 * wildcard (utils/scope-coverage.ts SCOPES_OUTSIDE_WILDCARD), as on REST, where requireScope refuses
 * such a word to a '*' principal: today `operator-services`, `secrets`, `secret-shares`, `help` and
 * `kyc`. Built from the map, so a new domain on such a word is fenced the same way.
 */
// process-local: a constant set built from DOMAIN_SCOPE at load, the same in every process; nothing breaks with a second process.
export const WILDCARD_NEVER_OPENS: ReadonlySet<string> = new Set(
  Object.entries(DOMAIN_SCOPE).filter(([, word]) => isOutsideWildcard(word)).map(([domain]) => domain),
);

/** The entry of an allow-set that passes every domain except the ones written `-<domain>` beside it. */
const ALL_EXCEPT = '*';

/**
 * The domains a restricted principal holding `scopes` may be told about, or `null` when no
 * filtering applies (owner sessions). A wildcard scope ('*') also disables filtering — the
 * node's own dev/default-scope escape hatch — except for the domains in WILDCARD_NEVER_OPENS whose
 * word the principal does not hold: the answer is then the set `{'*', '-<domain>', …}`, which
 * filterDomains reads as every domain but those.
 */
export function allowedDomains(scopes: string[] | undefined): Set<string> | null {
  const held = scopes ?? [];
  if (held.includes('*')) {
    const withheld = [...WILDCARD_NEVER_OPENS].filter((d) => !held.includes(DOMAIN_SCOPE[d])).map((d) => `-${d}`);
    return withheld.length ? new Set([ALL_EXCEPT, ...withheld]) : null;
  }
  const out = new Set<string>();
  for (const [domain, needed] of Object.entries(DOMAIN_SCOPE)) {
    // scopeIsCovered, not an exact-set lookup: a principal holding `memory:*` passes every
    // requireScope('memory:…') gate on the node and then heard nothing on the memory live-update
    // stream, because this one place read the domain wildcard as covering nothing.
    if (scopeIsCovered(held, needed)) out.add(domain);
  }
  // The word for one data package opens that package's own domain and not the shared `datapackages`,
  // whose timing would tell of the others.
  for (const word of held) {
    const name = packageOfReadScope(word);
    if (name) out.add(packageDomain(name));
  }
  return out;
}

/**
 * Keep only the domains this principal may see. `allow === null` passes everything through. A
 * workspace's own domain (`workspace:<organismId>/<ws>`) is one organism workspace, so it is read
 * with the word the `organisms` domain asks; who among those principals hears it at all is the
 * stream's members-only rule (routes/sse.ts).
 */
export function filterDomains(domains: string[], allow: Set<string> | null): string[] {
  if (!allow) return domains;
  if (allow.has(ALL_EXCEPT)) return domains.filter(d => !allow.has(`-${d}`));
  return domains.filter(d => allow.has(d)
    || (d.startsWith(PACKAGE_DOMAIN_PREFIX) && allow.has('datapackages'))
    || (d.startsWith(WORKSPACE_DOMAIN_PREFIX) && allow.has('organisms'))
    || (d.startsWith(EXTENSION_DOMAIN_PREFIX) && allow.has('extension-data')));
}
