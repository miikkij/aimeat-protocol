/**
 * @file src/services/data-map-record/app-signals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's own statements say about its place in the compliance documents: does it
 *   use AI, does it keep personal data, which regulated data domain that data falls in, and which
 *   area of the EU AI Act's Annex III an AI use of it lands in.
 *
 *   WHY IT EXISTS. On orgnode.example TaskGrid kept colleagues' competence ratings, sent them to a
 *   model to propose who works on what, and said so in its data map, row by row. The AI Act register
 *   draft never listed it (it took an app only when the publish check had found a disclosure gap),
 *   the records of processing named no domain, and the high-risk question stayed empty. Every fact
 *   was on the node; nothing read them together. This file is the one place that does, and the
 *   register draft, the records-of-processing draft and the report all ask it.
 *
 *   STATED, OR PROPOSED, AND ALWAYS SAID WHICH. A domain the map's row states is `evidence`. When a
 *   personal row states none, the words in the map are matched against each domain's vocabulary and
 *   the match comes back as `proposed`, with the rows and the words it rests on, so a person sees
 *   why and decides. A proposal is never stored as an answer by this file; the caller marks its
 *   source, and a person saving the draft saves it with that mark.
 *
 *   PURE. No storage and no model: the same map and posture always give the same answer, which is
 *   what lets an auditor reproduce it.
 *
 *   THE SENTENCES ARE ENGLISH, AND STORED. A document in another language prints them through
 *   aiEvidenceInLanguage(), and the admin pages through evidenceText() (compliance-tab.print.js). Both
 *   match the sentences written here, so a changed sentence changes both.
 * @structure DOMAIN_WORDS · ANNEX3_BY_DOMAIN · AppAiSignals · appAiSignals() · aiEvidenceInLanguage()
 * @usage const s = appAiSignals(map, app.manifest?.aiPosture);
 * @version-history
 *   v1.1.1 — 2026-12-24 — The words about the whole app are matched once and not once per row, up to a
 *     limit the answer names (F-0a4967408f); a domain is looked up as an entry of the table
 *     (F-aae18d10f1); a row is read by services/data-map-record/map-read.ts, so `personalData: true` is a yes
 *     here as in the records of processing (coherence C2; security review portion 52).
 *   v1.1.0 — 2026-12-23 — aiEvidenceInLanguage(): a balancing test prints the AI use in its own language.
 *   v1.0.3 — 2026-11-05 — Moved unchanged from src/services/compliance-app-signals.ts to src/services/data-map-record/app-signals.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.0.2 — 2026-10-29 — "candidates" alone and "fingerprint" alone no longer read as employment or
 *     biometric data: on aimeat.io's maps they were a comic's image candidates and a game save's
 *     fingerprint, and four games read as high-risk candidates.
 *   v1.0.1 — 2026-10-28 — A map that only keeps AI-made content is not an AI use: live on
 *     orgnode.example it listed two apps that call no model.
 *   v1.0.0 — 2026-10-28 — Initial.
 */
import type { DataMap } from './data-map-types.js';
import { familyOf, heldRows, leavesOf, personalMarkOf, textOf } from './map-read.js';
import type { AppAiPosture } from '../app-record/ai-posture-types.js';

/**
 * One domain's vocabulary as a pattern. A term ending in `*` is a stem and takes any letters after
 * it, so a Finnish stem ("rekry*") reaches its inflections. The edges are Unicode letters, not `\b`,
 * which treats ä and ö as non-letters and so lost "henkilöstöä".
 */
