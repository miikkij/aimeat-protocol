/**
 * @file src/services/visibility/answer-test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visibility answer test: the node asks AI answer services the questions a customer
 *   asks about the owner's company (opening hours, services and prices, location, contact), compares
 *   each answer with the company's own public facts (`company.public.<slug>`, services/
 *   company-public/facts.ts) and keeps the result as one record per month,
 *   `signals.visibility.test.<YYYY-MM>`. A wrong answer carries what the service said, the fact, the
 *   source the service named and a proposed correction.
 *
 *   OFF TWICE BY DEFAULT. The operator's setting `visibility.answer_test` (under the master switch
 *   `visibility.ai`) is off until switched on, and so is each owner's own switch
 *   (visibility-settings.ts `answerTest`), because every run spends the owner's AI balance through
 *   their own AI settings (completeForOwner, the same call the fixing agent makes). The estimate is
 *   read before any run (readAnswerTest), and a run is refused before anything is spent when the
 *   owner's balance cannot cover it.
 *
 *   ONLY PUBLIC FACTS GO OUT. The questions are made of the company's public facts record, read the
 *   way an anonymous caller reads it (readPublicFacts): a record that is not public is not used, and
 *   the run says where to make it public.
 *
 *   THE ANSWER COMES FROM AN API. A service asked over its API may answer differently from the same
 *   service in its own app, which has its own search, memory and location. Every result says so
 *   (ANSWER_TEST_READING).
 *
 *   THE COMPARISON is one more call, on the owner's own default model: it gets each question, the
 *   public fact and the answer, and says right, wrong or none. An answer that is the words "no
 *   information" is `none` without that call.
 * @structure AnswerTestError · nodeRunsAnswerTest · readAnswerTest · runAnswerTest · runMonthlyAnswerTests ·
 *   answerTestUse · ANSWER_TEST_READING
 * @usage const view = await readAnswerTest(storage, config, ownerGhii);
 *   const record = await runAnswerTest(storage, config, ownerGhii, 'owner');
 * @version-history
 *   2026-12-29 — The monthly run of a read-only or deactivated account waits (services/account/paused.ts).
 *   v1.0.2 — 2026-12-22 — A run whose account is erased meanwhile asks no further question and keeps no
 *     record (ai/account-watch.ts; security review portion 31), and a question is held against
 *     what is really spent of the daily budget, so the owner's ordinary calls in flight neither refuse
 *     it nor make the monthly loop of the owners wait (ai/budget-hold.ts). The services count each other: near
 *     the limit a question waits a short time for the others, and then goes ahead.
 *   v1.0.1 — 2026-12-07 — The comparison asks the model not to reason and has a cap of its own
 *     (4000 tokens): with a reasoning model it spent 1500 tokens thinking and compared nothing.
 *   v1.0.0 — 2026-12-05 — Initial (wish-n-kyvyystesti-mit-teko-lyt-sanovat-yrityksest).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import {
  ANSWER_KINDS, ANSWER_TEST_PREFIX, ANSWER_TEST_RETAIN_MONTHS, answerTestKey,
  type AnswerTestAnswer, type AnswerTestQuestion, type AnswerTestRecord, type AnswerTestServiceSummary, type AnswerVerdict,
} from '../../models/answer-test-schemas.js';
import { VISIBILITY_SETTINGS_KEY } from '../../models/visibility-schemas.js';
import { monthOf } from '../../models/signal-schemas.js';
import { getVisibilitySettings } from './visibility-settings.js';
import {
  ANSWER_SERVICES, answerLanguage, buildQuestions, estimateAnswerTest, judgePrompt, parseVerdicts,
  saidOf, saysNoInformation, servicePrompt, sourceOf, suggestionFor,
  type AnswerService, type AnswerTestEstimate, type BuiltQuestion, type JudgeItem,
} from './internal/answer-test-questions.js';
import { readPublicFacts, readOwnFacts, type CompanyFacts } from '../company-public/facts.js';
import { listOwnCompanies } from '../company/company-service.js';
import { watchAccount, type AccountWatch } from '../ai/account-watch.js';
import { completeForOwner, prepareAiCall } from '../ai/completion.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { updateRecord } from '../record-cas.js';
import { recordAccountEvent } from '../account/events.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { pausedAccountSkip } from '../account/paused.js';

/** The usage rows of the test are kept under this app id, so the owner sees what the test cost. */
const APP_ID = 'visibility-answer-test';
/** The longest answer a service may give, in tokens. Room for a model that reasons before it answers. */
const ANSWER_MAX_TOKENS = 1500;
/**
 * The comparison's cap, in tokens. It compares every answer of the run in one call, so it gets more
 * room than one answer; and it is a short classification, so it asks the model not to reason first
 * (JUDGE_REASONING). With the owner's reasoning model and 1500 tokens the hidden thinking used the
 * whole cap and every answer read "unchecked" (production, 2026-12-07).
 */
