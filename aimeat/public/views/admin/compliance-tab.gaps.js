/**
 * @file compliance-tab.gaps.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure arithmetic behind the admin Compliance page: the gap list grouped by kind
 *   with the evidence each kind carries, who answered what across the register, the class counts,
 *   and the filter and order of the register table. No DOM, no i18n, no fetch, so the unit suite
 *   can hold every number the page prints.
 *
 *   THE GAPS ARE GROUPED BY KIND, NEVER LISTED RAW. The node serves one gap per model, per app and
 *   per entry, and an operator with fifteen undocumented models read fifteen identical sentences.
 *   One row per kind, the evidence in the row, and a door that does something about that kind.
 *
 *   AN ANSWER WITH NO RECORDED SOURCE COUNTS AS THE OPERATOR'S. The register's own form wrote
 *   answers without a source before sources existed, and a person at the form is the only thing
 *   that could have written them. The node's draft marks "evidence" and an agent marks "ai", so
 *   a missing mark is the one case left.
 * @structure groupGaps · openItems · askedQuestions · questionsFor · answersOf · answerStats · classCounts ·
 *   orderUsecases · filterUsecases · impliesSummary · modelsShort
 * @usage imported by compliance-tab.js and compliance-tab.register.js; tested by
 *   test/unit/compliance-gaps.test.ts
 * @version-history
 *   v1.6.0 — 2026-12-16 — openItems: the page's total counts one app once. An app with personal data and
 *     no register was counted three or four times (no register, no notice, a draft waiting, AI not in
 *     the register), so 756 open items were 287 apps and some fifteen of the node's own.
 *   v1.5.0 — 2026-12-10 — The fundamental rights impact assessment of a high-risk AI use (EU AI Act
 *     art. 27): fria-unanswered, fria-incomplete and fria-authority-not-notified, grouped as `frias`.
 *   v1.4.0 — 2026-10-29 — askedQuestions and questionsFor: an entry is asked only the questions whose
 *     `askedWhen` its answers meet, and answersOf counts those (outside an Annex III area, three).
 *   v1.3.0 — 2026-10-28 — An answer marked `maker` (the app's maker answered it in the data map) is
 *     counted on its own, never as the operator's.
 *   v1.2.0 — 2026-10-28 — The sixth kind, app-uses-ai-not-in-register, grouped with the Annex III
 *     area each app's data map points to; an answer marked `proposed` (the node's rule read it from a
 *     data map) is counted as proposed, never as the operator's.
 *   v1.1.0 — 2026-10-03 — The fifth kind, font-licence-unknown: faces added without licence data
 *     (the font manager), grouped by family.
 *   v1.0.0 — 2026-09-05 — Initial (the Compliance page in the poster face).
 */

/** The kinds the node serves, in the order the page's rows have. */
export const GAP_KINDS = [
  'undocumented-ai-activity',
  'app-uses-ai-not-in-register',
  'app-declares-generation-with-gap',
  'unclassified-usecase',
  'fria-unanswered',
  'fria-incomplete',
  'fria-authority-not-notified',
  'unlabelled-public-content',
  'font-licence-unknown',
];

/** The three kinds of a high-risk use's fundamental rights impact assessment (EU AI Act art. 27). */
const FRIA_KINDS = new Set(['fria-unanswered', 'fria-incomplete', 'fria-authority-not-notified']);

/** The classes, worst first; `unclassified` leads because it means nobody has looked. */
export const CLASS_ORDER = ['unclassified', 'prohibited', 'high', 'limited', 'minimal'];

/** How many register rows the table shows before "Show the next". */
export const PAGE = 20;

const classOf = (u) => (u && u.risk && u.risk.class) || 'unclassified';

/**
 * The gap list grouped by kind, with the evidence each kind carries.
 *
 * @param {Array<{kind: string, detail?: string, evidence?: object}>|undefined} gaps
 * @returns {{ total: number, models: string[], aiApps: Array<{app: string, annex3: string|null, reason: string|null}>,
 *   apps: Array<{app: string, inRegister: boolean}>, usecases: Array<{id: string, unanswered: string[]}>,
 *   frias: Array<{kind: string, id: string, title: string}>, unlabelled: number, fonts: string[], other: object[] }}
 */
