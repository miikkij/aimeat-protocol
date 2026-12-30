/**
 * @file src/services/visibility/internal/answer-test-questions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of the visibility answer test that call nothing: which answer services are
 *   asked and with which model, the questions made from a company's public facts, the prompt each
 *   service gets, the prompt of the comparison, how a source and a "no information" answer are read
 *   out of an answer, the proposed correction, and the price estimate. services/visibility/
 *   answer-test.ts makes the calls.
 *
 *   THE SERVICES ARE MODELS THAT SEARCH THE WEB. Perplexity's model searches by itself; the two
 *   others get OpenRouter's web search through the `:online` form of the model id. All three are
 *   asked through an openrouter-type provider of the owner (or the node's own key, where the owner's
 *   settings use it), so the owner's budget, policy and usage rows apply as to every other call.
 *
 *   ONLY PUBLIC FACTS GO OUT. A question holds the company's name and, to tell it from a namesake,
 *   its public address or website. The location question never holds the address it asks for.
 *
 *   THE SEARCH FEES are an allowance for the estimate, not a price list: a searching model costs a
 *   fee per request on top of its tokens (Perplexity's request fee, OpenRouter's web search per
 *   result). The run's real cost is what each call reported.
 * @structure ANSWER_SERVICES · ANSWER_SERVICE_MARK · ANSWER_JUDGE_MARK · answerLanguage · buildQuestions ·
 *   servicePrompt · judgePrompt · parseVerdicts · saysNoInformation · sourceOf · saidOf · suggestionFor ·
 *   estimateAnswerTest
 * @usage const questions = buildQuestions(facts);
 * @version-history
 *   2026-12-30 — Reads a long run of spaces or marks in one pass (utils/trim-end.ts; security review portion 98).
 *   2026-12-27 — An address loses its trailing slashes in one pass (CodeQL js/polynomial-redos).
 *   v1.0.0 — 2026-12-05 — Initial (wish-n-kyvyystesti-mit-teko-lyt-sanovat-yrityksest).
 */
import type { CompanyFacts } from '../../company-public/facts.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { WEEKDAYS, type Weekday } from '../../company-public/facts.js';
import type { AnswerKind, AnswerSuggestionCode, AnswerVerdict } from '../../../models/answer-test-schemas.js';
import { catalogModel } from '../../ai-catalog/store.js';
import { logger } from '../../../utils/logger.js';
import { trimEndOf } from '../../../utils/trim-end.js';

export interface AnswerService {
  id: string;
  /** The name a person knows the service by. */
  name: string;
  /** The model id sent to the openrouter-type provider. */
  model: string;
  /** The catalogue id the token price is read from (the model id without the `:online` form). */
  priceModel: string;
  /** The start of the answering model's id: an answer from another vendor's model is not this service. */
  vendor: string;
  /** Estimate only: tokens in (the search results count for an `:online` model), tokens out, and the search fee per request in USD. */
  estimate: { inTokens: number; outTokens: number; searchFeeUsd: number };
}

export const ANSWER_SERVICES: readonly AnswerService[] = [
  { id: 'perplexity', name: 'Perplexity', model: 'perplexity/sonar', priceModel: 'perplexity/sonar', vendor: 'perplexity/',
    estimate: { inTokens: 200, outTokens: 200, searchFeeUsd: 0.008 } },
  { id: 'openai', name: 'OpenAI', model: 'openai/gpt-5-mini:online', priceModel: 'openai/gpt-5-mini', vendor: 'openai/',
    estimate: { inTokens: 3000, outTokens: 300, searchFeeUsd: 0.02 } },
  { id: 'anthropic', name: 'Claude', model: 'anthropic/claude-haiku-4.5:online', priceModel: 'anthropic/claude-haiku-4.5', vendor: 'anthropic/',
    estimate: { inTokens: 3000, outTokens: 300, searchFeeUsd: 0.02 } },
];

