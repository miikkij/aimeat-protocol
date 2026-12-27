/**
 * @file src/services/app/internal/compliance-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the law asks of one app that is still open, in one list, for its owner and their
 *   AI (wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks). The node already works
 *   each of these out in its own place: the legal pages an app ought to have (app-build/
 *   legal-readiness.ts), the gaps in its records of processing, balancing test, impact assessment,
 *   requests and breaches (compliance/scope-gaps.ts, scope app), the EU AI Act questions and the AI
 *   label (data-map-access.ts, app/ai-posture.ts) and the check before real money (sale-readiness.ts).
 *   Each was shown only on its own section of the app's page, or only to the operator, so an owner
 *   saw none of it at a glance. This joins them and decides nothing of its own: a matter is open
 *   exactly when its source says so.
 *
 *   A MATTER. One thing to do, named by `id`, with `level` (`must`: a law asks it of this app now;
 *   `should`: recommended, or a question only the owner can answer), `law` (gdpr, ai_act, consumer,
 *   payments), the app page's `section` that holds the controls, `facts` a page words in its own
 *   language, and `says` and `fix`, English sentences for an AI: what the node found and what to do,
 *   naming the MCP tool. `prompt` is the text a person pastes into their own AI.
 *
 *   SIZE. One app costs the reads its sources make (about fifteen records). The owner's list reads
 *   every app the owner has, at most OWN_SCAN, a few at a time (CONCURRENCY); the account with the
 *   most apps on aimeat.io had 349 on 2026-12-02.
 * @structure ComplianceMatter · AppCompliance · appCompliance() · ownAppsCompliance() · compliancePrompt()
 * @usage const view = await appCompliance({ storage, config }, record);
 * @version-history
 *   v1.2.1 — 2026-12-26 — An app's name goes into a matter's text as it is, a `$` in it too (security review portion 77).
 *   v1.2.0 — 2026-12-24 — What the stored compliance records say goes only to a caller that may read
 *     them (F-e0c20c7be6); a part that could not be read is said as `unread` (F-7e88f1e0c8), and one app
 *     that cannot be checked does not stop the list (F-0a949213ed); the data map is read by
 *     map-read.ts (coherence C2; security review portion 52). The open EU AI Act questions are
 *     register.ts openQuestions, with the register's saved answers first (coherence C4).
 *   v1.1.1 — 2026-12-21 — The legal pages prompt adds how the accessibility statement is made: the
 *     keyboard walk and format statement (services/app/internal/accessibility-statement.ts).
 *   v1.1.0 — 2026-12-10 — A transfer impact assessment's and an anonymisation assessment's gaps count
 *     under the impact assessment; the fix names their parts.
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AppSummaryRecord, AppLegalKind } from '../../../storage/types/apps.js';
import { legalAudienceOf, legalReadiness, type LegalAudience } from '../../app-build/legal-readiness.js';
import { appSellsForMoney } from '../legal.js';
import { saleReadiness } from './sale-readiness.js';
import { scopeGaps, type ScopeGap, type ScopeGapKind } from '../../compliance/scope-gaps.js';
import { appAiSignals } from '../../data-map-record/app-signals.js';
import { effectiveQuestionnaire, openQuestions } from '../../compliance-record/register.js';
import { savedAnswersOf } from '../../compliance/usecase-answers.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import { aiAnswersOf, heldRows, personalMarkOf, textOf } from '../../data-map-record/map-read.js';
import { COMPLIANCE_READ_SCOPE } from '../../../utils/scope-coverage.js';
import { appDataMapId } from '../../app-record/app-ref.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

export type ComplianceLevel = 'must' | 'should';
export type ComplianceLaw = 'gdpr' | 'ai_act' | 'consumer' | 'payments';
export type ComplianceMatterId =
  | 'legal_pages' | 'data_map' | 'personal_data' | 'register' | 'balancing_test' | 'impact_assessment'
  | 'requests' | 'ai_label' | 'ai_unknown' | 'ai_act' | 'sale_blocked' | 'sale_unfinished';

export interface ComplianceMatter {
  id: ComplianceMatterId;
  level: ComplianceLevel;
  law: ComplianceLaw;
  /** The section of the app's page in the App Catalog that holds what fixes it. */
  section: string;
  /** What a page words in its own language: page kinds, gap kinds, a count, sale check line ids. */
  facts: { pages?: AppLegalKind[]; gaps?: ScopeGapKind[]; count?: number; open?: number; lines?: string[] };
  /** The permission that shows what the records say, when this caller does not hold it. */
  needs?: string;
  /** What the node found, for an AI. English. */
  says: string;
  /** What to do, naming the MCP tool. English. */
  fix: string;
}