const JUDGE_MAX_TOKENS = 4000;
const JUDGE_REASONING = { enabled: false } as const;
/** Where the owner writes a company's public facts. */
const COMPANIES_PAGE = '/v1/profile?tab=companies';

export const ANSWER_TEST_READING = 'The answers come from each service\'s API. The same service can answer differently in its own app, which has its own search, memory and location.';

export class AnswerTestError extends Error {
  constructor(public code: string, public status: number, message: string, public details?: Record<string, unknown>) {
    super(message);
    this.name = 'AnswerTestError';
  }
}

/** Whether this node runs the answer test: the operator's setting, under the master switch of AI visibility. */
export const nodeRunsAnswerTest = (config: AimeatConfig): boolean =>
  config.aiVisibilityEnabled !== false && config.answerTestEnabled === true;

/** Why a run cannot start: a code a page words in the reader's language, the sentence for an AI, where to fix it, and the company it is about. */
interface Blocker { code: string; message: string; link?: string; company?: string }

interface Subject { company: CompanyRecord; facts: CompanyFacts }

/**
 * The company the test asks about and its public facts, or why there is none: the company the owner
 * named, else the first of their companies whose facts anyone may read.
 */
async function subjectOf(
  storage: Storage, config: AimeatConfig, ownerGhii: string, named: string | null,
): Promise<{ subject: Subject | null; blocker: Blocker | null; companies: Array<{ slug: string; name: string; public_facts: boolean }> }> {
  const deps = { storage, config };
  const { rows } = await listOwnCompanies(storage, ownerGhii, 1, 100);
  const active = rows.filter((c) => c.status === 'active');
  const withFacts = await Promise.all(active.map(async (company) => ({ company, facts: await readPublicFacts(deps, company) })));
  const companies = withFacts.map((x) => ({ slug: x.company.slug, name: x.company.name, public_facts: !!x.facts }));
  if (active.length === 0) {
    return { subject: null, companies, blocker: {
      code: 'NO_COMPANY', link: COMPANIES_PAGE,
      message: 'You have no company here yet. Add your company on the Companies page and write its public facts (opening hours, services and prices, address, contact details); the test compares the answers with them.',
    } };
  }
  const chosen = (named ? withFacts.find((x) => x.company.slug === named) : undefined) ?? withFacts.find((x) => x.facts) ?? withFacts[0]!;
  if (!chosen.facts) {
    // Facts that exist and are not public are a different fix from facts that were never written.
    const own = await readOwnFacts(deps, chosen.company);
    return { subject: null, companies, blocker: own.facts
      ? { code: 'FACTS_NOT_PUBLIC', link: COMPANIES_PAGE, company: chosen.company.name,
        message: `The facts of ${chosen.company.name} are written and not public, so no AI service can read them and the test has nothing public to ask with. On the Companies page, open the company and switch on answers with no sign-in.` }
      : { code: 'NO_PUBLIC_FACTS', link: COMPANIES_PAGE, company: chosen.company.name,
        message: `${chosen.company.name} has no public facts yet. On the Companies page, open the company and write its opening hours, services and prices, address and contact details, or ask your AI to write them (aimeat_company_update with public_facts). The test compares the answers with them.` } };
  }
  if (buildQuestions(chosen.facts).length === 0) {
    return { subject: null, companies, blocker: {
      code: 'NO_PUBLIC_FACTS', link: COMPANIES_PAGE, company: chosen.company.name,
      message: `The public facts of ${chosen.company.name} have no opening hours, services, address or contact details, so there is nothing to ask about. Write at least one of them on the Companies page.`,
    } };
  }
  return { subject: { company: chosen.company, facts: chosen.facts }, blocker: null, companies };
}