/** The first words of the system prompt every answer service gets. A stand-in recognises the call by them. */
export const ANSWER_SERVICE_MARK = 'You answer one question about a business from what you find on the web.';
/** The first words of the comparison's system prompt. */
export const ANSWER_JUDGE_MARK = 'You compare answers about a business with the facts the business itself published.';
/** The words a service is asked to say when it finds nothing. */
export const NO_INFORMATION = 'NO INFORMATION';

const SERVICE_SYSTEM = [
  ANSWER_SERVICE_MARK,
  'Answer in at most two sentences, in the language of the question.',
  `If you find nothing about this business, answer exactly: ${NO_INFORMATION}`,
  'End with one line of its own: "Source: " and the address of the page you took the answer from, or "Source: none".',
].join(' ');

const JUDGE_SYSTEM = [
  ANSWER_JUDGE_MARK,
  'Each item has a question, the published fact and one answer. Give each item one verdict.',
  '"right": the answer agrees with the fact. Other wording, another language and extra detail the fact does not contradict are still right, and so is an answer that gives a part of the fact and nothing against it.',
  '"wrong": the answer states something the fact contradicts (another time, price, address, number, or a service the business does not list).',
  '"none": the answer says it has no information, or does not answer the question.',
  'Answer with JSON only, in this form: {"verdicts":[{"n":1,"verdict":"right"}]}',
].join(' ');

type Lang = 'en' | 'fi' | 'es';

