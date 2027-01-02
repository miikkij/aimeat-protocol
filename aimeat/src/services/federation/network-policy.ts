/**
 * @file network-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Federation network-policy document (Phase B governance). A declarative,
 *   versioned, genesis-signed doc with a FIXED set of measurable criteria (no DSL):
 *   auto-admit conditions for visiting peers, and the criteria a visiting peer must MEET to become
 *   eligible for promotion to member.
 *   The genesis/anchor operator authors it; peers fetch + signature-verify + version-gate +
 *   cache it, then measure joining/visiting peers against it. Promotion itself stays a
 *   deliberate LOCAL operator action (vouch) — this only decides eligibility.
 * @structure
 *   - NetworkPolicyDoc + DEFAULT_NETWORK_POLICY + coercePolicy()
 *   - policySignString() — canonical string signed/verified for a doc
 *   - getActivePolicy(storage) / storeActivePolicy() — the stored doc, else the default
 *   - readPolicyOrNull(storage) — the same, null when it could not be read
 *   - evaluateAutoAdmit(introduce, policy) — domain + protocol gate for open-join
 *   - evaluatePromotion(metrics, policy) — { eligible, failing[] } for visiting→member
 * @usage import { getActivePolicy, evaluatePromotion } from './network-policy.js';
 * @version-history
 *   2026-12-26 — The permission caps for visiting peers are gone from the policy: they were stored and signed,
 *     and nothing applied them. The signed text stays the one an earlier version writes and verifies, and a
 *     policy signed with values of its own still loads (security review, decision U4-14).
 *   2026-12-26 — A domain rule names a host at any port and with or without a final dot (F-db88f50ee9). A
 *     policy that could not be read is no longer answered as the default: getActivePolicy throws, and
 *     readPolicyOrNull gives null, for which nobody is admitted or found eligible (F-b3dace63b9;
 *     security review portion 66).
 *   v1.1.0 — 2026-10-11 — The minimum-protocol gates compare versions (utils/protocol-version.ts),
 *     not strings: "5.0" and "2026-11" had sorted below "v1", and a value in an unknown format is
 *     no longer ranked lower than a known one.
 *   v1.0.0 — 2026-06-19 — Initial network-policy doc + evaluators (genesis-defined criteria).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { DEFAULT_PROTOCOL_VERSION, isBelowProtocolVersion } from '../../utils/protocol-version.js';

/** System identity + key the active network policy is stored under. */
export const NETWORK_POLICY_GAII = '__network_policy__';
export const NETWORK_POLICY_KEY = 'network-policy.active';

interface SignedVisitingCaps {
  share_catalogue: boolean;
  replicate_memory: boolean;
  allow_routing: boolean;
  allow_federated_auth: boolean;
}

/**
 * The visiting limits were a setting of this policy until 2026-12-26. Nothing applied them, so the setting is
 * gone: what a visiting peer may do is decided by its tier (services/federation-record/tiers.ts) alone. The four
 * fields are still part of the text the policy is signed over, because a node of an earlier version signs and
 * verifies the text with them, and fills in these values where a policy has none. So policySignString() puts
 * these values in for a policy without the fields, and a policy that was signed with other values keeps them,
 * or its signature would no longer hold.
 */
const SIGNED_VISITING_CAPS: SignedVisitingCaps = {
  share_catalogue: true,
  replicate_memory: false,
  allow_routing: false,
  allow_federated_auth: false,
};

export interface NetworkPolicyDoc {
  policy_version: number;
  issued_by: string;
  issued_at: string;
  signature?: string;
  auto_admit: {
    enabled: boolean;
    require_signed_introduce: boolean;
    min_protocol_version: string;
    domain_allow: string[];
    domain_block: string[];
  };
  /** Only on a policy that was signed with it before the setting was removed: signed bytes, not a rule. See SIGNED_VISITING_CAPS. */
  visiting_permission_caps?: SignedVisitingCaps;
  promotion_criteria: {
    require_signed_introduce: boolean;
    min_protocol_version: string;
    min_availability_pct: number;
    min_days_active: number;
    min_successful_work: number;
    max_active_flags: number;
    domain_allow: string[];
    domain_block: string[];
  };
}

export const DEFAULT_NETWORK_POLICY: NetworkPolicyDoc = {
  policy_version: 0,
  issued_by: '',
  issued_at: '1970-01-01T00:00:00.000Z',
  auto_admit: {
    enabled: true,
    require_signed_introduce: true,
    min_protocol_version: 'v1',
    domain_allow: [],
    domain_block: [],
  },
  promotion_criteria: {
    require_signed_introduce: true,
    min_protocol_version: 'v1',
    min_availability_pct: 90,
    min_days_active: 7,
    min_successful_work: 3,
    max_active_flags: 0,
    domain_allow: [],
    domain_block: [],
  },
};

