/**
 * @file src/services/kyc/jobs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's daily customer due diligence work, as two core scheduled jobs.
 *
 *   kyc-lists (core:kyc-lists, 05:10), only on a node that does customer due diligence (the mode is owners
 *   or node, and an organism or the node has declared itself; otherwise it calls nobody): fetch the
 *   sanctions lists (screening/store.ts), then screen every open card of every obliged organism again,
 *   and tell each organism's officers and staff in the bell how many cards got a new possible hit. The
 *   cards are screened every day, also when no list changed: a card an earlier run failed on, or one
 *   screened while a list was missing, is taken then. A card whose answer and lists are the same gets no
 *   new version. A list that failed, came empty or much shorter, or is too old, and a card that could
 *   not be screened, are told to every operator, because nobody else can put them right.
 *
 *   kyc-daily (core:kyc-daily, 06:20): tell each organism's officers and staff how many cards are due for
 *   review (AMLR art. 26), and purge what has passed its retention (art. 77): an ended card after its
 *   retainUntil, and a decided suspicion after its own day and never before that card, each leave a receipt
 *   with no personal data.
 *   This is how the knowledge goes stale: each card carries its next review and its purge day. One
 *   record that fails stops no other. The settings forget an officer or staff member whose account is gone.
 * @structure runKycLists · runKycDaily
 * @version-history
 *   v1.2.0 — 2026-12-24 — No notice of due reviews on a server that has stopped customer due diligence, and the log
 *     of self-named officers forgets an account that is gone (Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-23 — The operators hear of a list or a card that failed; the cards are screened every day;
 *     one failure stops no other record; notices go only to people whose role is in force
 *     (security review portion 44: F-1737fe346c, F-e038a3bbda, F-dd539c5c20, F-f33e4acd15, F-a0ce6253f3).
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
import { logger } from '../../utils/logger.js';
import { localAccountOf } from '../../utils/gaii.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { listOperatorGhiis } from '../operators.js';
import { heldSince } from '../account/instance.js';
import { readAmlDeclarations } from '../aml-record/gate.js';
import { serverDoesKyc } from './access.js';
import { rescreenAll } from './cards.js';
import type { KycSettings } from './contract.js';
import { cardPeople, namedAt } from './internal/people.js';
import { listGaps, listMetas, refreshLists, SOURCE_NAMES, type RefreshOutcome } from './screening/store.js';
import { listHeads, listReports, organismsWithKyc, purgeCustomer, purgeReport, readSettings, reviewIsDue, writeSettings } from './store.js';

/** The operator's page of the lists (public/views/admin/aml-tab.js). */
const LISTS_PAGE = '/v1/admin?tab=aml';

/** Tell an organism's officers and staff whose role is in force, in the bell and live. */
async function tell(storage: Storage, nodeId: string, org: string, type: string, key: string, vars: Record<string, string | number>, title: string): Promise<void> {
  const settings = await readSettings(storage, nodeId, org);
  for (const ghii of await cardPeople(storage, org, settings)) {
    await notify(storage, ghii, {
      type, title, link: `/v1/profile?tab=kyc&org=${encodeURIComponent(org)}`,
      i18n: { key, vars, orgVars: { organism: org } },
    }).catch((err) => logger.warn('[kyc] a bell notice was not stored', { org, type, error: String(err) }));
    emitChange('notifications', ghii);
  }
}

/** Tell every operator what is wrong with the screening. Never a customer's or an organism's name (overview.ts). */
async function tellOperators(storage: Storage, config: AimeatConfig, key: string, title: string, body: string, vars: Record<string, string | number>): Promise<void> {
  for (const ghii of await listOperatorGhiis(storage, config)) {
    await notify(storage, ghii, { type: 'kyc.lists', title, body, link: LISTS_PAGE, i18n: { key, vars } })
      .catch((err) => logger.warn('[kyc] an operator\'s bell notice was not stored', { key, error: String(err) }));
    emitChange('notifications', ghii);
  }
}

/**
 * Whether this node does customer due diligence at all: the operator lets organisms (or itself) be
 * obliged, and one of them has declared itself. A node that does none never calls the list sources.
 */
async function kycInUse(storage: Storage, config: AimeatConfig): Promise<boolean> {
  return serverDoesKyc(config) && (await readAmlDeclarations(storage, config.nodeId)).length > 0;
}

export interface KycListsRun {
  lists: RefreshOutcome[];
  /** Cards screened again, cards with a new open hit, and cards that could not be screened. */
  screened: number;
  flagged: number;
  failed: number;
  skipped?: string;
}

/** The sources an operator must look at: the fetch failed or was refused, or the stored list is missing or too old. */
async function reportLists(storage: Storage, config: AimeatConfig, outcome: RefreshOutcome[]): Promise<void> {
  const refused = outcome.filter(o => o.code);
  for (const o of refused) logger.error('[kyc] a sanctions list was not updated', { source: o.source, code: o.code, error: o.error });
  const bad = new Set<string>(refused.map(o => o.source));
  for (const g of listGaps(await listMetas(storage, config.nodeId), config)) if (g.source) bad.add(g.source);
  if (bad.size === 0) return;
  const names = [...bad].map(s => SOURCE_NAMES[s as keyof typeof SOURCE_NAMES] ?? s).join(', ');
  await tellOperators(storage, config, 'kyc_lists_problem', 'A sanctions list was not updated',
    `${names}: the list on this server is missing or not the newest one. While it is missing or too old, no new customer is answered clear. Open the page, read the reason and fetch the lists again.`,
    // `list_ids`: the page names each list in the reader's language (notifications.js readerVars).
    { lists: names, list_ids: [...bad].join(',') });
}