const NODE_OFF: Blocker = { code: 'FEATURE_DISABLED', message: 'The answer test is not in use on this server. The operator switches it on in the settings (visibility.answer_test).' };

// process-local: one run per account in this process; a second process may start its own run at the same moment, and the month's record, written on its version, keeps the later one.
const running = new Set<string>();

function parseRecord(value: unknown): AnswerTestRecord | null {
  const v = value as AnswerTestRecord | null | undefined;
  return v && v.type === 'aimeat.visibility.answer_test' && typeof v.month === 'string' && Array.isArray(v.questions) ? v : null;
}

async function readRecords(storage: Storage, ownerGhii: string): Promise<AnswerTestRecord[]> {
  const rows = await storage.listMemory(ownerGhii, { prefix: ANSWER_TEST_PREFIX });
  return rows.map((r) => parseRecord(r.value)).filter((r): r is AnswerTestRecord => !!r)
    .sort((a, b) => b.month.localeCompare(a.month));
}

export interface AnswerTestView {
  /** The operator's switch (and the master switch of AI visibility). */
  node_enabled: boolean;
  /** The owner's own switch: the test runs once a month while it is on. */
  enabled: boolean;
  /** A run is in progress in this process. */
  running: boolean;
  company: { id: string; slug: string; name: string } | null;
  /** The owner's companies, for choosing the one the test asks about. */
  companies: Array<{ slug: string; name: string; public_facts: boolean }>;
  /** Why a run cannot start now, the owner's own switch aside. Null when it can. */
  blocker: Blocker | null;
  services: Array<{ id: string; name: string; model: string }>;
  /** The questions a run would ask now, with the public fact each answer is compared with. */
  questions: BuiltQuestion[];
  /** What one run costs, about: for the questions above, or for every kind of question while there are none. */
  estimate: AnswerTestEstimate;
  /** The newest result, or null before the first run. */
  latest: AnswerTestRecord | null;
  /** Every kept month, newest first, as totals. */
  months: Array<{ month: string; ran_at: string; right: number; wrong: number; none: number; failed: number; unchecked: number; cost_usd: number }>;
  reading: string;
}