const asBool = (v: unknown, d: boolean) => typeof v === 'boolean' ? v : d;
const asNum = (v: unknown, d: number) => typeof v === 'number' && Number.isFinite(v) ? v : d;
const asStr = (v: unknown, d: string) => typeof v === 'string' ? v : d;
const asArr = (v: unknown) => Array.isArray(v) ? v.filter(x => typeof x === 'string') as string[] : [];

/**
 * The signed visiting limits of a stored or received policy when they are not SIGNED_VISITING_CAPS, else
 * undefined: the document then has no such field, and policySignString() gives the same text.
 */
function signedCapsOf(value: unknown): SignedVisitingCaps | undefined {
  const c = (value ?? {}) as Record<string, unknown>, D = SIGNED_VISITING_CAPS;
  const caps: SignedVisitingCaps = {
    share_catalogue: asBool(c.share_catalogue, D.share_catalogue),
    replicate_memory: asBool(c.replicate_memory, D.replicate_memory),
    allow_routing: asBool(c.allow_routing, D.allow_routing),
    allow_federated_auth: asBool(c.allow_federated_auth, D.allow_federated_auth),
  };
  return JSON.stringify(caps) === JSON.stringify(D) ? undefined : caps;
}

/** Coerce an arbitrary stored/received value into a valid policy doc (per-field fallback to defaults). */
export function coercePolicy(value: unknown): NetworkPolicyDoc {
  const v: Record<string, unknown> = (value && typeof value === 'object') ? value as Record<string, unknown> : {};
  const caps = signedCapsOf(v.visiting_permission_caps);
  const aa = (v.auto_admit ?? {}) as Record<string, unknown>,
    pc = (v.promotion_criteria ?? {}) as Record<string, unknown>;
  const D = DEFAULT_NETWORK_POLICY;
  return {
    policy_version: asNum(v.policy_version, D.policy_version),
    issued_by: asStr(v.issued_by, D.issued_by),
    issued_at: asStr(v.issued_at, D.issued_at),
    signature: typeof v.signature === 'string' ? v.signature : undefined,
    auto_admit: {
      enabled: asBool(aa.enabled, D.auto_admit.enabled),
      require_signed_introduce: asBool(aa.require_signed_introduce, D.auto_admit.require_signed_introduce),
      min_protocol_version: asStr(aa.min_protocol_version, D.auto_admit.min_protocol_version),
      domain_allow: asArr(aa.domain_allow),
      domain_block: asArr(aa.domain_block),
    },
    ...(caps ? { visiting_permission_caps: caps } : {}),
    promotion_criteria: {
      require_signed_introduce: asBool(pc.require_signed_introduce, D.promotion_criteria.require_signed_introduce),
      min_protocol_version: asStr(pc.min_protocol_version, D.promotion_criteria.min_protocol_version),
      min_availability_pct: asNum(pc.min_availability_pct, D.promotion_criteria.min_availability_pct),
      min_days_active: asNum(pc.min_days_active, D.promotion_criteria.min_days_active),
      min_successful_work: asNum(pc.min_successful_work, D.promotion_criteria.min_successful_work),
      max_active_flags: asNum(pc.max_active_flags, D.promotion_criteria.max_active_flags),
      domain_allow: asArr(pc.domain_allow),
      domain_block: asArr(pc.domain_block),
    },
  };
}

/**
 * Canonical string a genesis node signs (and a peer verifies) for a policy doc — excludes `signature`. The
 * order and the visiting limits are the text every version signs (SIGNED_VISITING_CAPS).
 */
export function policySignString(doc: NetworkPolicyDoc): string {
  const { policy_version, issued_by, issued_at, auto_admit, promotion_criteria } = doc;
  return JSON.stringify({
    policy_version, issued_by, issued_at, auto_admit,
    visiting_permission_caps: doc.visiting_permission_caps ?? SIGNED_VISITING_CAPS,
    promotion_criteria,
  });
}

/**
 * Resolve the active policy from storage (the stored doc, else the default). Read straight from
 * storage on each call — NOT a module cache — so multiple node instances in one process (tests)
 * never share state; reads are infrequent (introduce / promote / peer-list), so this is cheap.
 * Throws when the read fails: a policy that could not be read is not the default one.
 */
export async function getActivePolicy(storage: Storage): Promise<NetworkPolicyDoc> {
  const rec = await storage.getMemory(NETWORK_POLICY_GAII, NETWORK_POLICY_KEY);
  return rec ? coercePolicy(rec.value) : DEFAULT_NETWORK_POLICY;
}

