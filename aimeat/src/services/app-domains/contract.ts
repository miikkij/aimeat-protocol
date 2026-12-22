/**
 * @file src/services/app-domains/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of an app's own domain (wish-appille-oma-domain-fqdn, brief doc-mwh5tj0322hx):
 *   the record the table keeps (storage/types/app-domains.ts), its states, and how the state follows
 *   from the record. One place, so the service, the sweep, the certificate task and the views read
 *   one answer to "is this address live".
 *
 *   THE LIFE OF A DOMAIN. The owner adds it, and the node shows two DNS records: a TXT record that
 *   proves the name is the owner's, and an A/AAAA or CNAME record that points it at this server. The
 *   node checks them itself (dns.ts). On a node where an operator approves (policy.ts), the address
 *   waits for that too. Then the server's certificate task asks for a certificate (cert-task.ts), and
 *   when it reports one, the address is live. A live address whose DNS stops pointing here is
 *   failing at once, still served for FAIL_SUSPEND_DAYS, then suspended, and removed after
 *   FAIL_REMOVE_DAYS (decided 2026-11-15). An address that was verified and lost its DNS before it had a
 *   certificate, or whose certificate ran out while its DNS was wrong, is not served; it is removed
 *   FAIL_REMOVE_DAYS after its DNS was lost, too (`lostSince`).
 *
 *   PROVEN. The TXT record is the one proof of who holds the name. Until it was seen the row is a claim:
 *   it takes no certificate, and an account that proves the name takes the name over (claim.ts).
 * @structure APP_DOMAIN_SPEC · AppDomainState · AppDomainRecord · AppDomainEvent · DnsSeen · stateOf ·
 *   isServed · withEvent · hasCertificate · suspendedByOperator · requestIdOf · resolvesNowhere · constants
 * @usage const state = stateOf(record, new Date().toISOString());
 * @version-history
 *   v1.1.0 — 2026-12-22 — hasCertificate, suspendedByOperator, requestIdOf, resolvesNowhere; `lostSince`,
 *     `approval.requestId`, `dns.more` and `dns.failures` (security review portion 30).
 *   v1.0.0 — 2026-12-01 — Initial.
 */

export const APP_DOMAIN_SPEC = 'aimeat.app-domain/v1';

/** A live address whose DNS stopped pointing here is suspended after this many days. */
export const FAIL_SUSPEND_DAYS = 7;
/** ... and removed after this many. */
export const FAIL_REMOVE_DAYS = 30;
/** An address that never got its DNS right is removed after this many days of waiting. */
export const UNVERIFIED_REMOVE_DAYS = 30;
/** The events an address keeps; the oldest drop off past this. */
export const HISTORY_MAX = 100;
/** The certificate task is late after this many hours without a run (decided 2026-11-15). */
export const TASK_LATE_HOURS = 6;

/**
 * Where an address stands.
 * - `waiting_dns`: the owner's turn; the TXT or the pointing record is not (yet) seen.
 * - `waiting_approval`: an operator's turn (only on a node where an operator approves).
 * - `waiting_certificate`: the node's turn; the certificate task fetches the certificate.
 * - `live`: served.
 * - `failing`: was live, its DNS no longer points here; still served until it is suspended.
 * - `suspended`: not served; an operator suspended it, or it failed for FAIL_SUSPEND_DAYS.
 * - `declined`: an operator declined it.
 * - `ended`: the end date an operator approved it to has passed.
 */
export type AppDomainState =
  | 'waiting_dns' | 'waiting_approval' | 'waiting_certificate' | 'live' | 'failing'
  | 'suspended' | 'declined' | 'ended';

/** What the last DNS check saw. */
export interface DnsSeen {
  checkedAt: string;
  /** The TXT record `_aimeat.<domain>` carries this address's token. */
  txt: boolean;
  /** Every address the name resolves to is this server's, and there is at least one. Decided on the full answer. */
  pointsHere: boolean;
  /**
   * The addresses, at most DNS_KEEP of each kind (`more` counts the rest). An address of an internal
   * network reads PRIVATE_ADDRESS (dns.ts): the owner learns that it is not this server, not which it is.
   */
  a: string[];
  aaaa: string[];
  /** The CNAME the name has, when it has one; null too when the name leads to an internal network. */
  cname: string | null;
  /** Addresses the name resolves to that are not this server's. */
  foreign: string[];
  /** How many addresses were seen and not kept. */
  more?: number;
  /** A lookup that failed for another reason than "no such record" (a timeout, a refused query). */
  error?: string;
  /** Failed lookups in a row; the next check waits longer (check.ts nextCheckAt). */
  failures?: number;
}

export interface AppDomainEvent {
  at: string;
  /** added, dns_ok, dns_lost, approved, declined, requested, certificate, certificate_failed, live,
   *  primary, mode, suspended, resumed, ended, removed_by_node, renewed ... */
  kind: string;
  /** The principal, or `node` for what the node did by itself. */
  by: string;
  note?: string;
}

