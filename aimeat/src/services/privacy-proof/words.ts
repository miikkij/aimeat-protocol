/**
 * @file src/services/privacy-proof/words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The privacy proof as sentences (NextGen 2026-12 feature 2): the one function that
 *   turns the facts (./facts.ts) or a signed proof's payload (./proof.ts) into the document a person
 *   reads, in English, Finnish or Spanish.
 *
 *   ONE PLACE FOR THE SENTENCES. Every sentence is a locale string under `privacyProof.doc.` in
 *   locales/en.json, fi.json and es.json, and this function is the only reader of them. The public
 *   page (/v1/attestation-open), the preview on the Data wallet and the MCP tool's answer all show
 *   the document this function made, so a correction to a sentence is one edit of the locales. A
 *   lawyer reads those strings before the first customer gets a proof (ruling
 *   decision-tietosuojatodisteen-ja-ai-act-tilan-tekstit-lukee-juristi-en).
 *
 *   WHAT THE SENTENCES MAY SAY. What was, where, in which period. Never that something is
 *   guaranteed, complies or is safe, and nothing about a later time. A sentence about a count is
 *   written as "name: number", so it reads right for 0, 1 and many in all three languages.
 *
 *   A sentence is left out when its fact is absent (no file store of one's own, no agent that
 *   reported a call), and the sections keep their order.
 * @structure ProofDocument · proofDocument
 * @usage const doc = proofDocument(payload, { locale: 'fi', signature: { verified: true, url } });
 * @version-history
 *   v1.1.0 — 2026-12-26 — The confidential section says from when classification has been on, when that is
 *     later than the figures' first day (security review portion 72, F-03084b4f5b).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { createT, type Locale } from '../../i18n.js';
import { formatForPerson, type DisplayPrefs } from '../display-prefs.js';
import type { CallRegion, FilePlace, PrivacyFacts } from './facts.js';

export interface ProofDocument {
  locale: Locale;
  title: string;
  subtitle: string;
  /** The name and the period, as "label: value" lines. */
  head: string[];
  sections: Array<{ id: 'about' | 'storage' | 'calls' | 'confidential' | 'cover' | 'signature'; title: string; lines: string[]; state?: 'valid' | 'invalid' | 'unsigned'; state_label?: string }>;
}

/** How each language of the document writes a date: the day before the month in all three. */
const DATE_REGION: Record<Locale, string> = { en: 'en-GB', fi: 'fi-FI', es: 'es-ES' };
const REGIONS: readonly CallRegion[] = ['eu', 'us', 'any', 'local', 'none'];

