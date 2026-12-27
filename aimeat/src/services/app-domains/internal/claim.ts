/**
 * @file src/services/app-domains/internal/claim.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who holds a name when two accounts ask for it. The proof is the TXT record
 *   `_aimeat.<name>`, and only the person who holds the name can write it (security review portion 30,
 *   F-039001aab5, F-7f76245d60).
 *
 *   ONE TOKEN PER ACCOUNT AND NAME. The value an account puts in that record follows from the account
 *   and the name, so an account whose name is taken by another account's claim is told its own value in
 *   the refusal (DOMAIN_TAKEN), before it has a row. It adds the record, asks again, and gets the name.
 *   The value needs no secrecy: it stands in public DNS, and it proves something only there. The
 *   account's creation time is in it, so a later account of a released name has another value.
 *
 *   WHEN THE NAME MOVES. The asking account's value is in the record now, and the present row's value is
 *   not. A present row whose value is still there keeps the name, verified or not: naming a domain
 *   never throws another account's claim out, and neither does a lookup that failed. This is the only
 *   time the TXT record is asked again after the first verification; a served address whose owner took
 *   the record away is served on (check.ts).
 *
 *   AFTER A TRANSFER. A domain that moved with its app keeps the former owner's value, because that is
 *   what stands in DNS, and the new owner has the domain as long as it stands there. The former owner
 *   is told another value: with their old one the steps of the refusal could never work, and whoever
 *   controls the DNS decides who has the name.
 * @structure claimToken · holdsNameNow · proofRecord · takenMessage
 * @usage if (await holdsNameNow(ctx.config, existing, token)) await insertDomain(ctx, record, existingRow);
 * @version-history
 *   v1.0.1 — 2026-12-22 — A former owner whose value the moved row carries gets another one (change-prover,
 *     portion 30).
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { createHash } from 'node:crypto';
import { ownershipTxt } from './dns.js';
import type { DomainCtx } from '../../app-domains-record/store.js';
import type { AppDomainRecord } from '../../app-domains-record/contract.js';

/**
 * The value this account's TXT record carries for this name, after `aimeat-verify=`. `held` is the
 * value of the row another account has for the name: when it is this account's own (the row moved with
 * an app transfer, and the TXT record in DNS did not change), this account gets a second value, the
 * same at every ask while that row stands.
 */
export async function claimToken(ctx: DomainCtx, owner: string, domain: string, held?: string): Promise<string> {
  const ghii = `${owner}@${ctx.config.nodeId}`;
  const since = (await ctx.storage.getGHII(ghii))?.createdAt ?? '';
  const value = (...more: string[]) => createHash('sha256').update(['aimeat-app-domain', ghii, since, domain, ...more].join('\n')).digest('hex').slice(0, 20);
  const own = value();
  return own === held ? value('after-transfer') : own;
}

/** The asking account proves the name now, and the account that has it does not. */
export async function holdsNameNow(config: DomainCtx['config'], existing: AppDomainRecord, token: string): Promise<boolean> {
  const seen = await ownershipTxt(config, existing.domain);
  return !!seen && seen.has(token) && !seen.has(existing.token);
}

/** The TXT record that proves the name for the account of this token. */
export function proofRecord(domain: string, token: string): { name: string; value: string } {
  return { name: `_aimeat.${domain}`, value: `aimeat-verify=${token}` };
}

/** The refusal of a name another account has, with what its real holder does. */
export function takenMessage(display: string, domain: string, token: string): string {
  const { name, value } = proofRecord(domain, token);
  return `${display} is already the own domain of another app on this server. If the domain is yours, prove it: add the TXT record ${name} with the value ${value}, remove any other aimeat-verify value there, and add the domain again. It is then yours.`;
}