export interface AppDomainApproval {
  /** Whether this address needs an operator's approval. */
  required: boolean;
  status: 'not_needed' | 'waiting' | 'approved' | 'declined';
  /**
   * Names this request: a new one for each ask, so a decision reaches the request the operator read and
   * not one made after it (requestIdOf). Absent on a request from before 2026-12-22.
   */
  requestId?: string;
  /** Why the owner wants it (asked on a node where an operator approves). */
  reason?: string;
  /** The end date the owner asked for, ISO; absent is no end date. */
  until?: string;
  /** How it came to be allowed: self (the node's setting), operator, trusted-opener (the operators trust this owner). */
  under?: 'self' | 'operator' | 'trusted-opener';
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

export interface AppDomainCert {
  status: 'none' | 'issued' | 'failed';
  issuedAt?: string;
  expiresAt?: string;
  lastError?: string;
  /** Failed attempts in a row; the next try waits longer (Let's Encrypt allows 5 failures an hour). */
  attempts: number;
  /** The task asks again no earlier than this. */
  nextTryAt?: string;
  reportedAt?: string;
}

/** The record column of one AppDomain row (storage/types/app-domains.ts). */
export interface AppDomainRecord {
  spec: typeof APP_DOMAIN_SPEC;
  /** ASCII form, the row's key. */
  domain: string;
  /** The form a person reads (Unicode for an IDN). */
  display: string;
  /** Bare account name of the app owner. */
  owner: string;
  filename: string;
  /**
   * The app's label on the app host when the domain was added (services/subdomain/names.ts), which the
   * domain stands in for. The serving path reads the label's binding again on every request, so a
   * label an operator turned off serves nothing here either.
   */
  label: string;
  /** This is the app's primary address: links, search engines and mail use it. */
  primary: boolean;
  /** The app's other addresses: `redirect` to the primary (recommended), or `site`, each its own. */
  others: 'redirect' | 'site';
  /** The value the TXT record `_aimeat.<domain>` must carry: `aimeat-verify=<token>`. */
  token: string;
  addedBy: string;
  addedAt: string;
  approval: AppDomainApproval;
  dns: DnsSeen | null;
  /** When the next DNS check is due. */
  nextCheckAt: string;
  /** When the DNS was first seen right, ISO; absent until then. */
  verifiedAt?: string;
  cert: AppDomainCert;
  /** Set when a live address's DNS stopped pointing here; cleared when it points here again. */
  failingSince?: string;
  /** Set when a verified address without a valid certificate lost its DNS; cleared when it is right again. */
  lostSince?: string;
  /**
   * Set when the address is not served: by an operator (by its principal, or `operator` when the
   * suspension was kept from an earlier row of the name, suspensions.ts) or by the node (`node`).
   */
  suspended?: { by: string; at: string; reason: string };
  history: AppDomainEvent[];
}

/** The state an address is in at `now` (ISO). */
export function stateOf(r: AppDomainRecord, now: string): AppDomainState {
  if (r.suspended) return 'suspended';
  if (r.approval.status === 'declined') return 'declined';
  if (r.approval.until && r.approval.until <= now) return 'ended';
  const dnsOk = !!r.dns?.txt && !!r.dns?.pointsHere;
  const certOk = r.cert.status === 'issued' && (!r.cert.expiresAt || r.cert.expiresAt > now);
  if (r.failingSince && certOk) return 'failing';
  if (!r.verifiedAt || (!dnsOk && !certOk)) return 'waiting_dns';
  if (r.approval.required && r.approval.status !== 'approved') return 'waiting_approval';
  if (!certOk) return 'waiting_certificate';
  return 'live';
}

/** The node answers requests on the address: live, or failing and not yet suspended. */
export function isServed(state: AppDomainState): boolean {
  return state === 'live' || state === 'failing';
}

/** The certificate task got a certificate for this address, and it has not reported it gone. */
export function hasCertificate(r: AppDomainRecord): boolean {
  return !!r.cert.issuedAt || r.cert.status === 'issued';
}

/** An operator suspended the address; the node's own suspension (its DNS failed) is not one. */
export function suspendedByOperator(r: AppDomainRecord): boolean {
  return !!r.suspended && r.suspended.by !== 'node';
}

/** What names the request an operator reads and decides. */
export function requestIdOf(r: AppDomainRecord): string {
  return r.approval.requestId ?? r.addedAt;
}

/** The last check got an answer, and the name leads to no address at all. */
export function resolvesNowhere(dns: DnsSeen | null): boolean {
  return !!dns && !dns.error && !dns.cname && dns.a.length === 0 && dns.aaaa.length === 0 && dns.foreign.length === 0;
}

/** The record with one more event, the oldest dropped past HISTORY_MAX. */
export function withEvent(r: AppDomainRecord, ev: AppDomainEvent): AppDomainRecord {
  const history = [...r.history, ev];
  return { ...r, history: history.length > HISTORY_MAX ? history.slice(history.length - HISTORY_MAX) : history };
}

/** The record without the failing marks and, with `suspension`, without the suspension too. */
export function cleared(r: AppDomainRecord, suspension: boolean): AppDomainRecord {
  const next = { ...r };
  delete next.failingSince;
  delete next.lostSince;
  if (suspension) delete next.suspended;
  return next;
}

/** The record from a row's JSON, or null when it is not one. */
export function parseRecord(v: unknown): AppDomainRecord | null {
  const r = v as AppDomainRecord | null | undefined;
  return r && r.spec === APP_DOMAIN_SPEC && typeof r.domain === 'string' && r.approval && r.cert && Array.isArray(r.history) ? r : null;
}

/** `owner/filename`, the row's appId. */
export const appIdOf = (owner: string, filename: string) => `${owner}/${filename}`;