export async function runKycLists(storage: Storage, config: AimeatConfig, opts: { force?: boolean; acceptShorter?: boolean } = {}): Promise<KycListsRun> {
  // The daily job fetches only on a node that does customer due diligence; the operator's "fetch now" always does.
  if (!opts.force && !await kycInUse(storage, config)) return { lists: [], screened: 0, flagged: 0, failed: 0, skipped: 'customer due diligence is not in use on this node' };
  const outcome = await refreshLists(storage, config, { acceptShorter: opts.acceptShorter });
  await reportLists(storage, config, outcome);
  const orgs = await organismsWithKyc(storage, config.nodeId);
  const run = await rescreenAll({ storage, config }, orgs);
  const perOrg = new Map<string, number>();
  for (const f of run.flagged) perOrg.set(f.org, (perOrg.get(f.org) ?? 0) + 1);
  for (const [org, count] of perOrg) {
    await tell(storage, config.nodeId, org, 'kyc.hits', 'kyc_new_hits', { count }, `${count} customer(s) have a new possible sanctions hit`);
  }
  if (run.failed.length) {
    await tellOperators(storage, config, 'kyc_rescreen_failed', `Customer cards not screened again: ${run.failed.length}`,
      'The daily sanctions screening could not read or write these cards. The server\'s log has the reason of each. The next daily run takes them again.', { count: run.failed.length });
  }
  return { lists: outcome, screened: run.screened, flagged: run.flagged.length, failed: run.failed.length };
}

/** One record's work that must not stop the others'. */
async function apart(what: string, org: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    logger.error(`[kyc] ${what} failed`, { org, error: String(err) });
  }
}

/** Take the names whose account is gone, or is held by somebody else now, off the officers and the staff. */
async function forgetGoneNames(storage: Storage, nodeId: string, org: string): Promise<void> {
  const settings = await readSettings(storage, nodeId, org);
  const gone = new Set<string>();
  for (const ghii of new Set([...settings.officers, ...settings.staff])) {
    if (localAccountOf(ghii) && !await heldSince(storage, ghii, namedAt(settings, ghii))) gone.add(ghii);
  }
  const lines = new Set<string>();
  for (const l of settings.selfNamed ?? []) if (!await heldSince(storage, l.ghii, l.at)) lines.add(`${l.ghii}|${l.at}`);
  if (gone.size === 0 && lines.size === 0) return;
  await writeSettings(storage, nodeId, org, (cur): KycSettings => {
    // A name an admin gave again in the meantime has a new time, and stays.
    const drop = (g: string) => gone.has(g) && namedAt(cur, g) === namedAt(settings, g);
    const officers = cur.officers.filter(g => !drop(g)); const staff = cur.staff.filter(g => !drop(g));
    const left = new Set([...officers, ...staff]);
    const selfNamed = cur.selfNamed?.filter(l => !lines.has(`${l.ghii}|${l.at}`));
    return { ...cur, officers, staff, ...(selfNamed ? { selfNamed } : {}), ...(cur.namedAt ? { namedAt: Object.fromEntries(Object.entries(cur.namedAt).filter(([g]) => left.has(g))) } : {}) };
  });
  logger.info('[kyc] names of accounts that are gone were taken off the settings', { org, count: gone.size });
}

export async function runKycDaily(storage: Storage, config: AimeatConfig): Promise<{ due: number; purged: number; reportsPurged: number }> {
  const today = new Date().toISOString().slice(0, 10);
  let due = 0; let purged = 0; let reportsPurged = 0;
  for (const org of await organismsWithKyc(storage, config.nodeId)) {
    await apart('the cleaning of the settings', org, () => forgetGoneNames(storage, config.nodeId, org));
    const heads = await listHeads(storage, config.nodeId, org);
    const dueHere = heads.filter(h => reviewIsDue(h, today)).length;
    due += dueHere;
    // On a server that has stopped, nobody can do a review, so nobody is asked for one (access.ts).
    if (dueHere > 0 && serverDoesKyc(config)) {
      await apart('the notice of due reviews', org, () => tell(storage, config.nodeId, org, 'kyc.reviews', 'kyc_reviews_due', { count: dueHere }, `${dueHere} customer(s) are due for review`));
    }
    for (const h of heads) {
      if (h.status !== 'ended' || !h.retainUntil || h.retainUntil >= today) continue;
      await apart('the purge of a card', org, async () => {
        if (await purgeCustomer(storage, config.nodeId, org, h.id, 'AMLR art. 77: five years after the relationship ended')) purged++;
      });
    }
    for (const r of await listReports(storage, config.nodeId, org)) {
      await apart('the purge of a report', org, async () => { if (await purgeReport(storage, config.nodeId, org, r.id)) reportsPurged++; });
    }
  }
  return { due, purged, reportsPurged };
}
