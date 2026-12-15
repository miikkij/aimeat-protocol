/**
 * @file scripts/check-mail-mint-routes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every route a caller with no credential reaches that sends mail or mints a credential
 *   or a session asks three questions, or the question it skips is listed with a reason: is the
 *   account deactivated, is two-step sign-in required for it, and is the route rate limited. The
 *   analysis is scripts/inventory/mail-mint-routes.ts, whose header says what it reads and what it
 *   cannot see.
 *
 *   WHY. The 2026-12 review found one shape three times: a rule added to the sign-in and registration
 *   routes one at a time, with one route of the group left out. A new such route, or a new question
 *   to all of them, was answered route by route. This makes a route that skips a question a sentence
 *   somebody wrote down.
 *
 *   THE LIST. security/mail-mint-routes.json, one entry per route and per question it skips. Each is
 *   an ANSWER, a sentence saying why that route needs no such question (it is about no account, the
 *   question is asked where the mail is sent, the limit sits in front of the router), or the
 *   QUESTION placeholder the seeding wrote: `QUESTION — not yet read`. Triaging an entry replaces the
 *   placeholder with the answer, or fixes the route and deletes the entry. An entry the code no longer
 *   needs (the route is gone, or now asks the question) fails until it is deleted, so the list only
 *   shrinks. Re-seeding forgives the whole list and is a decision for the developer, never upkeep.
 *   This repository is public: an entry names the route and the question, never what a caller could
 *   gain where the question is missing.
 * @structure main(): --strict gates, --list prints every route found, --seed writes the list (keeping each answer)
 * @usage
 *   cd aimeat && pnpm check:mail-mint-routes          # the gate (--strict)
 *   cd aimeat && pnpm check:mail-mint-routes:report   # the report
 * @version-history
 *   2026-12-15 — Initial (security review portion 12, the closing note of its candidates).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { srcProgram, AIMEAT } from './inventory/program.js';
import { analyseMailMintRoutes, MAX_DEPTH, type MailMintRoute, type Question } from './inventory/mail-mint-routes.js';

const LIST = join(AIMEAT, 'security', 'mail-mint-routes.json');
export const PLACEHOLDER = 'QUESTION — not yet read';

export interface MailMintList {
  note: string;
  /** Route id → the question it skips → why. */
  skips: Record<string, Partial<Record<Question, string>>>;
}

export interface MailMintVerdict {
  ok: boolean;
  /** A question a route skips that the list does not name. */
  fresh: Array<{ route: string; question: Question; at: string }>;
  /** A listed question the route asks now, or a listed route that is gone. */
  stale: Array<{ route: string; question: Question }>;
  answered: number;
  open: number;
}

/** The key of a route in the list: its id, with its file when two files declare the same id. */
export function keysOf(routes: MailMintRoute[]): Map<string, MailMintRoute> {
  const count = new Map<string, number>();
  for (const r of routes) count.set(r.id, (count.get(r.id) ?? 0) + 1);
  return new Map(routes.map(r => [count.get(r.id)! > 1 ? `${r.id} (${r.file})` : r.id, r]));
}

/** The routes against the list. */
export function judge(routes: MailMintRoute[], list: MailMintList): MailMintVerdict {
  const byKey = keysOf(routes);
  const fresh: MailMintVerdict['fresh'] = [];
  const stale: MailMintVerdict['stale'] = [];
  for (const [key, r] of byKey) {
    for (const q of r.missing) if (list.skips[key]?.[q] === undefined) fresh.push({ route: key, question: q, at: `${r.file}:${r.line}` });
  }
  let answered = 0, open = 0;
  for (const [key, qs] of Object.entries(list.skips)) {
    for (const [q, why] of Object.entries(qs) as Array<[Question, string]>) {
      if (!byKey.get(key)?.missing.includes(q)) stale.push({ route: key, question: q });
      else if (why.startsWith('QUESTION')) open++; else answered++;
    }
  }
  return { ok: fresh.length === 0 && stale.length === 0, fresh, stale, answered, open };
}

export function main(): boolean {
  const { program, files } = srcProgram();
  const routes = analyseMailMintRoutes(program, files, AIMEAT);

  if (process.argv.includes('--seed')) {
    const prior = JSON.parse(readFileSync(LIST, 'utf-8')) as MailMintList;
    const skips: MailMintList['skips'] = {};
    for (const [key, r] of keysOf(routes)) {
      if (!r.missing.length) continue;
      skips[key] = Object.fromEntries(r.missing.map(q => [q, prior.skips[key]?.[q] ?? PLACEHOLDER]));
    }
    writeFileSync(LIST, JSON.stringify({ note: prior.note, skips }, null, 2) + '\n', 'utf-8');
    console.log(`  seeded ${Object.keys(skips).length} routes → ${LIST}`);
    return true;
  }

  if (process.argv.includes('--list')) {
    for (const r of routes) console.log(`  ${r.id}  ${r.file}:${r.line}  ${[r.mails ? 'mails' : '', r.mints ? 'mints' : ''].filter(Boolean).join('+')}  asks: ${r.asks.join(', ') || 'none'}`);
  }
  const list = JSON.parse(readFileSync(LIST, 'utf-8')) as MailMintList;
  const v = judge(routes, list);
  console.log('');
  console.log('  Routes without a credential that send mail or mint a credential or a session');
  console.log('  ' + '─'.repeat(72));
  console.log(`  routes            ${String(routes.length).padStart(3)}   (${routes.filter(r => r.mails).length} send mail, ${routes.filter(r => r.mints).length} mint; walk ${MAX_DEPTH} calls deep)`);
  console.log(`  ask all three     ${String(routes.filter(r => !r.missing.length).length).padStart(3)}`);
  console.log(`  listed skips      ${String(v.answered + v.open).padStart(3)}   answered ${v.answered}, open ${v.open} (${PLACEHOLDER})`);
  console.log('');
  if (v.fresh.length) {
    console.error('  ✖ A route that a caller with no credential reaches sends mail or mints, and skips a question:');
    for (const f of v.fresh) console.error(`    ${f.route}: ${f.question}   ${f.at}`);
    console.error('    Ask it in the route: the deactivation check (the owner record\'s disabledAt), the two-step');
    console.error('    policy (twoStepCovers, twoStepArmed), a rate limiter on the route. When the route needs none,');
    console.error('    add the question to security/mail-mint-routes.json with the sentence that says why.');
  }
  if (v.stale.length) {
    console.error('  ✖ Listed, and no longer needed (the route asks it now, or is gone). Delete it from');
    console.error('    security/mail-mint-routes.json, so the list only shrinks:');
    for (const s of v.stale) console.error(`    ${s.route}: ${s.question}`);
  }
  if (v.ok) console.log(`  ✓ every such route asks the three questions, beyond the ${v.answered + v.open} listed skips`);
  return v.ok;
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && !main() && process.argv.includes('--strict')) process.exit(1);
