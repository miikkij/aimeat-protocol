/**
 * @file src/services/app/accessibility-statement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's accessibility statement written by the node from facts its owner (or the
 *   owner's AI) states: how far the app meets WCAG 2.2 level AA, the day it was checked and by whom,
 *   what does not work for everyone, and where to report a barrier. The node turns them into the
 *   statement's page in English, Finnish or Spanish, in the order of the EU Web Accessibility
 *   Directive's model statement (Commission Implementing Decision (EU) 2018/1523), which is also what
 *   the European Accessibility Act's service information asks for: the conformance status, the
 *   content that is not accessible, how the statement was prepared, the feedback route, and the way
 *   on when the answer does not help.
 *
 *   WHY FACTS AND NOT A PAGE. A page an owner writes by hand says whatever it says, and nothing can
 *   read from it whether the app meets the standard. From the facts a catalogue shows the status and
 *   the date to anyone choosing an app (App Catalog, the About facts), and the page reads the same
 *   for every app on the node. The facts are kept beside the page (AppLegalDoc.statement).
 *
 *   NO AUTHORITY IS NAMED. Which body supervises accessibility depends on the country of the person
 *   reading and on whether the app is a public body's, so the last section points to the authority
 *   of the reader's own country instead of naming one that may be wrong for them.
 * @structure parseStatementFacts · reportWhere · statementChrome · composeStatement
 * @usage
 *   const facts = parseStatementFacts(raw); // { facts } | { error }
 *   const markdown = composeStatement(facts, { appName, who, contactHref, today });
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-an-app-s-accessibility-statement-drafted-by-the-node-and-sho).
 */
import type { AccessibilityStatementFacts, AccessibilityConformance } from '../../storage/types/apps.js';
import { escapeHtml as esc } from '../../utils/html-escape.js';

const CONFORMANCE: readonly AccessibilityConformance[] = ['full', 'partial', 'none'];
const METHODS = ['self', 'outside'] as const;
const LANGUAGES = ['en', 'fi', 'es'] as const;
const LIMITATION_MAX = 40;
const LIMITATION_CHARS = 600;
const CONTACT_MAX = 320;

/** A contact is an email address or an absolute https address. */
function contactHref(contact: string): string | null {
  if (/^[^\s@<>()[\]]+@[^\s@<>()[\]]+\.[^\s@<>()[\]]+$/.test(contact)) return `mailto:${contact}`;
  if (/^https:\/\/[^\s<>]+$/i.test(contact)) return contact;
  return null;
}

/** A valid calendar day written YYYY-MM-DD, not in the future. */
function validDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  return d.getTime() <= Date.now() + 36 * 3600 * 1000;
}

/**
 * The facts of `{ format: 'statement', conformance, checked, method, limitations, language, contact }`,
 * or the first thing wrong with them, by name. `standard` is not asked: it is WCAG 2.2 AA.
 */
export function parseStatementFacts(raw: Record<string, unknown>): { facts: AccessibilityStatementFacts } | { error: string } {
  const p = 'legal.accessibility';
  const conformance = raw.conformance;
  if (typeof conformance !== 'string' || !CONFORMANCE.includes(conformance as AccessibilityConformance)) {
    return { error: `${p}.conformance must be full, partial or none: how far the app meets WCAG 2.2 level AA` };
  }
  const checked = typeof raw.checked === 'string' ? raw.checked.trim() : '';
  if (!validDay(checked)) return { error: `${p}.checked must be the day the app was checked, YYYY-MM-DD, not in the future` };
  const method = raw.method ?? 'self';
  if (typeof method !== 'string' || !(METHODS as readonly string[]).includes(method)) {
    return { error: `${p}.method must be self (the owner or their AI checked the app) or outside (an independent assessor did)` };
  }
  const language = raw.language ?? 'en';
  if (typeof language !== 'string' || !(LANGUAGES as readonly string[]).includes(language)) {
    return { error: `${p}.language must be en, fi or es: the language the statement is written in` };
  }
  const rawList = raw.limitations ?? [];
  if (!Array.isArray(rawList) || rawList.some((x) => typeof x !== 'string')) {
    return { error: `${p}.limitations must be a list of sentences, one per thing that does not work for everyone` };
  }
  const limitations = (rawList as string[]).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (limitations.length > LIMITATION_MAX) return { error: `${p}.limitations holds at most ${LIMITATION_MAX} sentences` };
  if (limitations.some((s) => s.length > LIMITATION_CHARS)) return { error: `${p}.limitations: each sentence is at most ${LIMITATION_CHARS} characters` };
  if (conformance !== 'full' && limitations.length === 0) {
    return { error: `${p}.limitations must name what does not work when conformance is ${conformance}` };
  }
  let contact: string | undefined;
  if (raw.contact !== undefined && raw.contact !== null && raw.contact !== '') {
    if (typeof raw.contact !== 'string' || raw.contact.length > CONTACT_MAX || !contactHref(raw.contact.trim())) {
      return { error: `${p}.contact must be an email address or an absolute https address where a person reports a barrier` };
    }
    contact = raw.contact.trim();
  }
  return {
    facts: {
      conformance: conformance as AccessibilityConformance,
      standard: 'WCAG 2.2 AA',
      checked,
      method: method as AccessibilityStatementFacts['method'],
      limitations,
      language: language as AccessibilityStatementFacts['language'],
      ...(contact ? { contact } : {}),
    },
  };
}