/** The owner's view of the test: its state, what a run would ask and cost, and the results kept. REST and MCP answer it. */
export async function readAnswerTest(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<AnswerTestView> {
  const nodeEnabled = nodeRunsAnswerTest(config);
  const [settings, records] = await Promise.all([getVisibilitySettings(storage, ownerGhii), readRecords(storage, ownerGhii)]);
  const found = await subjectOf(storage, config, ownerGhii, settings.answerTestCompany);
  const questions = found.subject ? buildQuestions(found.subject.facts) : [];
  return {
    node_enabled: nodeEnabled,
    enabled: settings.answerTest,
    running: running.has(ownerGhii),
    company: found.subject ? { id: found.subject.company.id, slug: found.subject.company.slug, name: found.subject.company.name } : null,
    companies: found.companies,
    blocker: nodeEnabled ? found.blocker : NODE_OFF,
    services: ANSWER_SERVICES.map((s) => ({ id: s.id, name: s.name, model: s.model })),
    questions,
    // With no facts yet, the estimate is for every kind of question: the most a run asks.
    estimate: estimateAnswerTest(questions.length || ANSWER_KINDS.length),
    latest: records[0] ?? null,
    months: records.map((r) => ({ month: r.month, ran_at: r.ran_at, ...r.totals, cost_usd: r.cost_usd })),
    reading: ANSWER_TEST_READING,
  };
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

/**
 * Refuse before anything is spent: the first call is planned the way completeForOwner plans it (the
 * owner's providers, policy, key and daily budget), and the estimate is held against what the owner
 * has left today.
 */
async function assertCanPay(storage: Storage, config: AimeatConfig, ownerGhii: string, estimate: AnswerTestEstimate): Promise<void> {
  const first = ANSWER_SERVICES[0]!;
  let plan;
  try {
    plan = await prepareAiCall(storage, config, ownerGhii, {
      model: first.model, provider: 'openrouter', fallback: false, appId: APP_ID, caller: 'owner',
      estimate: { promptTokens: first.estimate.inTokens, maxTokens: ANSWER_MAX_TOKENS },
    });
  } catch (e) {
    if (!(e instanceof AiCompletionError)) throw e;
    throw new AnswerTestError(e.code, e.status, `The test did not start, and nothing was spent. ${e.message}`, e.details);
  }
  const left = plan.dailyBudgetUsd - plan.usage.total_cost_usd;
  if (left < estimate.usd) {
    throw new AnswerTestError('AI_BALANCE_TOO_LOW', 402,
      `The test did not start, and nothing was spent. One run costs about ${usd(estimate.usd)}, and your AI budget for today has ${usd(Math.max(0, left))} left. Raise the daily budget in your AI settings, or run the test tomorrow.`,
      { estimate_usd: estimate.usd, left_today_usd: Math.max(0, left), estimate: usd(estimate.usd), left: usd(Math.max(0, left)) });
  }
}

interface Asked { question: BuiltQuestion; service: AnswerService; answer: string | null; note: string | null }

/** One service, its questions in turn. A call that fails is kept as failed with the provider's own sentence. */
async function askService(
  storage: Storage, config: AimeatConfig, ownerGhii: string, service: AnswerService, questions: BuiltQuestion[],
  spent: { usd: number; exact: boolean }, account: AccountWatch,
): Promise<Asked[]> {
  const out: Asked[] = [];
  for (const question of questions) {
    await account.mustBeThere();
    try {
      const r = await completeForOwner(storage, config, ownerGhii, {
        ...servicePrompt(question), model: service.model, provider: 'openrouter', fallback: false,
        appId: APP_ID, caller: 'owner', maxTokens: ANSWER_MAX_TOKENS, besideRunning: true, feeUsd: service.estimate.searchFeeUsd,
      });
      spent.usd += r.usage.costUsd;
      if (!r.usage.costExact) spent.exact = false;
      // The operator's model lock or the owner's model policy may answer with another model. That is
      // not this service's answer, and it is said instead of compared.
      if (!r.model.toLowerCase().startsWith(service.vendor)) {
        out.push({ question, service, answer: null, note: `The call was answered by another model (${r.model}), because this server or your model policy chooses the model. It is not counted as an answer of ${service.name}.` });
      } else {
        out.push({ question, service, answer: r.content ?? '', note: null });
      }
    } catch (e) {
      await account.mustBeThere();
      if (!(e instanceof AiCompletionError)) throw e;
      out.push({ question, service, answer: null, note: e.message });
    }
  }
  return out;
}

/** Months past the retention window are deleted when a new month is written. */
async function pruneOldTests(storage: Storage, ownerGhii: string, currentMonth: string): Promise<void> {
  try {
    const rows = await storage.listMemoryMeta(ownerGhii, { prefix: ANSWER_TEST_PREFIX });
    const months = rows.map((r) => r.key.slice(ANSWER_TEST_PREFIX.length)).filter((m) => m <= currentMonth).sort().reverse();
    for (const stale of months.slice(ANSWER_TEST_RETAIN_MONTHS)) await storage.deleteMemory(ownerGhii, answerTestKey(stale));
  } catch (e) {
    logger.warn('answer-test: pruning old months failed', { ownerGhii, error: String(e) });
  }
}

/**
 * Run the test now and keep the result as this month's record (a second run in the month replaces
 * it). Throws AnswerTestError for a run that cannot start: the feature is off on the node, the
 * owner's switch is off, there are no public facts, a run is already in progress, or the owner's AI
 * balance cannot cover it. Every other outcome is a kept record.
 */
export async function runAnswerTest(
  storage: Storage, config: AimeatConfig, ownerGhii: string, by: AnswerTestRecord['by'],
): Promise<AnswerTestRecord> {
  if (!nodeRunsAnswerTest(config)) throw new AnswerTestError(NODE_OFF.code, 503, NODE_OFF.message, { setting: 'visibility.answer_test' });
  const settings = await getVisibilitySettings(storage, ownerGhii);
  if (!settings.answerTest) {
    throw new AnswerTestError('ANSWER_TEST_OFF', 409, 'The answer test is switched off. It spends your AI balance, so switch it on first (the Visibility page, or aimeat_visibility_settings_set with answer_test: true), then run it.');
  }
  const found = await subjectOf(storage, config, ownerGhii, settings.answerTestCompany);
  if (!found.subject) throw new AnswerTestError(found.blocker!.code, 409, found.blocker!.message, { link: found.blocker!.link });
  if (running.has(ownerGhii)) throw new AnswerTestError('ANSWER_TEST_RUNNING', 409, 'A run of the answer test is in progress. Its result is ready in about a minute.');

  const { company, facts } = found.subject;
  const questions = buildQuestions(facts);
  const estimate = estimateAnswerTest(questions.length);
  // Erased while the services answer: no further question is asked and no record is kept.
  const account = watchAccount(storage, ownerGhii);
  running.add(ownerGhii);
  try {
    await assertCanPay(storage, config, ownerGhii, estimate);

    const spent = { usd: 0, exact: true };
    const asked = (await Promise.all(ANSWER_SERVICES.map((s) => askService(storage, config, ownerGhii, s, questions, spent, account)))).flat();
    await account.mustBeThere();

    // "No information" needs no comparison; every other answer is compared in one call.
    const verdicts = new Map<Asked, AnswerVerdict>();
    const notes = new Map<Asked, string>();
    const items: JudgeItem[] = [];
    const itemOf: Asked[] = [];
    for (const a of asked) {
      if (a.answer === null) verdicts.set(a, 'failed');
      else if (saysNoInformation(a.answer)) verdicts.set(a, 'none');
      else { itemOf.push(a); items.push({ n: itemOf.length, question: a.question.question, fact: a.question.fact, answer: saidOf(a.answer) }); }
    }
    let comparedBy: string | null = null;
    if (items.length) {
      try {
        const r = await completeForOwner(storage, config, ownerGhii, {
          ...judgePrompt(items), modelRole: 'execution', appId: APP_ID, caller: 'owner', maxTokens: JUDGE_MAX_TOKENS, reasoning: JUDGE_REASONING, besideRunning: true,
        });
        spent.usd += r.usage.costUsd;
        if (!r.usage.costExact) spent.exact = false;
        comparedBy = r.model;
        const got = parseVerdicts(r.content ?? '');
        itemOf.forEach((a, i) => {
          const v = got.get(i + 1);
          verdicts.set(a, v ?? 'unchecked');
          if (!v) notes.set(a, 'The comparison gave no verdict for this answer. Read it against the fact yourself.');
        });
      } catch (e) {
        await account.mustBeThere();
        if (!(e instanceof AiCompletionError)) throw e;
        for (const a of itemOf) { verdicts.set(a, 'unchecked'); notes.set(a, `The answer came, and the comparison could not run: ${e.message}`); }
      }
    }

    const has = { website: !!facts.contact?.website };
    const answerOf = (a: Asked): AnswerTestAnswer => {
      const verdict = verdicts.get(a) ?? 'unchecked';
      const source = a.answer ? sourceOf(a.answer) : null;
      return {
        service: a.service.id, verdict,
        said: a.answer === null ? null : saidOf(a.answer),
        source,
        suggestion: suggestionFor(verdict, source, has),
        note: a.note ?? notes.get(a) ?? null,
      };
    };
    const outQuestions: AnswerTestQuestion[] = questions.map((q) => ({
      kind: q.kind, question: q.question, fact: q.fact,
      answers: asked.filter((a) => a.question === q).map(answerOf),
    }));
    const count = (pick: (a: AnswerTestAnswer) => boolean): number => outQuestions.reduce((n, q) => n + q.answers.filter(pick).length, 0);
    const summaries: AnswerTestServiceSummary[] = ANSWER_SERVICES.map((s) => {
      const of = (v: AnswerVerdict): number => count((a) => a.service === s.id && a.verdict === v);
      return { id: s.id, name: s.name, model: s.model, right: of('right'), wrong: of('wrong'), none: of('none'), failed: of('failed'), unchecked: of('unchecked') };
    });
    const now = new Date().toISOString();
    const month = monthOf(now);
    const record: AnswerTestRecord = {
      type: 'aimeat.visibility.answer_test', month, ran_at: now, by,
      company: { id: company.id, slug: company.slug, name: company.name },
      facts_updated_at: facts.updated_at, language: answerLanguage(facts),
      services: summaries, questions: outQuestions,
      totals: {
        asked: asked.length,
        right: count((a) => a.verdict === 'right'), wrong: count((a) => a.verdict === 'wrong'), none: count((a) => a.verdict === 'none'),
        failed: count((a) => a.verdict === 'failed'), unchecked: count((a) => a.verdict === 'unchecked'),
      },
      cost_usd: Math.round(spent.usd * 10000) / 10000, cost_exact: spent.exact,
      compared_by: comparedBy,
      reading: ANSWER_TEST_READING,
    };
    // One record per month; a second run replaces it. Written on the record's version (updateRecord).
    let firstOfMonth = false;
    await account.mustBeThere();
    await updateRecord(storage, ownerGhii, answerTestKey(month), parseRecord, (current) => {
      firstOfMonth = current === null;
      return record;
    }, { tag: 'signal-visibility', visibility: 'owner' });
    await pruneOldTests(storage, ownerGhii, month);
    // The home feed gets the month's first result and every monthly run; a run the owner repeats on
    // the page shows its result there, and would only fill the feed.
    if (localAccountOf(ownerGhii) && (firstOfMonth || by === 'monthly')) {
      void recordAccountEvent(storage, {
        ownerGhii, kind: 'visibility_test_ran',
        data: { company: company.name, right: String(record.totals.right), wrong: String(record.totals.wrong), none: String(record.totals.none) },
        link: '/v1/profile?tab=visibility&section=vis-answers',
      }, config);
    }
    return record;
  } finally {
    running.delete(ownerGhii);
  }
}

/**
 * The monthly run: every owner who switched the test on and has no record for this month yet. The
 * job is called daily, so an owner who switches the test on mid-month gets the first result the
 * next morning, and a run that could not start (no balance that day) is tried again the next day.
 */
export async function runMonthlyAnswerTests(storage: Storage, config: AimeatConfig): Promise<{ owners: number; runs: number; skipped: number }> {
  const result = { owners: 0, runs: 0, skipped: 0 };
  if (!nodeRunsAnswerTest(config)) return result;
  const month = monthOf(new Date().toISOString());
  for (const { ownerGaii, key } of await storage.listMemoryKeysByPrefix(VISIBILITY_SETTINGS_KEY)) {
    if (key !== VISIBILITY_SETTINGS_KEY || !localAccountOf(ownerGaii)) continue;
    if (!(await getVisibilitySettings(storage, ownerGaii)).answerTest || await pausedAccountSkip(storage, ownerGaii)) continue;
    result.owners++;
    if (await storage.getMemory(ownerGaii, answerTestKey(month))) continue;
    try {
      await runAnswerTest(storage, config, ownerGaii, 'monthly');
      result.runs++;
    } catch (e) {
      result.skipped++;
      if (!(e instanceof AnswerTestError)) logger.warn('answer-test: a monthly run failed', { ownerGaii, error: String(e) });
    }
  }
  return result;
}

/** How the node's owners use the test, for the operator's Discovery page: counts only, no owner named. */
export async function answerTestUse(storage: Storage, config: AimeatConfig): Promise<{ in_use: boolean; owners_on: number; ran_this_month: number }> {
  const month = monthOf(new Date().toISOString());
  let on = 0;
  let ran = 0;
  for (const { ownerGaii, key } of await storage.listMemoryKeysByPrefix(VISIBILITY_SETTINGS_KEY)) {
    if (key !== VISIBILITY_SETTINGS_KEY) continue;
    if ((await getVisibilitySettings(storage, ownerGaii)).answerTest) on++;
  }
  for (const { key } of await storage.listMemoryKeysByPrefix(answerTestKey(month))) {
    if (key === answerTestKey(month)) ran++;
  }
  return { in_use: nodeRunsAnswerTest(config), owners_on: on, ran_this_month: ran };
}