const vocabulary = (terms: string[]): RegExp => new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${terms.map(t => (t.endsWith('*') ? `${t.slice(0, -1)}\\p{L}*` : t)).join('|')})(?![\\p{L}\\p{N}])`, 'iu');

/**
 * The words that put a personal row in a domain, in English and Finnish. Narrow on purpose: a
 * proposal that fires on every app is one nobody reads, so "medical device" does not make health
 * data and "user" does not make employment data.
 */
export const DOMAIN_WORDS: ReadonlyArray<{ domain: string; words: RegExp }> = [
  { domain: 'employment', words: vocabulary(['cvs?', 'resumes?', 'curriculum vitae', 'recruit*', 'hiring', 'job candidates?', 'candidate (?:profiles?|cvs?|pipeline)', 'applicants?', 'job applications?', 'employees?', 'employment', 'staffing', 'personnel', 'human resources', 'hr', 'payroll', 'salar(?:y|ies)', 'competenc*', 'skill (?:matrix|entries|levels?|ratings?)', 'resourcing', 'allocation', 'consultants?', 'work history', 'performance reviews?', 'appraisals?', 'työntekij*', 'henkilöstö*', 'rekry*', 'palkka*', 'palkan', 'osaamis*', 'työhistori*', 'työsuhte*', 'hakij*', 'resursoin*']) },
  { domain: 'health', words: vocabulary(['patients?', 'diagnos*', 'medical records?', 'health data', 'health records?', 'symptoms?', 'medications?', 'potila*', 'terveystie*', 'diagnoos*', 'lääkity*', 'oire*']) },
  { domain: 'children', words: vocabulary(['child(?:ren)?', 'minors?', 'pupils?', 'under 1[3-8]', 'lapsi', 'lapse*', 'lasten', 'oppila*', 'alaikäi*']) },
  { domain: 'biometric-genetic', words: vocabulary(['biometric*', 'fingerprint (?:scans?|images?|templates?|readers?)', 'face recognition', 'facial recognition', 'face templates?', 'genetic*', 'dna', 'biometri*', 'sormenjälj*', 'kasvojentunnist*', 'geneetti*']) },
  { domain: 'criminal', words: vocabulary(['criminal records?', 'convictions?', 'offen[cs]es?', 'rikosrekister*', 'rikostuomi*']) },
  { domain: 'special-category', words: vocabulary(['ethnic*', 'religio*', 'political opinions?', 'trade unions?', 'sexual orientation', 'ammattiliit*', 'uskon*', 'etnis*']) },
  { domain: 'payment-financial', words: vocabulary(['card numbers?', 'credit cards?', 'iban', 'bank accounts?', 'luottokort*', 'tilinumer*']) },
];

/**
 * The Annex III area a domain points to when an app uses AI on it, as the questionnaire's
 * `q-annex3-area` option values. Only the domains whose mere presence with AI makes the area a fair
 * question: employment data handled by AI is Annex III point 4 territory, biometric data point 1.
 * Children's or health data says nothing about the area by itself.
 */
export const ANNEX3_BY_DOMAIN: Readonly<Record<string, string>> = {
  employment: 'employment',
  'biometric-genetic': 'biometrics',
};

export interface DomainFinding {
  domain: string;
  /** `evidence`: a row states it. `proposed`: the map's words match it and no row states one. */
  source: 'evidence' | 'proposed';
  /** The rows (key families) it rests on. */
  rows: string[];
  /** For a proposal, the words that matched. Empty for a stated domain. */
  words: string[];
}

export interface AppAiSignals {
  /** The app uses a model, by its own statement or its declared permission. */
  usesAi: boolean;
  /** Each statement that says so, in words a person can check against the app. */
  aiEvidence: string[];
  /** The map has at least one row with personal data. */
  personal: boolean;
  /** The map sends something to an AI service while it keeps personal data. */
  personalToAi: boolean;
  /** The personal rows that state no domain and match none either: someone has to say. */
  personalRowsWithoutDomain: string[];
  domains: DomainFinding[];
  /**
   * The proposed Annex III area, when the app uses AI on a domain that points to one. `reason` is
   * the English sentence; `basis` is the same facts as data, so a page can say it in its reader's
   * language.
   */
  annex3: { area: string; domain: string; reason: string; basis: DomainFinding } | null;
  /** The map is longer than what is matched (MATCHED_TEXT_MAX, MATCHED_ROWS_MAX), so a domain its later words name may be missing here. */
  partlyRead?: true;
}

/**
 * How much of one text and how many personal rows are matched against the vocabularies. A map says what
 * a family holds in a line and what the app is for in a few sentences, so both limits are far above a
 * map a person or an agent writes. What is past them is not matched, and the answer says so
 * (`partlyRead`): one very large map must not hold up a report that reads every app (security review
 * portion 52, F-0a4967408f).
 */
export const MATCHED_TEXT_MAX = 20_000;
export const MATCHED_ROWS_MAX = 1_000;

const DOMAIN_MATCHERS = DOMAIN_WORDS.map(({ domain, words }) => ({ domain, words: new RegExp(words.source, `${words.flags}g`) }));

/** Each domain's words in a text: every distinct match, lower-cased, in the order found. */
function domainWordsIn(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { domain, words } of DOMAIN_MATCHERS) {
    const hit = [...new Set([...text.matchAll(words)].map(m => m[0].toLowerCase()))];
    if (hit.length) out.set(domain, hit);
  }
  return out;
}

const AI_RECIPIENT = vocabulary(['ai', 'models?', 'llm', 'language model', 'tekoäly*', 'kielimalli*']);

/**
 * Read one app. `map` is its data map or null; `posture` is what its publish check recorded
 * (`manifest.aiPosture`). Either may be missing, and the answer says only what they say.
 */
export function appAiSignals(map: DataMap | null, posture?: Partial<AppAiPosture> | null): AppAiSignals {
  const aiEvidence: string[] = [];
  if (posture?.usesAi) aiEvidence.push('the app asks for permission to use AI (ai:use)');
  if (posture?.generates?.length) aiEvidence.push(`the app declares it generates ${posture.generates.join(', ')}`);
  const held = heldRows(map);
  if (map && Array.isArray(map.machinery) && map.machinery.includes('ai-generation')) aiEvidence.push('the data map lists ai-generation in its machinery');
  const toAi = leavesOf(map).filter(l => AI_RECIPIENT.test(l.to.slice(0, MATCHED_TEXT_MAX)));
  if (toAi.length) aiEvidence.push(`the data map sends ${toAi.length === 1 ? 'one thing' : `${toAi.length} things`} to an AI service`);
  // Kept AI-made content is evidence only beside a model call. Alone it is a picture an AI drew once
  // or text a person's own agent wrote in from outside: content to label (Article 50), not an AI
  // system this app runs. Counted alone, it put deckapp and Reviewlog in the register.
  const aiRows = held.filter(r => r.kind === 'ai-generated').map(familyOf);
  if (aiRows.length && aiEvidence.length) aiEvidence.push(`the data map keeps AI-generated data (${aiRows.join(', ')})`);

  const personalRows = held.filter(r => personalMarkOf(r) === 'yes');
  let partlyRead = false;
  const cut = (text: string): string => {
    if (text.length > MATCHED_TEXT_MAX) partlyRead = true;
    return text.slice(0, MATCHED_TEXT_MAX);
  };
  const found = new Map<string, { domain: string; source: DomainFinding['source']; rows: Set<string>; words: Set<string> }>();
  const add = (domain: string, source: DomainFinding['source'], row: string, words: string[]) => {
    const key = `${source}:${domain}`;
    const f = found.get(key) ?? { domain, source, rows: new Set<string>(), words: new Set<string>() };
    f.rows.add(row);
    for (const w of words) f.words.add(w);
    found.set(key, f);
  };
  const withoutDomain: string[] = [];
  // What the map says of the whole app stands for every row, so it is matched once.
  let ofApp: Map<string, string[]> | undefined;
  let matchedRows = 0;
  for (const r of personalRows) {
    if (Array.isArray(r.domains)) {
      for (const d of r.domains) if (typeof d === 'string') add(d, 'evidence', familyOf(r), []);
      continue;
    }
    ofApp ??= domainWordsIn(cut(`${textOf(map?.what)} ${textOf(map?.usedFor)}`));
    if (++matchedRows > MATCHED_ROWS_MAX) partlyRead = true;
    const ofRow = matchedRows > MATCHED_ROWS_MAX ? new Map<string, string[]>()
      : domainWordsIn(cut(`${familyOf(r)} ${textOf(r.holds)} ${textOf(r.isA)}`));
    for (const { domain } of DOMAIN_WORDS) {
      const hit = [...(ofRow.get(domain) ?? []), ...(ofApp.get(domain) ?? [])];
      if (hit.length) add(domain, 'proposed', familyOf(r), hit);
    }
    if (!ofRow.size && !ofApp.size) withoutDomain.push(familyOf(r));
  }
  // A stated domain wins over the same domain proposed from another row: one entry, as evidence.
  const domains: DomainFinding[] = [...found.values()].filter(f => f.source === 'evidence' || !found.has(`evidence:${f.domain}`))
    .map(f => ({ domain: f.domain, source: f.source, rows: [...f.rows], words: [...f.words] }));

  const usesAi = aiEvidence.length > 0;
  let annex3: AppAiSignals['annex3'] = null;
  if (usesAi) {
    const hit = domains.find(d => Object.hasOwn(ANNEX3_BY_DOMAIN, d.domain));
    if (hit) {
      const how = hit.source === 'evidence'
        ? `the data map states ${hit.domain} data in ${hit.rows.join(', ')}`
        : `the data map's ${hit.rows.join(', ')} read as ${hit.domain} data (${hit.words.slice(0, 6).join(', ')})`;
      annex3 = { area: ANNEX3_BY_DOMAIN[hit.domain], domain: hit.domain, reason: `${how}, and ${aiEvidence[0]}.`, basis: hit };
    }
  }

  return {
    usesAi, aiEvidence,
    personal: personalRows.length > 0,
    personalToAi: personalRows.length > 0 && toAi.length > 0,
    personalRowsWithoutDomain: withoutDomain,
    domains, annex3,
    ...(partlyRead ? { partlyRead: true as const } : {}),
  };
}

