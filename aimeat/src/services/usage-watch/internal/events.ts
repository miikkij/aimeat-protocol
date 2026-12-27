/**
 * @file src/services/usage-watch/internal/events.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Turns what the node already records into the one act shape the watch judges
 *   (types.ts WatchEvent): a call from the usage stream, a line of the refusal log, an answer the
 *   node gave (a 404, a 429) and a signal a service sends. Every address is cut to the operator's
 *   precision here, before any window or finding holds it (G4), and the known harmless sources are
 *   looked up here, once per act.
 *
 *   WHAT IS NEVER COPIED. No body, no query string, no record value and no credential: the act is the
 *   route, the tool name or the signal's name, its target is a path or an id, and a credential is
 *   only its kind and the short digest the refusal log already writes (G3).
 * @structure WatchContext · actorKindOf · ownerOf · knownSourceOf · fromUsageCall · fromRefusal ·
 *   fromResponse · fromSignal · SignalInput
 * @version-history
 *   v1.0.1 — 2026-12-24 — A signal of the node itself (actorKind `node`) belongs to no account (security review, item 49.3).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import type { UsageCallRecord } from '../../../storage/interface.js';
import { truncateIp, type IpPrecision } from '../../../utils/ip-precision.js';
import { usageActorOfPrincipal, usageActorOfRoles } from '../../caller-facts.js';
import type { WatchEvent } from '../../usage-watch-record/types.js';

export interface WatchContext {
  nodeId: string;
  precision: IpPrecision;
  /** Lower-case user-agent words and address prefixes (config usage_watch.known_sources). */
  knownSources: readonly string[];
}

const ADDRESS_LIKE = /^[0-9a-f:.]+(\/\d{1,3})?$/i;

/** The known harmless source a request matches: a user-agent word, or an address or prefix. */
export function knownSourceOf(ctx: WatchContext, ua: string, ip: string, source: string): string {
  const lowerUa = ua.toLowerCase();
  for (const raw of ctx.knownSources) {
    const k = raw.trim().toLowerCase();
    if (!k) continue;
    if (ADDRESS_LIKE.test(k) && (k.includes('.') || k.includes(':'))) {
      const prefix = k.replace(/\/\d{1,3}$/, '').replace(/(\.0)+$/, '.').replace(/::$/, ':');
      if ((ip && ip.toLowerCase().startsWith(prefix)) || (source && source.toLowerCase().startsWith(prefix))) return raw;
    } else if (lowerUa.includes(k)) {
      return raw;
    }
  }
  return '';
}

/** The person an identity acts for: a GHII as it is, the owner part of an agent's or app's identity. */
export function ownerOf(principal: string, nodeId: string): string {
  if (!principal) return '';
  const hash = principal.indexOf('#');
  const rest = hash >= 0 ? principal.slice(hash + 1) : principal;
  return rest.includes('@') ? rest : `${rest}@${nodeId}`;
}

/**
 * The kind of caller, in the usage stream's words: from the roles a token carries, or, for a signal
 * that names only the principal, from the identity's shape (services/caller-facts.ts answers both).
 * A visitor from another node and an operator in person are told apart here, because a rule asks.
 */
export function actorKindOf(roles: readonly string[] | undefined, principal: string): string {
  const r = roles ?? [];
  if (!principal) return 'anon';
  if (r.includes('federated')) return 'federated';
  if (!r.length) return usageActorOfPrincipal(principal);
  const kind = usageActorOfRoles(r);
  return kind === 'owner' && (r.includes('operator') || r.includes('admin')) ? 'operator' : kind;
}

/**
 * The principal as the usage stream names it: an owner's token carries the bare account name as its
 * subject, and the stream, the findings and the timeline name the person by their full GHII.
 */
export function principalId(sub: string, kind: string, nodeId: string): string {
  if (!sub || sub.includes('@')) return sub;
  return kind === 'owner' || kind === 'operator' ? `${sub}@${nodeId}` : sub;
}

function base(): Omit<WatchEvent, 'stream'> {
  return {
    at: Date.now(), entry: '', actor: '', actor_kind: 'anon', owner: '', act: '', target: '', outcome: 'ok',
    status: 0, code: '', source: '', ua: '', credential: '', credential_digest: '', known: '', ref: '', n: 0,
  };
}

/** A call from the usage stream; the address and user agent come from the request it was made in. */
export function fromUsageCall(ctx: WatchContext, call: UsageCallRecord, client?: { ip: string; ua: string }): WatchEvent {
  const ip = client?.ip ?? '';
  const ua = client?.ua ?? '';
  const source = truncateIp(ip, ctx.precision);
  const target = typeof call.meta?.target === 'string' ? call.meta.target
    : call.meta?.target && typeof call.meta.target === 'object' ? Object.values(call.meta.target as Record<string, unknown>).filter(v => typeof v === 'string').join('/')
    : call.counterpartyGhii ?? '';
  return {
    ...base(), stream: 'usage', at: Date.parse(call.ts) || Date.now(), entry: call.surface,
    actor: call.actorGaii || call.ownerGhii || '', actor_kind: call.actorKind || 'anon', owner: call.ownerGhii || '',
    act: call.coordinate, target: String(target).slice(0, 300), outcome: call.outcome,
    code: call.reason ?? '', source, ua, known: knownSourceOf(ctx, ua, ip, source), ref: call.id,
  };
}