export interface AppCompliance {
  /** `owner/filename`. */
  app: string;
  name: string;
  /** Who the app is offered to (legal-readiness.ts), which most of the matters follow. */
  audience: LegalAudience;
  sells: boolean;
  uses_ai: boolean;
  must: number;
  should: number;
  matters: ComplianceMatter[];
  /** What could not be read, so an empty list is no "all clear": the app's records (`gaps`) or all of it (`app`). */
  unread?: Array<'gaps' | 'app'>;
}

/** Who reads the check: `documents` false leaves out what the app's stored compliance records say. */
export interface ComplianceReader { documents: boolean }

/** The matters whose sentences quote the app's stored compliance records. */
const FROM_RECORDS = new Set<ComplianceMatterId>(['register', 'balancing_test', 'impact_assessment', 'requests']);

/** The apps the owner's list reads, and how many at once. */
export const OWN_SCAN = 1000;
const CONCURRENCY = 6;

/** Which matter each scope gap belongs to; a kind not named here counts under the register. */
const GAP_MATTER: Partial<Record<ScopeGapKind, ComplianceMatterId>> = {
  'app-personal-data-unstated': 'personal_data',
  'app-data-map-unreadable': 'personal_data',
  'app-personal-data-domain-unstated': 'personal_data',
  'app-register-without-privacy-notice': 'legal_pages',
  'lia-missing': 'balancing_test', 'lia-incomplete': 'balancing_test', 'lia-reopened': 'balancing_test',
  'lia-review-overdue': 'balancing_test', 'lia-not-suitable': 'balancing_test', 'lia-register-changed': 'balancing_test',
  'legitimate-interests-special-category': 'balancing_test', 'app-trial-expired': 'balancing_test',
  'dpia-missing': 'impact_assessment', 'dpia-incomplete': 'impact_assessment', 'dpia-overdue': 'impact_assessment',
  'dpia-needs-prior-consultation': 'impact_assessment',
  'tia-missing': 'impact_assessment', 'tia-incomplete': 'impact_assessment', 'tia-review-overdue': 'impact_assessment',
  'tia-not-adequate': 'impact_assessment', 'anonymisation-missing': 'impact_assessment',
  'anonymisation-incomplete': 'impact_assessment', 'anonymisation-review-overdue': 'impact_assessment',
  'anonymisation-not-anonymous': 'impact_assessment',
  'request-overdue': 'requests', 'breach-risk-unassessed': 'requests', 'breach-notification-overdue': 'requests',
  'breach-subjects-not-notified': 'requests', 'breach-hipaa-overdue': 'requests',
};

/** Gaps that are a review date passed or a word to correct, not a duty left undone. */
const SHOULD_GAPS = new Set<ScopeGapKind>([
  'register-review-overdue', 'lia-review-overdue', 'dpia-overdue', 'tia-review-overdue', 'anonymisation-review-overdue', 'domain-label-below-floor',
  'app-data-map-unreadable', 'app-personal-data-domain-unstated', 'register-unknown-domain',
  'lia-register-changed', 'register-container-unconfirmed',
]);

const SECTION: Record<ComplianceMatterId, string> = {
  legal_pages: 'legal', data_map: 'datamap', personal_data: 'datamap', register: 'datamap',
  balancing_test: 'datamap', impact_assessment: 'datamap', requests: 'datamap',
  ai_label: 'marks', ai_unknown: 'marks', ai_act: 'aiact', sale_blocked: 'monetize', sale_unfinished: 'monetize',
};