export function groupGaps(gaps) {
  const g = { total: 0, models: [], aiApps: [], apps: [], usecases: [], frias: [], unlabelled: 0, fonts: [], other: [] };
  for (const gap of gaps || []) {
    g.total++;
    const ev = gap.evidence || {};
    if (FRIA_KINDS.has(gap.kind)) {
      g.frias.push({ kind: gap.kind, id: String(ev.usecase_id || ''), title: String(ev.title || ev.usecase_id || gap.detail || '') });
      continue;
    }
    switch (gap.kind) {
      case 'undocumented-ai-activity':
        g.models.push(String(ev.model || gap.detail || ''));
        break;
      case 'app-uses-ai-not-in-register':
        g.aiApps.push({ app: String(ev.app || gap.detail || ''), annex3: ev.annex3 ? String(ev.annex3) : null, reason: ev.annex3_reason ? String(ev.annex3_reason) : null });
        break;
      case 'app-declares-generation-with-gap':
        g.apps.push({ app: String(ev.app || gap.detail || ''), inRegister: Boolean(ev.in_register) });
        break;
      case 'unclassified-usecase':
        g.usecases.push({ id: String(ev.usecase_id || ''), unanswered: Array.isArray(ev.unanswered) ? ev.unanswered.map(String) : [] });
        break;
      case 'unlabelled-public-content':
        g.unlabelled += Number(ev.count) || 0;
        break;
      case 'font-licence-unknown':
        g.fonts.push(String(ev.family || gap.detail || ''));
        break;
      default:
        g.other.push(gap);
    }
  }
  g.models.sort((a, b) => a.localeCompare(b));
  g.fonts.sort((a, b) => a.localeCompare(b));
  g.apps.sort((a, b) => a.app.localeCompare(b.app));
  // The candidates for the high-risk class first, as the node orders them.
  g.aiApps.sort((a, b) => Number(!!b.annex3) - Number(!!a.annex3) || a.app.localeCompare(b.app));
  return g;
}

/** One app's key, whichever way a gap names it: `owner/filename`, with or without `.html`. */
const appKey = (owner, filename) => `${owner}/${String(filename).replace(/\.html$/i, '')}`;

/** An `owner/filename` reference split, or null when it names no owner. */
const splitRef = (ref) => {
  const s = typeof ref === 'string' ? ref : '';
  const at = s.indexOf('/');
  return at > 0 ? appKey(s.slice(0, at), s.slice(at + 1)) : null;
};

/**
 * How many things on the page wait for a look, each app counted once: an app named by an AI-use gap,
 * a records gap and a register draft is one item. Everything that names no app (a model, an
 * unanswered entry, the node's own documents, a node or organism draft, an anti-money-laundering
 * finding) counts once each. A server older than drafts.app_refs counts every draft, as before.
 *
 * @param {Array<{kind: string, evidence?: object}>|undefined} aiGaps   report.gaps
 * @param {Array<{kind: string, evidence?: object}>|undefined} recordGaps   report.processing.gaps
 * @param {{ total?: number, app?: number, app_refs?: string[] }|undefined} drafts   report.processing.registers.drafts
 * @param {number} aml   the anti-money-laundering findings waiting for a person
 * @returns {{ total: number, apps: number }}
 */
export function openItems(aiGaps, recordGaps, drafts, aml) {
  const apps = new Set();
  let other = 0;
  for (const gap of aiGaps || []) {
    const key = splitRef(gap.evidence && gap.evidence.app);
    if (key) apps.add(key); else other++;
  }
  for (const gap of recordGaps || []) {
    const ev = gap.evidence || {};
    if (ev.scope === 'app' && ev.owner && ev.app) apps.add(appKey(ev.owner, ev.app));
    else other++;
  }
  const d = drafts || {};
  if (Array.isArray(d.app_refs)) {
    for (const ref of d.app_refs) { const key = splitRef(ref); if (key) apps.add(key); }
    other += Math.max(0, (d.total || 0) - (d.app || 0));
  } else {
    other += d.total || 0;
  }
  return { total: apps.size + other + (aml || 0), apps: apps.size };
}

/** How an answer is keyed into `implies` and `askedWhen`: booleans as the strings the set uses. */
const answerKey = (v) => (typeof v === 'boolean' ? (v ? 'true' : 'false')
  : (typeof v === 'string' && v.length) ? v : typeof v === 'number' ? String(v) : null);

/**
 * Which questions one entry is asked, from each question's `askedWhen` and the entry's answers:
 * 'asked', 'not-asked' (the condition's answer rules it out) or 'waiting' (its condition is open).
 * The page's copy of askedQuestions in services/compliance-register.ts, so the form updates as a
 * person answers; test/unit/compliance-tab-gaps.test.ts holds the two to the same answers.
 *
 * @param {Array<{id: string, askedWhen?: {question: string, in?: string[], notIn?: string[]}}>} questions
 * @param {Record<string, unknown>} answers
 * @returns {Map<string, 'asked'|'not-asked'|'waiting'>}
 */
export function askedQuestions(questions, answers) {
  const byId = new Map((questions || []).map(q => [q.id, q]));
  const out = new Map();
  const stateOf = (id, depth) => {
    if (out.has(id)) return out.get(id);
    const cond = byId.get(id) && byId.get(id).askedWhen;
    let state = 'asked';
    if (cond && byId.has(cond.question) && depth < byId.size) {
      const parent = stateOf(cond.question, depth + 1);
      const key = answerKey((answers || {})[cond.question]);
      if (parent === 'not-asked') state = 'not-asked';
      else if (key === null) state = 'waiting';
      else if (cond.in) state = cond.in.includes(key) ? 'asked' : 'not-asked';
      else if (cond.notIn) state = cond.notIn.includes(key) ? 'not-asked' : 'asked';
    }
    out.set(id, state);
    return state;
  };
  for (const q of questions || []) stateOf(q.id, 0);
  return out;
}