/**
 * The owner's words as text, never as markup. markdown-lite escapes HTML itself and has no escape
 * character, so the three things it reads inline are taken apart: a backtick becomes an apostrophe,
 * an asterisk the asterisk operator (∗), and `](` a bracket and a space, which no link matches.
 */
function plain(s: string): string {
  return s.replace(/`/g, "'").replace(/\*/g, '\u2217').replace(/\]\(/g, '] (');
}

function dayText(day: string, lang: AccessibilityStatementFacts['language']): string {
  const [y, m, d] = day.split('-').map(Number);
  if (lang === 'fi') return `${d}.${m}.${y}`;
  if (lang === 'es') return `${d}/${m}/${y}`;
  return `${d} ${MONTHS_EN[m - 1]} ${y}`;
}

/** A calendar day in a statement is a fact of the page, the same for every reader, so no zone or reader's format applies. */
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

interface Words {
  intro: (app: string, who: string) => string;
  statusTitle: string;
  status: Record<AccessibilityConformance, string>;
  gapsTitle: string;
  noGaps: string;
  checkedTitle: string;
  checked: Record<AccessibilityStatementFacts['method'], (day: string) => string>;
  reportTitle: string;
  report: (where: string) => string;
  laterTitle: string;
  later: string;
}

const WORDS: Record<AccessibilityStatementFacts['language'], Words> = {
  en: {
    intro: (app, who) => `${who} wants everyone to be able to use ${app}, also with a keyboard alone, a screen reader or a large text size. This statement says how far the app meets the accessibility standard WCAG 2.2 at level AA, the level the European Accessibility Act and the EU Web Accessibility Directive refer to.`,
    statusTitle: 'How far the app meets the standard',
    status: {
      full: 'The app meets WCAG 2.2 level AA in full.',
      partial: 'The app meets WCAG 2.2 level AA in part. What does not work yet is listed below.',
      none: 'The app does not yet meet WCAG 2.2 level AA. What does not work is listed below.',
    },
    gapsTitle: 'What does not work for everyone yet',
    noGaps: 'We know of no barriers. If you find one, tell us as below.',
    checkedTitle: 'How the app was checked',
    checked: {
      self: (day) => `The app's owner checked the app on ${day} (a self-assessment).`,
      outside: (day) => `An independent assessor checked the app on ${day}.`,
    },
    reportTitle: 'Tell us about a barrier',
    report: (where) => `If you cannot use a part of the app, tell us: ${where}. Say which part it was and what happened. You can also ask for the content in another form.`,
    laterTitle: 'If our answer does not help',
    later: 'You can turn to the authority that supervises accessibility in your country.',
  },
  fi: {
    intro: (app, who) => `${who} haluaa, että kaikki voivat käyttää sovellusta ${app}, myös pelkällä näppäimistöllä, ruudunlukijalla tai suurella tekstikoolla. Tämä seloste kertoo, miten hyvin sovellus täyttää saavutettavuusstandardin WCAG 2.2 AA-tason. Tähän tasoon viittaavat EU:n esteettömyysdirektiivi ja saavutettavuusdirektiivi.`,
    statusTitle: 'Miten hyvin sovellus täyttää vaatimukset',
    status: {
      full: 'Sovellus täyttää WCAG 2.2:n AA-tason vaatimukset kokonaan.',
      partial: 'Sovellus täyttää WCAG 2.2:n AA-tason vaatimukset osittain. Puutteet ovat alla.',
      none: 'Sovellus ei vielä täytä WCAG 2.2:n AA-tason vaatimuksia. Puutteet ovat alla.',
    },
    gapsTitle: 'Mikä ei vielä toimi kaikille',
    noGaps: 'Emme tiedä puutteista. Jos löydät puutteen, kerro siitä alla olevalla tavalla.',
    checkedTitle: 'Miten sovellus tarkistettiin',
    checked: {
      self: (day) => `Sovelluksen omistaja tarkisti sovelluksen itse ${day} (itsearviointi).`,
      outside: (day) => `Ulkopuolinen arvioija tarkisti sovelluksen ${day}.`,
    },
    reportTitle: 'Kerro meille saavutettavuuspuutteesta',
    report: (where) => `Jos et pysty käyttämään jotakin sovelluksen osaa, kerro siitä: ${where}. Kerro, mitä osaa asia koskee ja mitä tapahtui. Voit myös pyytää sisältöä toisessa muodossa.`,
    laterTitle: 'Jos vastauksemme ei auta',
    later: 'Voit kääntyä oman maasi saavutettavuutta valvovan viranomaisen puoleen.',
  },
  es: {
    intro: (app, who) => `${who} quiere que todas las personas puedan usar ${app}, también solo con el teclado, con un lector de pantalla o con el texto ampliado. Esta declaración indica en qué medida la aplicación cumple el estándar de accesibilidad WCAG 2.2 en el nivel AA, el nivel al que remiten el Acta Europea de Accesibilidad y la Directiva europea de accesibilidad web.`,
    statusTitle: 'En qué medida la aplicación cumple el estándar',
    status: {
      full: 'La aplicación cumple por completo el nivel AA de las WCAG 2.2.',
      partial: 'La aplicación cumple en parte el nivel AA de las WCAG 2.2. Lo que todavía no funciona se indica más abajo.',
      none: 'La aplicación todavía no cumple el nivel AA de las WCAG 2.2. Lo que no funciona se indica más abajo.',
    },
    gapsTitle: 'Lo que todavía no funciona para todas las personas',
    noGaps: 'No conocemos ninguna barrera. Si encuentras una, avísanos como se indica abajo.',
    checkedTitle: 'Cómo se revisó la aplicación',
    checked: {
      self: (day) => `El propietario de la aplicación la revisó el ${day} (autoevaluación).`,
      outside: (day) => `Un evaluador independiente revisó la aplicación el ${day}.`,
    },
    reportTitle: 'Avísanos de una barrera',
    report: (where) => `Si no puedes usar alguna parte de la aplicación, avísanos: ${where}. Indica qué parte era y qué pasó. También puedes pedir el contenido en otro formato.`,
    laterTitle: 'Si nuestra respuesta no te ayuda',
    later: 'Puedes dirigirte a la autoridad que supervisa la accesibilidad en tu país.',
  },
};