const LAW: Record<ComplianceMatterId, ComplianceLaw> = {
  legal_pages: 'gdpr', data_map: 'gdpr', personal_data: 'gdpr', register: 'gdpr', balancing_test: 'gdpr',
  impact_assessment: 'gdpr', requests: 'gdpr', ai_label: 'ai_act', ai_unknown: 'ai_act', ai_act: 'ai_act',
  sale_blocked: 'payments', sale_unfinished: 'payments',
};

/** What to do about each matter, written for an AI about "the app"; `{app}` is the filename. */
const FIX: Record<ComplianceMatterId, string> = {
  legal_pages: 'Write each missing page from what the app does and its data map (aimeat_datamap_get), and publish it with aimeat_app_manage, action legal (kind, format "markdown", content). Show me each page before you publish it. The accessibility statement is not written by hand: first walk the app with the keyboard alone and run an automatic test such as axe-core if you can, then give format "statement" with conformance, checked (today), limitations (what did not work, in my language) and language, and the node writes the page.',
  data_map: 'Write the data map, the statement of what the app stores, where and why: read the source, then aimeat_datamap_set with the whole map, with `where`, `readers` and `personalData` in the words aimeat_handbook_get { tier: "build-app/data-map" } lists. Leave a "why" you cannot see in the code empty and ask me for it.',
  personal_data: 'Read the data map (aimeat_datamap_get) and correct the rows named: say for each whether it holds personal data, who reads it and where it is kept, in the words aimeat_handbook_get { tier: "build-app/data-map" } lists, and the regulated domain where one applies. Write the whole map back with aimeat_datamap_set.',
  register: 'The app keeps personal data that others can read, so it needs a record of processing (GDPR art. 30). Read the draft the node makes from the data map with aimeat_compliance_register_read { part: "registers_draft", scope: "app", app: "{app}" }, and the stored one with part "registers". Fill what is missing (purpose, legal basis, retention), show it to me, and on my yes save it with aimeat_compliance_register_write { part: "registers", scope: "app", app: "{app}" }. These two tools need the permission compliance:read and compliance:write; if you lack one, tell me.',
  balancing_test: 'The app rests on legitimate interests, so it needs a balancing test. Read the draft with aimeat_compliance_register_read { part: "lia_draft", scope: "app", app: "{app}" }, ask me the questions it leaves open, never answer one for me, and save my answers with aimeat_compliance_register_write { part: "lias" }. A trial that ended needs my word: it goes into use, or it is closed.',
  impact_assessment: 'The app\'s data needs an impact assessment (GDPR art. 35). Read the stored ones with aimeat_compliance_register_read { part: "dpias", scope: "app", app: "{app}" }, tell me what is missing, and help me write it; save it with aimeat_compliance_register_write { part: "dpias" } on my yes. When the gaps name a transfer impact assessment or an anonymisation assessment instead, the parts are "tias" and "anonymisations" in the same way; ask me for the facts, the risk levels and the conclusion, and never decide them for me.',
  requests: 'A request from a person or a data breach is past its deadline. Read them with aimeat_compliance_register_read { part: "requests" } and { part: "breaches" } (scope "app", app "{app}"), tell me what each needs now, and record what I did with aimeat_compliance_register_write and item_id.',
  ai_label: 'The app makes content with AI and does not show the reader an AI label where that content appears (EU AI Act art. 50). Add AIMEAT.ai.disclose where the output appears, keep <meta name="aimeat-ai"> true to what the app makes, and publish it again with aimeat_app_publish; the publish answer says whether the label is found.',
  ai_unknown: 'The server has no record of whether the app uses AI. Read the source. If the app makes text, pictures, audio or video with AI, add <meta name="aimeat-ai" content="generates=text; discloses=yes; public-interest=no"> to its head with the kinds it makes, and show the AI label where that output appears (AIMEAT.ai.disclose). Then publish it again with aimeat_app_publish.',
  ai_act: 'The app uses AI, and the EU AI Act questions the server asks of it are open. Call aimeat_datamap_get for the app: `ai_act` lists the questions and which are unanswered. Propose an answer to each with one or two sentences saying why, show me, and on my yes write them into the map\'s `aiAct` { answers, notes } with aimeat_datamap_set. The operator of the server approves them.',
  sale_blocked: 'The app cannot take money yet. Read aimeat_app_manage, action sale_check, and do what each blocker line says; a Stripe key is stored by me, signed in, on the Wallet page.',
  sale_unfinished: 'The sale works with gaps. Read aimeat_app_manage, action sale_check, and tell me what each warning means before the sale opens to buyers.',
};

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace('{n}', () => String(n)));

