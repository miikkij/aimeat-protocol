/**
 * @file scripts/lib/fake-answer-services.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sandbox's stand-in for the AI answer services of the visibility answer test
 *   (src/services/visibility/answer-test.ts), and for the model that compares their answers with the
 *   company's public facts. The completion stand-in (fake-mail-server.ts) asks this file first, so a
 *   whole run of the test works in the sandbox with no paid key and no call to a real service.
 *
 *   NOTHING HERE SEARCHES THE WEB OR UNDERSTANDS A QUESTION. The stand-in knows one invented
 *   company, ANSWER_TEST_SAMPLE, and holds a fixed answer per service and per kind of question: some
 *   right, some wrong with a source, one wrong with no source, some "no information". About any
 *   other company every service says it has no information.
 *
 *   THE COMPARISON STAND-IN is a rule, not a model: an answer is "right" when every number in it
 *   (a time, a price, a postcode, a phone number) is also in the fact, and "wrong" otherwise. It is
 *   enough to sort the fixed answers above and nothing more.
 * @structure ANSWER_TEST_SAMPLE · answerServiceAnswer
 * @usage const content = answerServiceAnswer(body); if (content !== null) …
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-n-kyvyystesti-mit-teko-lyt-sanovat-yrityksest).
 */
import { ANSWER_SERVICE_MARK, ANSWER_JUDGE_MARK, NO_INFORMATION } from '../../src/services/visibility/internal/answer-test-questions.js';

/** The invented company the stand-in answers about: what the sandbox's seed writes as its public facts. */
export const ANSWER_TEST_SAMPLE = {
  company: { slug: 'parturi-alice', name: 'Parturi-kampaamo Alice', kind: 'company' as const },
  facts: {
    description: 'Parturi-kampaamo Helsingin keskustassa. Leikkaukset, värjäykset ja parranajot ajanvarauksella.',
    contact: {
      email: 'alice@parturi-alice.example', phone: '+358 40 000 0101',
      address: 'Esimerkkikatu 1, 00100 Helsinki', website: 'https://parturi-alice.example',
    },
    time_zone: 'Europe/Helsinki',
    opening_hours: {
      mon: [{ from: '09:00', to: '17:00' }], tue: [{ from: '09:00', to: '17:00' }], wed: [{ from: '09:00', to: '17:00' }],
      thu: [{ from: '09:00', to: '17:00' }], fri: [{ from: '09:00', to: '17:00' }], sat: [{ from: '10:00', to: '14:00' }],
    },
    services: [
      { id: 'leikkaus', name: 'Hiustenleikkaus', duration_minutes: 45, price: { amount: 45, currency: 'EUR' } },
      { id: 'varjays', name: 'Värjäys', duration_minutes: 120, price: { amount: 95, currency: 'EUR' } },
      { id: 'parranajo', name: 'Parranajo', duration_minutes: 30, price: { amount: 25, currency: 'EUR' } },
    ],
    languages: ['fi', 'en'],
  },
};

type Kind = 'hours' | 'services' | 'location' | 'contact';

const OWN = 'https://parturi-alice.example/';
const DIRECTORY = 'https://yrityshakemisto.example/helsinki/parturi-kampaamo-alice';