/** The document of a set of facts. With `signature` it is a signed proof's; without, a preview. */
export function proofDocument(
  facts: PrivacyFacts & { in_name_of?: string; made_at?: string },
  opts: { locale: Locale; signature?: { verified: boolean; url: string } },
): ProofDocument {
  const t = createT(opts.locale);
  const fill = (key: string, vars: Record<string, string | number> = {}): string =>
    t(`privacyProof.doc.${key}`).replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
  // A count is written in digits with no grouping, the same in every language. A day and a time are
  // written the way the document's language writes them, on the UTC clock the period is counted in
  // (services/display-prefs.ts formatForPerson, which says UTC after a clock time).
  const n = (v: number) => String(v);
  const reader: DisplayPrefs = { locale: opts.locale, region: DATE_REGION[opts.locale], timezone: null };
  const dateStyle = opts.locale === 'fi' ? 'short' as const : 'long' as const;
  const day = (iso: string) => formatForPerson(reader, iso.length === 10 ? `${iso}T00:00:00.000Z` : iso, { dateStyle });
  const time = (iso: string) => formatForPerson(reader, iso, { dateStyle, timeStyle: 'short' });

  const where = (p: FilePlace): string => {
    if (p.kind === 'azure') return fill('place.azure');
    if (p.host) return fill('place.s3host', { host: p.host });
    return p.region ? fill('place.s3aws', { region: p.region }) : fill('place.s3');
  };

  const head = [
    ...(facts.in_name_of ? [fill('head.name', { name: facts.in_name_of })] : []),
    fill('head.period', { from: day(facts.period.from), to: day(facts.period.to) }),
  ];

  const about = [fill('about.text', { server: facts.server }), ...(facts.in_name_of ? [fill('about.name')] : [])];

  const s = facts.storage;
  const storage = [
    fill('storage.records'),
    s.hosting_name && s.hosting_location ? fill('storage.hosting', { hosting: s.hosting_name, location: s.hosting_location })
      : s.hosting_name ? fill('storage.hostingNoLocation', { hosting: s.hosting_name })
        : s.hosting_location ? fill('storage.locationOnly', { location: s.hosting_location })
          : fill('storage.hostingNone'),
    ...facts.files.map(p => (p.place === 'database' ? fill('files.database', { n: n(p.files) })
      : fill(p.place === 'own-store' ? 'files.ownStore' : 'files.nodeStore', { where: where(p), n: n(p.files) }))),
    fill('storage.count', { date: day(facts.as_of), records: n(s.records), files: n(s.files) }),
  ];

  const c = facts.calls;
  const used = REGIONS.filter(r => c.by_region[r] > 0);
  const calls = c.total === 0 ? [fill('calls.none')] : [
    fill('calls.total', { n: n(c.total) }),
    ...c.by_service.map(row => fill('calls.row', {
      service: row.model_maker ? `${row.service} (${row.model_maker})` : row.service, n: n(row.calls), region: fill(`region.${row.region}`),
    })),
    fill('calls.regions', Object.fromEntries(REGIONS.map(r => [r, n(c.by_region[r])]))),
    ...used.filter(r => r !== 'us').map(r => fill(`calls.${r}Means`)),
    ...(c.by_region.eu + c.by_region.us + c.by_region.any > 0 ? [fill('calls.openrouter')] : []),
  ];
  if (c.reported_by_agents > 0) calls.push(fill('calls.agents', { n: n(c.reported_by_agents) }));

  const r = facts.recording;
  // The count covers no day before the classification was on, so a later start than the figures' first
  // day is said. A proof signed before the fact was kept has no `classification_since` and says nothing.
  const partly = c.classification_on && c.classification_since && c.classification_since > `${r.covers_from}T00:00:00.000Z` ? c.classification_since : null;
  const confidential = [
    fill('conf.count', { label: c.confidential_label[opts.locale], n: n(c.confidential_outside) }),
    ...(c.classification_on ? [] : [fill('conf.off', { date: day(facts.as_of) })]),
    ...(partly ? [fill('conf.since', { date: day(partly) })] : []),
    fill('conf.scope'),
  ];

  const made = facts.made_at ?? facts.as_of;
  const cover = [
    ...(r.region_since && r.region_since > facts.period.from ? [fill('cover.since', { date: day(r.region_since) })] : []),
    ...(r.covers_from > facts.period.from ? [fill('cover.kept', { days: n(r.kept_days), from: day(r.covers_from), to: day(facts.period.to) })] : []),
    ...(facts.period.to === made.slice(0, 10) ? [fill('cover.today', { time: time(made) })] : []),
    fill('cover.past'),
  ];

  const sig = opts.signature;
  const signature = !sig ? { state: 'unsigned' as const, lines: [fill('sig.unsigned')] }
    : sig.verified ? { state: 'valid' as const, lines: [fill('sig.valid', { date: time(made) }), fill('sig.how', { url: sig.url })] }
      : { state: 'invalid' as const, lines: [fill('sig.invalid'), fill('sig.how', { url: sig.url })] };

  return {
    locale: opts.locale,
    title: fill('title'),
    subtitle: fill('subtitle'),
    head,
    sections: [
      { id: 'about', title: fill('about.title'), lines: about },
      { id: 'storage', title: fill('storage.title'), lines: storage },
      { id: 'calls', title: fill('calls.title'), lines: calls },
      { id: 'confidential', title: fill('conf.title'), lines: confidential },
      { id: 'cover', title: fill('cover.title'), lines: cover },
      { id: 'signature', title: fill('sig.title'), lines: signature.lines, state: signature.state, state_label: fill(`sig.state.${signature.state}`) },
    ],
  };
}