export interface StatementContext {
  /** The app's display name. */
  appName: string;
  /** Who answers for the app: the organism's name, or the owner's. */
  who: string;
  /** The app's support page, when it has one and the facts name no contact. */
  supportHref?: string;
}

/** Where to report a barrier, as a markdown link, or null when neither a contact nor a support page exists. */
export function reportWhere(facts: AccessibilityStatementFacts, ctx: Pick<StatementContext, 'supportHref'>): string | null {
  if (facts.contact) {
    const href = contactHref(facts.contact);
    return href ? `[${plain(facts.contact)}](${href})` : null;
  }
  if (ctx.supportHref) return `[${plain(ctx.supportHref.replace(/^https:\/\//, ''))}](${ctx.supportHref})`;
  return null;
}

/**
 * The frame of the statement's page in the statement's own language (services/app/legal.ts
 * legalPageHtml): a Finnish statement in an English frame would be two languages on one page.
 * `meta` and `footer` are HTML, escaped here.
 */
export function statementChrome(
  lang: AccessibilityStatementFacts['language'],
  c: { appName: string; who: string; person: string; organism?: string; updated: string; baseUrl: string },
): { lang: string; title: string; meta: string; footer: string } {
  const base = c.baseUrl.replace(/\/$/, '');
  const host = esc(base.replace(/^https?:\/\//, ''));
  const server = `<a href="${esc(base)}/">${host}</a>`;
  const terms = (word: string) => `<a href="${esc(base)}/v1/terms">${word}</a>`;
  const privacy = (word: string) => `<a href="${esc(base)}/v1/privacy">${word}</a>`;
  const day = dayText(c.updated, lang);
  const [who, app, person, org] = [esc(c.who), esc(c.appName), esc(c.person), c.organism ? esc(c.organism) : ''];
  if (lang === 'fi') {
    return {
      lang, title: 'Saavutettavuusseloste',
      meta: `Sovelluksen ”${app}” selosteen on julkaissut ${who}. Päivitetty ${esc(day)}.`,
      footer: (org
        ? `Tämän sivun on kirjoittanut ja julkaissut ${org}, organisaatio, jolle sovellus kuuluu. Se vastaa sovelluksesta ja tämän sivun sisällöstä. Sovelluksen yhteyshenkilö on ${person}.`
        : `Tämän sivun on kirjoittanut ja julkaissut sovelluksen omistaja ${who}, joka vastaa sovelluksesta ja tämän sivun sisällöstä.`)
        + ` AIMEAT-palvelimella, jolla sovellus toimii (${server}), on omat ${terms('käyttöehdot')} ja ${privacy('tietosuojaseloste')}. Ne koskevat palvelinta, eivät tätä sovellusta.`,
    };
  }
  if (lang === 'es') {
    return {
      lang, title: 'Declaración de accesibilidad',
      meta: `Publicada por ${who} para la aplicación «${app}». Actualizada el ${esc(day)}.`,
      footer: (org
        ? `Esta página la escribió y publicó ${org}, la organización a la que pertenece la aplicación, que responde de la aplicación y de lo que dice esta página. Su contacto para la aplicación es ${person}.`
        : `Esta página la escribió y publicó el propietario de la aplicación, ${who}, que responde de la aplicación y de lo que dice esta página.`)
        + ` El servidor AIMEAT donde funciona, ${server}, tiene sus propios ${terms('términos')} y su propio ${privacy('aviso de privacidad')}, que cubren ese servidor y no esta aplicación.`,
    };
  }
  return {
    lang, title: 'Accessibility statement',
    meta: `Published by ${who} for the app "${app}". Updated ${esc(day)}.`,
    footer: (org
      ? `This page is written and published by ${org}, the organisation the app belongs to, which answers for the app and for what this page says. Its contact for the app is ${person}.`
      : `This page is written and published by the app's owner, ${who}, who answers for the app and for what this page says.`)
      + ` The AIMEAT server it runs on, ${server}, has its own ${terms('terms')} and ${privacy('privacy notice')}, which cover that server and not this app.`,
  };
}

/** The statement's page, as markdown in the facts' language. */
export function composeStatement(facts: AccessibilityStatementFacts, ctx: StatementContext): string {
  const w = WORDS[facts.language];
  const where = reportWhere(facts, ctx) ?? plain(ctx.who);
  const gaps = facts.limitations.length ? facts.limitations.map((s) => `- ${plain(s)}`).join('\n') : w.noGaps;
  return [
    w.intro(plain(ctx.appName), plain(ctx.who)),
    `## ${w.statusTitle}`,
    w.status[facts.conformance],
    `## ${w.gapsTitle}`,
    gaps,
    `## ${w.checkedTitle}`,
    w.checked[facts.method](dayText(facts.checked, facts.language)),
    `## ${w.reportTitle}`,
    w.report(where),
    `## ${w.laterTitle}`,
    w.later,
  ].join('\n\n') + '\n';
}