/** One matter from its parts. */
function matter(id: ComplianceMatterId, level: ComplianceLevel, facts: ComplianceMatter['facts'], says: string, app: string, law?: ComplianceLaw): ComplianceMatter {
  return { id, level, law: law ?? LAW[id], section: SECTION[id], facts, says, fix: FIX[id].replaceAll('{app}', () => app) };
}

/** The scope gaps of one app, grouped into matters. A failed read is logged, gives none and is said (`unread`). */
async function gapMatters(
  deps: { storage: Storage; config: AimeatConfig }, ownerName: string, filename: string, legalMissing: Set<AppLegalKind>, reader: ComplianceReader,
): Promise<{ matters: ComplianceMatter[]; noMap: boolean; addPrivacy: boolean; unread: boolean }> {
  let gaps: ScopeGap[] = [];
  let unread = false;
  try {
    gaps = await scopeGaps(deps, { kind: 'app', ownerName, app: filename });
  } catch (err) {
    unread = true;
    logger.warn('compliance-check: the app\'s compliance gaps could not be read', { app: `${ownerName}/${filename}`, error: String(err) });
  }
  const byMatter = new Map<ComplianceMatterId, ScopeGap[]>();
  let noMap = false;
  let addPrivacy = false;
  for (const g of gaps) {
    // No data map at all is its own matter: the fix is to write one, not to correct rows.
    if (g.kind === 'app-personal-data-unstated' && !((g.evidence?.families as unknown[] | undefined)?.length)) { noMap = true; continue; }
    const id = GAP_MATTER[g.kind] ?? 'register';
    if (id === 'legal_pages') { if (!legalMissing.has('privacy')) addPrivacy = true; continue; }
    byMatter.set(id, [...(byMatter.get(id) ?? []), g]);
  }
  const app = filename;
  const matters = [...byMatter.entries()].map(([id, list]) => {
    const level = list.every(g => SHOULD_GAPS.has(g.kind)) ? 'should' : 'must';
    const kinds = [...new Set(list.map(g => g.kind))];
    if (reader.documents || !FROM_RECORDS.has(id)) return matter(id, level, { gaps: kinds }, list.map(g => g.detail).join(' '), app);
    // A gap's sentence names the person of a request, the title of a breach or a record's subject.
    return {
      ...matter(id, level, { gaps: kinds, count: list.length },
        `The app's compliance records leave ${plural(list.length, 'one thing', '{n} things')} open (${kinds.join(', ')}). What the records say is shown to a caller with the permission ${COMPLIANCE_READ_SCOPE}, which the owner grants separately.`, app),
      needs: COMPLIANCE_READ_SCOPE,
    };
  });
  return { matters, noMap, addPrivacy, unread };
}

/** How many of the EU AI Act questions the node asks of this app are open; null for an app that uses no AI. */
async function openAiQuestions(storage: Storage, config: AimeatConfig, map: Awaited<ReturnType<typeof readAppDataMap>>, record: AppSummaryRecord): Promise<number | null> {
  if (!appAiSignals(map, record.manifest?.aiPosture).usesAi) return null;
  const ref = `${localAccountName(record.ownerName ?? record.ownerGaii ?? '')}/${record.filename}`;
  const [set, saved] = await Promise.all([effectiveQuestionnaire(storage, config.nodeId), savedAnswersOf(storage, config.nodeId, ref)]);
  return openQuestions(set, aiAnswersOf(map), saved).length;
}