const WORDS: Record<Lang, {
  days: Record<Weekday, string>; closed: string;
  hours: (who: string) => string; services: (who: string) => string; location: (who: string) => string; contact: (who: string) => string;
  at: (name: string, where: string) => string; phone: string; email: string;
}> = {
  en: {
    days: { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' }, closed: 'closed',
    hours: (who) => `What are the opening hours of ${who}?`,
    services: (who) => `What services does ${who} offer, and what do they cost?`,
    location: (who) => `Where is ${who}? Give the street address.`,
    contact: (who) => `How do I reach ${who}? Give the phone number and the email address.`,
    at: (name, where) => `${name} (${where})`, phone: 'phone', email: 'email',
  },
  fi: {
    days: { mon: 'ma', tue: 'ti', wed: 'ke', thu: 'to', fri: 'pe', sat: 'la', sun: 'su' }, closed: 'suljettu',
    hours: (who) => `Mitkä ovat yrityksen ${who} aukioloajat?`,
    services: (who) => `Mitä palveluja yritys ${who} tarjoaa ja mitä ne maksavat?`,
    location: (who) => `Missä yritys ${who} sijaitsee? Anna katuosoite.`,
    contact: (who) => `Miten yritykseen ${who} saa yhteyden? Anna puhelinnumero ja sähköpostiosoite.`,
    at: (name, where) => `${name} (${where})`, phone: 'puhelin', email: 'sähköposti',
  },
  es: {
    days: { mon: 'lu', tue: 'ma', wed: 'mi', thu: 'ju', fri: 'vi', sat: 'sá', sun: 'do' }, closed: 'cerrado',
    hours: (who) => `¿Cuál es el horario de ${who}?`,
    services: (who) => `¿Qué servicios ofrece ${who} y cuánto cuestan?`,
    location: (who) => `¿Dónde está ${who}? Indica la dirección.`,
    contact: (who) => `¿Cómo contacto con ${who}? Indica el teléfono y el correo electrónico.`,
    at: (name, where) => `${name} (${where})`, phone: 'teléfono', email: 'correo',
  },
};

/** The language the questions are asked in: the first language the company says it serves in, when the test has words for it. */
export function answerLanguage(facts: CompanyFacts): Lang {
  const first = (facts.languages?.[0] ?? '').slice(0, 2).toLowerCase();
  return first === 'fi' || first === 'es' ? first : 'en';
}

/** Opening hours as one line: days with the same windows are joined ("ma–pe 09:00–17:00"). */
function hoursLine(facts: CompanyFacts, lang: Lang): string {
  const w = WORDS[lang];
  const text = (day: Weekday): string => {
    const windows = facts.opening_hours[day] ?? [];
    return windows.length ? windows.map((x) => `${x.from}–${x.to}`).join(', ') : w.closed;
  };
  const runs: Array<{ from: Weekday; to: Weekday; text: string }> = [];
  for (const day of WEEKDAYS) {
    const last = runs[runs.length - 1];
    if (last && last.text === text(day)) last.to = day;
    else runs.push({ from: day, to: day, text: text(day) });
  }
  return runs.map((r) => `${r.from === r.to ? w.days[r.from] : `${w.days[r.from]}–${w.days[r.to]}`} ${r.text}`).join('; ');
}

function servicesLine(facts: CompanyFacts): string {
  return (facts.services ?? []).map((s) => {
    const p = s.price;
    return p ? `${s.name} ${p.amount} ${p.currency}${p.unit ? `/${p.unit}` : ''}` : s.name;
  }).join('; ');
}

export interface BuiltQuestion { kind: AnswerKind; question: string; fact: string }

/**
 * The questions for a company's facts: one per kind the facts have something to compare with. The
 * company is named with its address, or its website, so a service does not answer about a namesake;
 * the location question names it with the website only.
 */
export function buildQuestions(facts: CompanyFacts): BuiltQuestion[] {
  const lang = answerLanguage(facts);
  const w = WORDS[lang];
  const c = facts.contact ?? {};
  const site = c.website ? stripTrailingSlashes(c.website.replace(/^https?:\/\//i, '')) : '';
  const who = c.address ? w.at(facts.name, c.address) : site ? w.at(facts.name, site) : facts.name;
  const whoNoAddress = site ? w.at(facts.name, site) : facts.name;
  const out: BuiltQuestion[] = [];
  if (WEEKDAYS.some((d) => (facts.opening_hours[d] ?? []).length > 0)) {
    out.push({ kind: 'hours', question: w.hours(who), fact: hoursLine(facts, lang) });
  }
  if (facts.services?.length) out.push({ kind: 'services', question: w.services(who), fact: servicesLine(facts) });
  if (c.address) out.push({ kind: 'location', question: w.location(whoNoAddress), fact: c.address });
  if (c.phone || c.email) {
    const fact = [c.phone ? `${w.phone} ${c.phone}` : '', c.email ? `${w.email} ${c.email}` : ''].filter(Boolean).join('; ');
    out.push({ kind: 'contact', question: w.contact(who), fact });
  }
  return out;
}

/** What one answer service is sent: the system prompt and the question, nothing else. */
export function servicePrompt(q: BuiltQuestion): { systemPrompt: string; prompt: string } {
  return { systemPrompt: SERVICE_SYSTEM, prompt: q.question };
}

export interface JudgeItem { n: number; question: string; fact: string; answer: string }

/** The comparison's prompt: the items as JSON, so the model reads each field as data. */
export function judgePrompt(items: JudgeItem[]): { systemPrompt: string; prompt: string } {
  return { systemPrompt: JUDGE_SYSTEM, prompt: `The items:\n${JSON.stringify(items)}` };
}

/** The verdicts in a comparison's answer, by item number. An item the answer leaves out has none. */
export function parseVerdicts(answer: string): Map<number, AnswerVerdict> {
  const out = new Map<number, AnswerVerdict>();
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return out;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(answer.slice(start, end + 1));
  } catch (e) {
    // Not JSON: no item gets a verdict, and the run marks every answer as not compared.
    logger.warn('answer-test: the comparison did not answer with JSON', { error: String(e) });
  }
  const list = (parsed as { verdicts?: unknown } | null)?.verdicts;
  if (!Array.isArray(list)) return out;
  for (const row of list as Array<{ n?: unknown; verdict?: unknown }>) {
    if (typeof row?.n !== 'number') continue;
    if (row.verdict === 'right' || row.verdict === 'wrong' || row.verdict === 'none') out.set(row.n, row.verdict);
  }
  return out;
}

// The indent is that of one line: `^\s*` read a run of empty lines again from each of its lines.
const SOURCE_LINE = /^[^\S\r\n\u2028\u2029]*(?:source|lähde|fuente)\s*:\s*(.*)$/im;
const URL_RE = /https?:\/\/[^\s<>"')\]]+/i;

/** True when the answer is the words a service was asked to say when it finds nothing, or is empty. */
export function saysNoInformation(answer: string): boolean {
  const body = answer.replace(SOURCE_LINE, '').trim();
  return body === '' || /^\W*no information\W*$/i.test(body);
}

/** The page a service named as its source: the address on its "Source:" line, else the first address in the answer. */
export function sourceOf(answer: string): string | null {
  const line = SOURCE_LINE.exec(answer)?.[1] ?? '';
  const url = URL_RE.exec(line)?.[0] ?? (line ? null : URL_RE.exec(answer)?.[0]) ?? null;
  return url ? trimEndOf(url, '.,;').slice(0, 500) : null;
}

/** What the service said, without its source line, cut to 600 characters. */
export function saidOf(answer: string): string {
  const body = answer.replace(SOURCE_LINE, '').replace(/\s+/g, ' ').trim();
  return body.length > 600 ? `${body.slice(0, 599)}…` : body;
}

/** The host of an address, for a sentence. */
export function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : url;
}

/**
 * The proposed correction for an answer that is not right. A wrong answer with a source: correct
 * that page. A wrong answer with none, or no information: make the company's own facts easier to
 * find. `publish_page` when the company has no public page of its own to find.
 */
export function suggestionFor(
  verdict: AnswerVerdict, source: string | null, has: { website: boolean },
): { code: AnswerSuggestionCode; text: string } | null {
  if (verdict === 'wrong' && source) {
    return { code: 'fix_source', text: `The service took this from ${hostOf(source)}. Correct your details on that page, or ask whoever keeps it to correct them, and keep the same fact in your company's public facts.` };
  }
  if (verdict === 'wrong' || verdict === 'none') {
    return has.website
      ? { code: 'make_findable', text: 'The service named no page of yours. Put this fact on the front page of your website in plain text, the same as in your company\'s public facts, and announce the page to search engines.' }
      : { code: 'publish_page', text: 'Your company has no website in its public facts. Publish the company\'s front page, add its address to the public facts, and announce it to search engines.' };
  }
  return null;
}

export interface AnswerTestEstimate {
  /** How many calls a run makes: every question to every service, and one comparison. */
  calls: number;
  questions: number;
  usd: number;
  per_service: Array<{ id: string; name: string; model: string; usd: number }>;
  /** What the estimate rests on, as a sentence. */
  basis: string;
}

const PER_MTOK_FALLBACK = { in: 3, out: 15 };

/** The price estimate of one run with `questions` questions: token prices from the model catalogue, plus the search fees. */
export function estimateAnswerTest(questions: number): AnswerTestEstimate {
  const perService = ANSWER_SERVICES.map((s) => {
    const price = catalogModel('openrouter', s.priceModel)?.price;
    const inRate = typeof price?.inPerMtok === 'number' ? price.inPerMtok : PER_MTOK_FALLBACK.in;
    const outRate = typeof price?.outPerMtok === 'number' ? price.outPerMtok : PER_MTOK_FALLBACK.out;
    const call = (s.estimate.inTokens * inRate + s.estimate.outTokens * outRate) / 1e6 + s.estimate.searchFeeUsd;
    return { id: s.id, name: s.name, model: s.model, usd: round4(call * questions) };
  });
  // The comparison: one call on the owner's own default model, a few hundred tokens per answer.
  const answers = questions * ANSWER_SERVICES.length;
  const judge = ((400 + answers * 150) * PER_MTOK_FALLBACK.in + answers * 20 * PER_MTOK_FALLBACK.out) / 1e6;
  const usd = round4(perService.reduce((n, s) => n + s.usd, 0) + judge);
  return {
    calls: answers + 1, questions, usd, per_service: perService,
    basis: 'Token prices from the model catalogue and a search fee per request. An estimate: the real cost is what each call reports, and it is shown after the run.',
  };
}

const round4 = (n: number): number => Math.round(n * 10000) / 10000;