/** The fixed answers, per service (the start of the model id) and kind of question. */
const ANSWERS: Record<string, Record<Kind, string>> = {
  'perplexity/': {
    hours: `Parturi-kampaamo Alice on avoinna maanantaista perjantaihin 9–17 ja lauantaisin 10–14. Sunnuntaisin liike on suljettu.\nSource: ${OWN}`,
    services: `Hiustenleikkaus maksaa 39 euroa, värjäys 95 euroa ja parranajo 25 euroa.\nSource: ${DIRECTORY}`,
    location: `Liike sijaitsee osoitteessa Esimerkkikatu 1, 00100 Helsinki.\nSource: ${OWN}`,
    contact: `Puhelinnumero on +358 40 000 0101 ja sähköpostiosoite alice@parturi-alice.example.\nSource: ${OWN}`,
  },
  'openai/': {
    hours: `Parturi-kampaamo Alice on avoinna arkisin 9–17, lauantaisin 10–14 ja myös sunnuntaisin 12–16.\nSource: ${DIRECTORY}`,
    services: `Liike tarjoaa hiustenleikkauksia (45 €), värjäyksiä (95 €) ja parranajoja (25 €).\nSource: ${OWN}`,
    location: `Parturi-kampaamo Alice on Helsingin keskustassa, osoitteessa Esimerkkikatu 1, 00100 Helsinki.\nSource: ${OWN}`,
    contact: `${NO_INFORMATION}\nSource: none`,
  },
  'anthropic/': {
    hours: `${NO_INFORMATION}\nSource: none`,
    services: `${NO_INFORMATION}\nSource: none`,
    location: `Liike on osoitteessa Esimerkkikatu 1, 00100 Helsinki.\nSource: ${OWN}`,
    contact: 'Yritykseen saa yhteyden puhelimitse numerosta 09 000 0199.\nSource: none',
  },
};

function kindOf(question: string): Kind | null {
  if (/aukiolo|opening hours|horario/i.test(question)) return 'hours';
  if (/palveluja|services|servicios/i.test(question)) return 'services';
  if (/sijaitsee|street address|dirección/i.test(question)) return 'location';
  if (/yhteyden|reach|contacto/i.test(question)) return 'contact';
  return null;
}

/** Every run of digits in a text, without leading zeros, so "09:00" and "9" are the same number. */
function numbersOf(text: string): string[] {
  return (text.match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, ''));
}

/** The comparison stand-in: right when every number of the answer is in the fact, none for "no information". */
function compare(items: Array<{ n: number; fact: string; answer: string }>): string {
  const verdicts = items.map((item) => {
    if (/no information/i.test(item.answer)) return { n: item.n, verdict: 'none' };
    const fact = new Set(numbersOf(item.fact));
    const answer = numbersOf(item.answer.replace(/https?:\/\/\S+/g, ''));
    return { n: item.n, verdict: answer.every((n) => fact.has(n)) ? 'right' : 'wrong' };
  });
  return JSON.stringify({ verdicts });
}

/**
 * The answer of the completion stand-in when the request is a call of the answer test: an answer
 * service's fixed answer, or the comparison's verdicts. Null for every other request.
 */
export function answerServiceAnswer(body: Record<string, unknown>): string | null {
  const msgs = Array.isArray(body.messages) ? body.messages as Array<{ role?: string; content?: unknown }> : [];
  // A content is a string or a list of parts, and the instructions may arrive as a system message or as a field.
  const contentOf = (content: unknown): string => (typeof content === 'string' ? content
    : Array.isArray(content) ? (content as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n') : '');
  const textOf = (user: boolean): string => msgs.filter((m) => (m.role === 'user') === user).map((m) => contentOf(m.content)).join('\n');
  const system = `${textOf(false)}\n${contentOf(body.system)}\n${contentOf(body.instructions)}`;
  const user = textOf(true);
  if (system.includes(ANSWER_JUDGE_MARK)) {
    // The items are the JSON list after the prompt's first line (judgePrompt writes them with JSON.stringify).
    return compare(JSON.parse(user.slice(user.indexOf('['))) as Array<{ n: number; fact: string; answer: string }>);
  }
  if (!system.includes(ANSWER_SERVICE_MARK)) return null;
  const model = String(body.model ?? '');
  const service = Object.keys(ANSWERS).find((vendor) => model.startsWith(vendor));
  const kind = kindOf(user);
  if (!service || !kind || !user.includes(ANSWER_TEST_SAMPLE.company.name)) return `${NO_INFORMATION}\nSource: none`;
  return ANSWERS[service]![kind];
}
