/**
 * @file src/services/app-domains/internal/dns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node checks an owner's DNS records itself: the TXT record `_aimeat.<domain>` that
 *   proves the name is theirs, and the A, AAAA or CNAME record that points it at this server. It asks
 *   the resolver the operating system is set up with (node:dns), so the node makes outbound DNS
 *   queries, and only these (docs/it-adoption). Each lookup has a time limit; a failure other than
 *   "no such record" is reported as such and changes nothing the owner did.
 *
 *   POINTS HERE means: the name resolves to at least one address, and every address is this
 *   server's: the configured app_domains.ipv4 and app_domains.ipv6, and whatever
 *   app_domains.cname_target resolves to. One foreign address is enough to refuse, because a visitor
 *   whose resolver picks that one never reaches this server, and a certificate authority may not either.
 *
 *   THE TEST STAND-IN. When app_domains.dns_fake names a JSON file, the answers come from it, read on
 *   every check so a test can change them mid-run: `{ "<name>": { "a": [...], "aaaa": [...],
 *   "cname": "<name>" | null, "txt": [...] } }`, where `txt` is the TXT of `_aimeat.<name>`.
 *
 *   BOUNDED. Every check ends within LOOKUP_BUDGET_MS, whatever the name's servers do, and what is kept of
 *   an answer is at most DNS_KEEP addresses of each kind; POINTS HERE is decided on the full answer.
 *
 *   INTERNAL ADDRESSES. The resolver may answer names of the network the node stands in. An address of an
 *   internal network that is not this server's own is kept as PRIVATE_ADDRESS, and the CNAME that led
 *   there is not kept: the owner learns that the name does not point here, and nothing about the network.
 * @structure checkDns · ownershipTxt · expectedAddresses · lookupOf (the real resolver or the stand-in)
 * @usage const seen = await checkDns(config, 'calendar.example.com', token);
 * @version-history
 *   v1.1.0 — 2026-12-22 — ownershipTxt; a time limit for a whole check; at most DNS_KEEP addresses kept;
 *     internal addresses hidden (security review portion 30, F-317b3b5232, F-faa06e4c06, F-f332603976).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { Resolver } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { blockedIpReason } from '../../../utils/blocked-ip.js';
import type { DnsSeen } from '../../app-domains-record/contract.js';

type DnsConfig = Pick<AimeatConfig, 'appDomainsIpv4' | 'appDomainsIpv6' | 'appDomainsCnameTarget' | 'appDomainsDnsFake'>;

/** The most addresses kept of one kind. */
export const DNS_KEEP = 20;
/** One check, all its lookups together, ends within this. */
export const LOOKUP_BUDGET_MS = 10_000;
/** What an address of an internal network reads as (the pages have words for it, js/services/app-domains.js). */
export const PRIVATE_ADDRESS = 'private address';

/** One name's answers, whichever source gave them. Null for "no such record". */
interface Lookup {
  a(name: string): Promise<string[]>;
  aaaa(name: string): Promise<string[]>;
  cname(name: string): Promise<string | null>;
  txt(name: string): Promise<string[]>;
  /** Give up the lookups still waiting. */
  cancel?(): void;
}