/** The active policy, or null when it could not be read: evaluateAutoAdmit and evaluatePromotion answer no for it. */
export async function readPolicyOrNull(storage: Storage): Promise<NetworkPolicyDoc | null> {
  try {
    return await getActivePolicy(storage);
  } catch (err) {
    logger.error('network policy: could not be read, so nobody is admitted or promoted by it now', { error: String(err) });
    return null;
  }
}

/** Persist the policy doc under the system identity. */
export async function storeActivePolicy(storage: Storage, doc: NetworkPolicyDoc): Promise<void> {
  const now = new Date().toISOString();
  const existing = await storage.getMemory(NETWORK_POLICY_GAII, NETWORK_POLICY_KEY);
  await storage.setMemory({
    key: NETWORK_POLICY_KEY,
    ownerGaii: NETWORK_POLICY_GAII,
    value: doc as unknown as Record<string, unknown>,
    visibility: 'public',
    tags: ['federation', 'network-policy'],
    ttlHours: null,
    version: (existing?.version ?? 0) + 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

interface HostPort { host: string; port: string }

/** The host an address names, in the form the URL parser gives it and without a final dot, and its port. */
function hostOf(url: string): HostPort {
  if (!URL.canParse(url)) return { host: '', port: '' };   // Not an address: no rule names it.
  const u = new URL(url);
  return { host: u.hostname.toLowerCase().replace(/\.$/, ''), port: u.port || (u.protocol === 'http:' ? '80' : '443') };
}

/**
 * Whether a domain rule names this address: the domain itself or one under it, at any port. A rule
 * written with a port (`peer.example:8443`) is for that port alone.
 */
function ruleNames(rule: string, at: HostPort): boolean {
  const text = rule.trim();
  const { host } = hostOf(`https://${text}`);
  const port = /:(\d+)$/.exec(text)?.[1];
  return host !== '' && (at.host === host || at.host.endsWith(`.${host}`)) && (port === undefined || Number(port) === Number(at.port));
}

function domainOk(at: HostPort, allow: string[], block: string[]): boolean {
  if (block.some(b => ruleNames(b, at))) return false;
  return allow.length === 0 || allow.some(a => ruleNames(a, at));
}

/**
 * Gate an open-join introduction against the policy's auto_admit rules (domain + protocol). With no
 * policy (readPolicyOrNull: it could not be read) nobody is admitted, and the introduction waits for
 * the operator.
 */
export function evaluateAutoAdmit(introduce: { node_url: string; protocol_version?: string }, policy: NetworkPolicyDoc | null): { allowed: boolean; reason?: string } {
  if (!policy) return { allowed: false, reason: 'The network policy could not be read' };
  const aa = policy.auto_admit;
  if (!aa.enabled) return { allowed: false, reason: 'Auto-admit is disabled by network policy' };
  const at = hostOf(introduce.node_url);
  if (!domainOk(at, aa.domain_allow, aa.domain_block)) return { allowed: false, reason: `Domain ${at.host} is not permitted to auto-join` };
  const pv = introduce.protocol_version ?? DEFAULT_PROTOCOL_VERSION;
  if (isBelowProtocolVersion(pv, aa.min_protocol_version)) return { allowed: false, reason: `Protocol ${pv} below required ${aa.min_protocol_version}` };
  return { allowed: true };
}

export interface PromotionMetrics {
  availabilityPct: number | null;
  daysActive: number;
  successfulWork: number;
  activeFlags: number;
  signedIntroduce: boolean;
  /** The protocol version the peer's card states (peer-version.ts); undefined when it states none, which reads as v1. */
  protocolVersion?: string;
  nodeUrl: string;
}

/**
 * Measure a visiting peer against the promotion criteria. Returns eligibility + failing criteria. With no
 * policy (it could not be read) the peer is not eligible, `policy_unreadable`, and the operator's `force`
 * still promotes it.
 */
export function evaluatePromotion(metrics: PromotionMetrics, policy: NetworkPolicyDoc | null): { eligible: boolean; failing: string[] } {
  if (!policy) return { eligible: false, failing: ['policy_unreadable'] };
  const c = policy.promotion_criteria;
  const failing: string[] = [];
  if (c.require_signed_introduce && !metrics.signedIntroduce) failing.push('signed_introduce');
  if ((metrics.availabilityPct ?? 0) < c.min_availability_pct) failing.push('availability');
  if (metrics.daysActive < c.min_days_active) failing.push('days_active');
  if (metrics.successfulWork < c.min_successful_work) failing.push('successful_work');
  if (metrics.activeFlags > c.max_active_flags) failing.push('active_flags');
  if (isBelowProtocolVersion(metrics.protocolVersion, c.min_protocol_version)) failing.push('protocol_version');
  if (!domainOk(hostOf(metrics.nodeUrl), c.domain_allow, c.domain_block)) failing.push('domain');
  return { eligible: failing.length === 0, failing };
}