/** The evidence sentences in Finnish and Spanish, in the words the admin pages use for them. */
const EVIDENCE: Record<'fi' | 'es', { asks: string; machinery: string; generates: string; sendsOne: string; sends: string; keeps: string; media: Record<string, string> }> = {
  fi: {
    asks: 'sovellus pyytää luvan käyttää tekoälyä',
    machinery: 'datakartan mukaan sovellus tuottaa sisältöä tekoälyllä',
    generates: 'sovellus kertoo tuottavansa: {what}',
    sendsOne: 'datakartan mukaan sovellus lähettää yhden asian tekoälypalveluun',
    sends: 'datakartan mukaan sovellus lähettää {what} asiaa tekoälypalveluun',
    keeps: 'datakartan mukaan sovellus säilyttää tekoälyn tekemää sisältöä ({what})',
    media: { text: 'tekstiä', image: 'kuvia', audio: 'ääntä', video: 'videota' },
  },
  es: {
    asks: 'la aplicación pide permiso para usar IA',
    machinery: 'según el mapa de datos, la aplicación genera contenido con IA',
    generates: 'la aplicación declara que genera: {what}',
    sendsOne: 'según el mapa de datos, la aplicación envía una cosa a un servicio de IA',
    sends: 'según el mapa de datos, la aplicación envía {what} cosas a un servicio de IA',
    keeps: 'según el mapa de datos, la aplicación guarda contenido hecho con IA ({what})',
    media: { text: 'texto', image: 'imágenes', audio: 'audio', video: 'video' },
  },
};

/** One `aiEvidence` sentence in the language of a document. A sentence this file did not write stays as it is. */
export function aiEvidenceInLanguage(sentence: string, lang: 'en' | 'fi' | 'es'): string {
  if (lang === 'en') return sentence;
  const w = EVIDENCE[lang];
  const fill = (text: string, what: string): string => text.replace('{what}', () => what);
  if (sentence === 'the app asks for permission to use AI (ai:use)') return w.asks;
  if (sentence === 'the data map lists ai-generation in its machinery') return w.machinery;
  const generates = /^the app declares it generates (.+)$/.exec(sentence);
  if (generates) return fill(w.generates, generates[1]!.split(', ').map(m => (Object.hasOwn(w.media, m) ? w.media[m]! : m)).join(', '));
  const sends = /^the data map sends (?:one thing|(\d+) things) to an AI service$/.exec(sentence);
  if (sends) return sends[1] ? fill(w.sends, sends[1]) : w.sendsOne;
  const keeps = /^the data map keeps AI-generated data \((.+)\)$/.exec(sentence);
  return keeps ? fill(w.keeps, keeps[1]!) : sentence;
}