/** `work`, or a TIMEOUT error after LOOKUP_BUDGET_MS, with the lookups still waiting given up. */
async function withinBudget<T>(lookup: Lookup, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('the DNS check took too long'), { code: 'TIMEOUT' })), LOOKUP_BUDGET_MS);
  });
  try {
    return await Promise.race([work, late]);
  } catch (err) {
    lookup.cancel?.();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** An address of an internal network. The documentation ranges (TEST-NET) are nobody's network. */
function isInternal(ip: string): boolean {
  const reason = blockedIpReason(ip);
  return reason !== null && !reason.startsWith('Reserved TEST-NET');
}

/** The DNS codes that mean "this name has no such record", not "the lookup failed". */
const ABSENT = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN', 'ENONAME']);

function realLookup(): Lookup {
  const r = new Resolver({ timeout: 4000, tries: 2 });
  const absent = <T>(fallback: T) => (err: unknown): T => {
    if (ABSENT.has(String((err as { code?: string })?.code))) return fallback;
    throw err;
  };
  return {
    a: name => r.resolve4(name).catch(absent<string[]>([])),
    aaaa: name => r.resolve6(name).catch(absent<string[]>([])),
    cname: name => r.resolveCname(name).then(c => (c[0] ?? '').toLowerCase().replace(/\.$/, '') || null).catch(absent<string | null>(null)),
    txt: name => r.resolveTxt(name).then(rows => rows.map(parts => parts.join(''))).catch(absent<string[]>([])),
    cancel: () => r.cancel(),
  };
}

interface FakeEntry { a?: string[]; aaaa?: string[]; cname?: string | null; txt?: string[] }

function fakeLookup(path: string): Lookup {
  const read = async (name: string): Promise<FakeEntry> => {
    const all = JSON.parse(await readFile(path, 'utf8')) as Record<string, FakeEntry>;
    return all[name] ?? {};
  };
  return {
    a: async name => (await read(name)).a ?? [],
    aaaa: async name => (await read(name)).aaaa ?? [],
    cname: async name => (await read(name)).cname ?? null,
    // The stand-in keeps the TXT of `_aimeat.<name>` on `<name>` itself.
    txt: async name => (await read(name.replace(/^_aimeat\./, ''))).txt ?? [],
  };
}

export function lookupOf(config: DnsConfig): Lookup {
  return config.appDomainsDnsFake ? fakeLookup(config.appDomainsDnsFake) : realLookup();
}

/**
 * Every address that counts as this server: the configured ones and what the CNAME target resolves to.
 * `failed` holds the error when the target's own lookup failed, so the list may miss an address.
 */
export async function expectedAddresses(config: DnsConfig, lookup: Lookup = lookupOf(config)): Promise<{ addresses: Set<string>; failed?: unknown }> {
  const addresses = new Set<string>([...config.appDomainsIpv4, ...config.appDomainsIpv6].map(s => s.toLowerCase()));
  if (config.appDomainsCnameTarget) {
    try {
      for (const ip of await lookup.a(config.appDomainsCnameTarget)) addresses.add(ip.toLowerCase());
      for (const ip of await lookup.aaaa(config.appDomainsCnameTarget)) addresses.add(ip.toLowerCase());
    } catch (err) {
      logger.warn('app-domains: the CNAME target did not resolve', { target: config.appDomainsCnameTarget, error: String(err) });
      return { addresses, failed: err };
    }
  }
  return { addresses };
}

/**
 * The tokens the name's ownership TXT record carries now, or null when the lookup failed: the caller
 * then knows nothing, and changes nothing.
 */
export async function ownershipTxt(config: DnsConfig, domain: string): Promise<Set<string> | null> {
  const lookup = lookupOf(config);
  try {
    const rows = await withinBudget(lookup, lookup.txt(`_aimeat.${domain}`));
    return new Set(rows.map(t => /^aimeat-verify=(\S+)$/.exec(t.trim())?.[1] ?? '').filter(Boolean));
  } catch (err) {
    logger.info('app-domains: the ownership record was not read', { domain, error: String(err) });
    return null;
  }
}

/** Check one address's records. Never throws: a failed lookup is reported in `error`. */
export async function checkDns(config: DnsConfig, domain: string, token: string): Promise<DnsSeen> {
  const checkedAt = new Date().toISOString();
  const lookup = lookupOf(config);
  try {
    const [txt, a, aaaa, cname, { addresses: expected, failed }] = await withinBudget(lookup, Promise.all([
      lookup.txt(`_aimeat.${domain}`), lookup.a(domain), lookup.aaaa(domain), lookup.cname(domain), expectedAddresses(config, lookup),
    ]));
    const all = [...a, ...aaaa].map(s => s.toLowerCase());
    const foreign = all.filter(ip => !expected.has(ip));
    // The node's own target did not resolve: an address that looks foreign may be this server's.
    if (failed && foreign.length) throw failed;
    const hidden = foreign.some(isInternal);
    const kept = (list: string[]) => [...new Set(list.map(ip => (!expected.has(ip.toLowerCase()) && isInternal(ip) ? PRIVATE_ADDRESS : ip)))].slice(0, DNS_KEEP);
    const more = Math.max(0, a.length - DNS_KEEP) + Math.max(0, aaaa.length - DNS_KEEP);
    return {
      checkedAt,
      txt: txt.some(t => t.trim() === `aimeat-verify=${token}`),
      pointsHere: all.length > 0 && foreign.length === 0,
      a: kept(a), aaaa: kept(aaaa), cname: hidden ? null : cname, foreign: kept(foreign), ...(more ? { more } : {}),
    };
  } catch (err) {
    const code = String((err as { code?: string })?.code ?? '') || String(err);
    return { checkedAt, txt: false, pointsHere: false, a: [], aaaa: [], cname: null, foreign: [], error: code.slice(0, 200) };
  }
}