/** The fields the refusal log writes for one refusal (services/security/auth-audit.ts recordAuthFailure). */
export interface RefusalFields {
  status: number; code: string; reason: string; method: string; path: string; ip: string; ua: string;
  credential: string; credential_digest: string;
  principal?: { sub: string; owner: string; roles: string[]; anonymous?: boolean };
}

/** A line of the refusal log. A wrong password names the account tried as its target. */
export function fromRefusal(ctx: WatchContext, f: RefusalFields, at = Date.now()): WatchEvent {
  const source = truncateIp(f.ip, ctx.precision);
  // The shared anonymous identity a node without sign-in gives every visitor names nobody: the caller
  // is unidentified, and the network is what the rules count by.
  const sub = f.principal && !f.principal.anonymous ? f.principal.sub : '';
  const kind = actorKindOf(f.principal?.roles, sub);
  const actor = principalId(sub, kind, ctx.nodeId);
  const tried = /for "([^"]{1,200})"/.exec(f.reason)?.[1] ?? /was trying "([^"]{1,200})"/.exec(f.reason)?.[1];
  return {
    ...base(), stream: 'refusal', at,
    entry: f.path.startsWith('/v1/mcp') || f.path === '/mcp' ? 'mcp' : 'http',
    actor, actor_kind: kind,
    owner: sub && f.principal?.owner ? ownerOf(f.principal.owner, ctx.nodeId) : '',
    act: `${f.method} ${f.path}`.slice(0, 300), target: tried ? `account:${tried.toLowerCase()}` : f.path.slice(0, 300),
    outcome: 'refused', status: f.status, code: f.code, source, ua: f.ua.slice(0, 200),
    credential: f.credential, credential_digest: f.credential_digest,
    known: knownSourceOf(ctx, f.ua, f.ip, source), ref: new Date(at).toISOString(),
  };
}

/** An answer the node gave that no other record keeps: a 404 or a 429. */
export function fromResponse(ctx: WatchContext, r: {
  status: number; method: string; route: string; path: string; ip: string; ua: string;
  principal?: string; roles?: string[]; owner?: string; code?: string;
}): WatchEvent {
  const source = truncateIp(r.ip, ctx.precision);
  const kind = actorKindOf(r.roles, r.principal ?? '');
  const actor = principalId(r.principal ?? '', kind, ctx.nodeId);
  return {
    ...base(), stream: 'response', entry: r.path.startsWith('/v1/mcp') ? 'mcp' : 'http',
    actor, actor_kind: kind, owner: r.owner ? ownerOf(r.owner, ctx.nodeId) : '',
    act: `${r.method} ${r.route}`.slice(0, 300), target: r.path.slice(0, 300),
    outcome: r.status >= 500 ? 'error' : 'refused', status: r.status, code: r.code ?? '', source, ua: r.ua.slice(0, 200),
    known: knownSourceOf(ctx, r.ua, r.ip, source), ref: new Date().toISOString(),
  };
}

/** What a service tells the watch (services/usage-watch/signal.ts watchSignal). */
export interface SignalInput {
  /** account_registered, mail_sent, mail_refused, extension_fetch, app_published, content_risk_mark,
   *  payment_failed, dispute_opened, organism_exported, watch_config, incident_deleted. */
  name: string;
  actor?: string;
  actorKind?: string;
  owner?: string;
  target?: string;
  code?: string;
  entry?: string;
  outcome?: WatchEvent['outcome'];
  n?: number;
  /** The client, when the service knows it; otherwise the request the signal is sent in is asked. */
  client?: { ip: string; ua: string };
}

export function fromSignal(ctx: WatchContext, s: SignalInput, client?: { ip: string; ua: string }): WatchEvent {
  const c = s.client ?? client;
  const source = truncateIp(c?.ip ?? '', ctx.precision);
  const actor = s.actor ?? '';
  return {
    ...base(), stream: 'signal', entry: s.entry ?? s.name, act: s.name,
    actor, actor_kind: s.actorKind ?? (actor ? actorKindOf(undefined, actor) : 'anon'),
    // `node` names the node or a source of its settings, which is nobody's account whatever the name.
    owner: s.owner ?? (actor && s.actorKind !== 'node' ? ownerOf(actor, ctx.nodeId) : ''), target: (s.target ?? '').slice(0, 300),
    outcome: s.outcome ?? 'ok', code: (s.code ?? '').slice(0, 200), source, ua: (c?.ua ?? '').slice(0, 200),
    known: c ? knownSourceOf(ctx, c.ua, c.ip, source) : '', ref: new Date().toISOString(), n: s.n ?? 0,
  };
}