/** The questions an entry is asked now, and the ones it answered anyway, in the set's order. */
export function questionsFor(u, questions) {
  const answers = (u && u.answers) || {};
  const state = askedQuestions(questions, answers);
  return (questions || []).filter(q => state.get(q.id) === 'asked' || answerKey(answers[q.id]) !== null);
}

/**
 * Who answered what on one entry, of the questions it is asked (`askedWhen`).
 *
 * @param {object} u — a register entry
 * @param {Array<{id: string}>} questions
 * @returns {{ total: number, answered: number, unanswered: number, ai: number, human: number, evidence: number, proposed: number, maker: number }}
 */
export function answersOf(u, questions) {
  const shown = questionsFor(u, questions);
  const r = { total: shown.length, answered: 0, unanswered: 0, ai: 0, human: 0, evidence: 0, proposed: 0, maker: 0 };
  const answers = (u && u.answers) || {};
  const sources = (u && u.answerSources) || {};
  for (const q of shown) {
    const v = answers[q.id];
    if (v === undefined || v === null || v === '') { r.unanswered++; continue; }
    r.answered++;
    const src = sources[q.id];
    if (src === 'ai') r.ai++;
    else if (src === 'evidence') r.evidence++;
    // The node's rule read it from a data map and nobody has decided: never counted as the operator's.
    else if (src === 'proposed') r.proposed++;
    // The app's maker answered it in the app's data map.
    else if (src === 'maker') r.maker++;
    else r.human++;
  }
  return r;
}

/** The same counts across the whole register, plus how many entries and questions there are. */
export function answerStats(usecases, questions) {
  const s = { entries: (usecases || []).length, questions: questions.length, answered: 0, unanswered: 0, ai: 0, human: 0, evidence: 0, proposed: 0, maker: 0 };
  for (const u of usecases || []) {
    const a = answersOf(u, questions);
    s.answered += a.answered; s.unanswered += a.unanswered;
    s.ai += a.ai; s.human += a.human; s.evidence += a.evidence; s.proposed += a.proposed; s.maker += a.maker;
  }
  return s;
}

/**
 * How many entries sit in each class, the biggest count first and CLASS_ORDER breaking a tie.
 *
 * @returns {Array<{cls: string, n: number}>}
 */
export function classCounts(usecases) {
  const counts = new Map();
  for (const u of usecases || []) {
    const c = classOf(u);
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  return [...counts].map(([cls, n]) => ({ cls, n }))
    .sort((a, b) => b.n - a.n || CLASS_ORDER.indexOf(a.cls) - CLASS_ORDER.indexOf(b.cls));
}

/** The register in reading order: the entries nobody has finished first, the rest as stored. */
export function orderUsecases(usecases) {
  const list = usecases || [];
  const open = list.filter(u => classOf(u) === 'unclassified');
  return [...open, ...list.filter(u => classOf(u) !== 'unclassified')];
}

/**
 * The rows a class chip and the search field leave visible.
 *
 * @param {object[]} usecases
 * @param {string} cls — a class id, or 'all'
 * @param {string} query — matched against the title, id, purpose, models and apps, case-insensitively
 */
export function filterUsecases(usecases, cls, query) {
  const q = String(query || '').trim().toLowerCase();
  return (usecases || []).filter(u => (cls === 'all' || classOf(u) === cls)
    && (!q || [u.title, u.id, u.purpose, ...(u.models || []), ...(u.apps || [])]
      .some(x => String(x || '').toLowerCase().includes(q))));
}

/**
 * What a question's answers imply, as chips: `yes → limited`, or for a choice with several
 * options landing in one class, `choice → high`. A question that implies nothing returns [].
 *
 * @param {{ type?: string, implies?: Record<string, string> }} q
 * @returns {Array<{ answer: 'yes'|'no'|'choice', cls: string }>}
 */
export function impliesSummary(q) {
  const implies = (q && q.implies) || {};
  const entries = Object.entries(implies);
  if (entries.length === 0) return [];
  if (q.type === 'boolean') {
    return entries.map(([a, cls]) => ({ answer: a === 'true' ? 'yes' : 'no', cls: String(cls) }));
  }
  const classes = [...new Set(entries.map(([, cls]) => String(cls)))];
  return classes.map(cls => ({ answer: 'choice', cls }));
}

/** The first two models and how many more: `grok-4.3, stealth/ox-alpha +3`. */
export function modelsShort(models) {
  const list = (models || []).filter(Boolean);
  if (list.length === 0) return '';
  const head = list.slice(0, 2).join(', ');
  return list.length > 2 ? `${head} +${list.length - 2}` : head;
}