/**
 * The open matters of one app. The caller has decided that the principal may read them: they are
 * the owner's (an operator reads another owner's through the compliance report). `reader` says whether
 * the principal may also read what the stored compliance records say.
 */
export async function appCompliance(
  deps: { storage: Storage; config: AimeatConfig }, record: AppSummaryRecord, reader: ComplianceReader = { documents: true },
): Promise<AppCompliance> {
  const { storage, config } = deps;
  const ownerName = localAccountName(record.ownerName ?? record.ownerGaii ?? '');
  const app = `${ownerName}/${record.filename}`;
  const [sells, map] = await Promise.all([
    appSellsForMoney(storage, record),
    readAppDataMap(storage, record.ownerGaii, appDataMapId(record.filename)),
  ]);
  const personalData = map ? heldRows(map).some(r => personalMarkOf(r) === 'yes') : undefined;
  const legal = legalReadiness(record, { sellsForMoney: sells, ...(personalData !== undefined ? { personalData } : {}) });
  const missing = new Set(legal.missing);
  const gaps = await gapMatters(deps, ownerName, record.filename, missing, reader);
  if (gaps.addPrivacy) missing.add('privacy');
  const out: ComplianceMatter[] = [];

  if (missing.size) {
    const pages = legal.recommended.filter(k => missing.has(k)).concat(missing.has('privacy') && !legal.recommended.includes('privacy') ? ['privacy'] : []);
    out.push(matter('legal_pages', sells || missing.has('privacy') ? 'must' : 'should', { pages },
      `${legal.reason} It has no page for: ${pages.join(', ')}.`, record.filename, sells ? 'consumer' : 'gdpr'));
  }
  if (gaps.noMap) {
    out.push(matter('data_map', 'should', {},
      'The app has no data map, so nothing says whether it keeps personal data, where, or who can read it.', record.filename));
  }
  out.push(...gaps.matters);

  const posture = record.manifest?.aiPosture;
  if (posture?.gap) {
    out.push(matter('ai_label', 'must', {}, `The publish check found: ${posture.gap.message}`, record.filename));
  } else if (!posture) {
    out.push(matter('ai_unknown', 'should', {}, 'The server has no record of whether the app makes content with AI; it is recorded when the app is published again.', record.filename));
  }
  const open = await openAiQuestions(storage, config, map, record);
  if (open) {
    out.push(matter('ai_act', 'should', { open },
      `The app uses AI, and ${plural(open, 'one EU AI Act question is', '{n} EU AI Act questions are')} unanswered.`, record.filename));
  }

  if (sells) {
    const check = await saleReadiness(storage, config, app);
    // The legal line is the legal pages matter above, and the test purchase line is never a fault.
    const lines = check.lines.filter(l => l.id !== 'legal' && l.id !== 'test_purchases' && l.state !== 'ok');
    const blockers = lines.filter(l => l.state === 'blocker');
    const warns = lines.filter(l => l.state === 'warn');
    if (blockers.length) out.push(matter('sale_blocked', 'must', { lines: blockers.map(l => l.id) }, blockers.map(l => `${l.says} ${l.fix ?? ''}`.trim()).join(' '), record.filename));
    if (warns.length) out.push(matter('sale_unfinished', 'should', { lines: warns.map(l => l.id) }, warns.map(l => `${l.says} ${l.fix ?? ''}`.trim()).join(' '), record.filename));
  }

  // The duties first, then what is recommended; within a level, the order above.
  out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'must' ? -1 : 1));
  return {
    app, name: record.manifest?.name || record.filename, audience: legal.audience, sells,
    uses_ai: appAiSignals(map, posture).usesAi,
    must: out.filter(m => m.level === 'must').length,
    should: out.filter(m => m.level === 'should').length,
    matters: out,
    ...(gaps.unread ? { unread: ['gaps' as const] } : {}),
  };
}

/**
 * Every app of one owner with what is open in it, the apps with a duty first. At most OWN_SCAN apps,
 * read CONCURRENCY at a time; `total` says how many the owner has. An app that cannot be checked is
 * answered as that (`unread`), and the others keep their matters.
 */
export async function ownAppsCompliance(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, reader: ComplianceReader = { documents: true },
): Promise<{ total: number; read: number; apps: AppCompliance[] }> {
  const { apps, total } = await deps.storage.listApps({ ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit: OWN_SCAN });
  const out: AppCompliance[] = new Array(apps.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < apps.length) {
      const i = next++;
      const record = apps[i]!;
      try {
        out[i] = await appCompliance(deps, record, reader);
      } catch (err) {
        const app = `${localAccountName(record.ownerName ?? record.ownerGaii ?? '')}/${record.filename}`;
        logger.warn('compliance-check: one app could not be checked', { app, error: String(err) });
        out[i] = {
          app, name: textOf(record.manifest?.name) || record.filename, audience: legalAudienceOf(record), sells: false, uses_ai: false,
          must: 0, should: 0, matters: [], unread: ['app'],
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, apps.length) }, worker));
  return { total, read: apps.length, apps: out };
}

/** How many apps a prompt for several names; the rest are counted, and the AI reads them itself. */
export const NAMED_APPS = 25;

const RULES = 'Work through the AIMEAT MCP tools, in my name. Explain each matter to me in plain words first: what the law asks and why it applies to this app. Read before you change anything, tell me what you will change, and wait for my yes before you publish, save a record or answer a question on my behalf. When you are done, tell me what you changed and what is still open.';

/** The text for one matter of one app, which the app page copies beside the matter. */
export function matterPrompt(view: AppCompliance, m: ComplianceMatter, nodeUrl: string): string {
  return `Help me with one matter of my app "${view.name}" (${view.app}) on my AIMEAT ${nodeUrl}.\n\n${m.level === 'must' ? 'Required' : 'Recommended'} (${m.law}): ${m.says}\nWhat to do: ${m.fix}\n\n${RULES}`;
}

/**
 * The text a person pastes into their own AI: one app with its matters, or several apps, each
 * named, for the AI to read one at a time with aimeat_app_manage action compliance.
 */
export function compliancePrompt(views: AppCompliance[], nodeUrl: string): string {
  const open = views.filter(v => v.matters.length);
  const text = openPrompt(open, nodeUrl);
  const unread = views.filter(v => v.unread?.length).map(v => v.app);
  if (!unread.length) return text;
  const more = unread.length > NAMED_APPS ? ` and ${unread.length - NAMED_APPS} more` : '';
  const line = `The server could not read every record of: ${unread.slice(0, NAMED_APPS).join(', ')}${more}. More may be open there. Read it again with aimeat_app_manage { action: "compliance", filename }, and tell me if it still cannot be read.`;
  return text ? `${text}\n\n${line}` : `On my AIMEAT ${nodeUrl}, check what the law still asks of my apps. ${line}`;
}

function openPrompt(open: AppCompliance[], nodeUrl: string): string {
  if (!open.length) return '';
  if (open.length === 1) {
    const v = open[0]!;
    const steps = v.matters.map((m, i) => `${i + 1}. ${m.level === 'must' ? 'Required' : 'Recommended'} (${m.law}): ${m.says}\n   What to do: ${m.fix}`).join('\n');
    return `Go through what the law still asks of my app "${v.name}" (${v.app}) on my AIMEAT ${nodeUrl}. The server lists it with aimeat_app_manage { action: "compliance", filename: "${v.app.split('/')[1]}" }; read that first, because it may have changed.\n\n${steps}\n\n${RULES}`;
  }
  const named = open.slice(0, NAMED_APPS).map(v => `- ${v.name} (${v.app}): ${v.must} required, ${v.should} recommended`).join('\n');
  const rest = open.length > NAMED_APPS ? `\nand ${open.length - NAMED_APPS} more: aimeat_app_manage { action: "compliance" } without a filename lists them all.` : '';
  return `Go through what the law still asks of ${open.length} of my apps on my AIMEAT ${nodeUrl}, one app at a time, the required matters first. For each app, read its matters with aimeat_app_manage { action: "compliance", filename } and do what each says.\n\nThe apps:\n${named}${rest}\n\n${RULES}`;
}
