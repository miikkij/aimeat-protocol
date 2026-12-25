/**
 * @file living/decide-words.js
 * @description Every string the decide node says to a person, composed in each language the
 *   library is offered in. The questions to the model are the record's and stay English; these are
 *   the words AROUND them: where the node is, why it did not ask, and what a person is asked to do
 *   when the answer was not sure enough to move the machine.
 * @structure DECIDE_WORDS · sayDecide(key, langs, values)
 * @usage  import { sayDecide } from './decide-words.js';
 * @version-history
 *   v0.8.7 — 2026-12-23 — Spanish, English for a language the table does not carry (the first
 *     language in the table, Finnish, answered before), and the approved vocabulary.
 *   v0.8.0 — 2026-09-19 — Initial (living 0.8.0).
 */
import { pickLang } from './i18n.js';

export const DECIDE_WORDS = {
  fi: {
    'status.': 'Ei vielä kysytty',
    'status.asking': 'Kysyy päätösmallilta',
    'status.moved': 'Tila vaihtui',
    'status.stayed': 'Tila pysyi ennallaan',
    'status.person': 'Odottaa ihmisen päätöstä',
    'status.decided': 'Arvioitu',
    'status.unavailable': 'Päätösmalli ei ole käytettävissä',
    'status.failed': 'Kysymys epäonnistui',
    'noLib': 'Tämä sivu ei lataa päätösmallin kirjastoa (aimeat-decide.js), joten mitään ei kysytty.',
    'unavailable': 'Päätösmalli ei ole käytettävissä tällä tilillä, joten mitään ei kysytty.',
    'notAllowed': 'Et ole antanut tälle asiakirjalle lupaa käyttää päätösmalliasi, joten mitään ei kysytty.',
    'allow': 'Anna lupa',
    'reviewRefused': 'Valintasi on voimassa, mutta sitä ei kirjattu päätöksen arvioksi. Päätös odottaa vielä arviotasi.',
    'reviewOpen': 'Avaa päätökset',
    'proposal': 'Malli ehdottaa siirtoa {event}, mutta varmuus {conf} jää alle kynnyksen {t}. Sinä päätät.',
    'proposalNone': 'Malli ei löytänyt sopivaa siirtoa tarpeeksi varmasti. Sinä päätät.',
    'byHand': 'Päätösmalli ei vastannut. Valitse seuraava siirto itse.',
    'confirm': 'Hyväksy {event}',
    'keep': 'Pidä tila',
    'gates': 'Päätettävä asia',
    'thresholds': 'Kynnykset',
    'step': 'Siirto {event}',
    'removedNone': 'Henkilötietoja ei löytynyt, joten tekstistä ei poistettu mitään ennen lähetystä.',
    'removedLead': 'Poistettiin tekstistä ennen lähetystä: ',
    'removedTail': '. Ruudulla viesti näkyy sellaisena kuin kirjoitit sen.',
    'kind.person.1': 'nimi', 'kind.person.n': 'nimeä',
    'kind.email.1': 'sähköpostiosoite', 'kind.email.n': 'sähköpostiosoitetta',
    'kind.phone.1': 'puhelinnumero', 'kind.phone.n': 'puhelinnumeroa',
    'kind.hetu.1': 'henkilötunnus', 'kind.hetu.n': 'henkilötunnusta',
    'kind.iban.1': 'tilinumero', 'kind.iban.n': 'tilinumeroa',
    'kind.address.1': 'katuosoite', 'kind.address.n': 'katuosoitetta',
  },
  en: {
    'status.': 'Nothing asked yet',
    'status.asking': 'Asking the decision model',
    'status.moved': 'State changed',
    'status.stayed': 'The state stayed',
    'status.person': 'Waiting for a person',
    'status.decided': 'Judged',
    'status.unavailable': 'The decision model is not available',
    'status.failed': 'The question failed',
    'noLib': 'This page does not load the decision model library (aimeat-decide.js), so nothing was asked.',
    'unavailable': 'The decision model is not available on this account, so nothing was asked.',
    'notAllowed': 'You have not allowed this document to use your decision model, so nothing was asked.',
    'allow': 'Give permission',
    'reviewRefused': 'Your choice holds, but it was not recorded as a review of the decision. The decision still waits for your review.',
    'reviewOpen': 'Open the decisions',
    'proposal': 'The model proposes {event}, but its confidence {conf} is under the threshold {t}. You decide.',
    'proposalNone': 'The model found no step it was sure enough about. You decide.',
    'byHand': 'The decision model did not answer. Choose the next step yourself.',
    'confirm': 'Accept {event}',
    'keep': 'Keep the state',
    'gates': 'Decides',
    'thresholds': 'Thresholds',
    'step': 'Step {event}',
    'removedNone': 'No personal data was found, so nothing was taken out of the text before sending.',
    'removedLead': 'Taken out of the text before sending: ',
    'removedTail': '. The screen shows the message as you wrote it.',
    'kind.person.1': 'name', 'kind.person.n': 'names',
    'kind.email.1': 'e-mail address', 'kind.email.n': 'e-mail addresses',
    'kind.phone.1': 'phone number', 'kind.phone.n': 'phone numbers',
    'kind.hetu.1': 'identity code', 'kind.hetu.n': 'identity codes',
    'kind.iban.1': 'account number', 'kind.iban.n': 'account numbers',
    'kind.address.1': 'street address', 'kind.address.n': 'street addresses',
  },
  es: {
    'status.': 'Todavía no se ha preguntado nada',
    'status.asking': 'Preguntando al modelo de decisión',
    'status.moved': 'El estado cambió',
    'status.stayed': 'El estado no cambió',
    'status.person': 'Espera la decisión de una persona',
    'status.decided': 'Evaluado',
    'status.unavailable': 'El modelo de decisión no está disponible',
    'status.failed': 'La pregunta falló',
    'noLib': 'Esta página no carga la biblioteca del modelo de decisión (aimeat-decide.js), así que no se preguntó nada.',
    'unavailable': 'El modelo de decisión no está disponible en esta cuenta, así que no se preguntó nada.',
    'notAllowed': 'No has permitido que este documento use tu modelo de decisión, así que no se preguntó nada.',
    'allow': 'Dar permiso',
    'reviewRefused': 'Tu elección es válida, pero no se registró como revisión de la decisión. La decisión todavía espera tu revisión.',
    'reviewOpen': 'Abrir las decisiones',
    'proposal': 'El modelo propone {event}, pero su confianza {conf} está por debajo del umbral {t}. Tú decides.',
    'proposalNone': 'El modelo no encontró ningún paso con suficiente confianza. Tú decides.',
    'byHand': 'El modelo de decisión no respondió. Elige tú el siguiente paso.',
    'confirm': 'Aceptar {event}',
    'keep': 'Mantener el estado',
    'gates': 'Asunto por decidir',
    'thresholds': 'Umbrales',
    'step': 'Paso {event}',
    'removedNone': 'No se encontraron datos personales, así que no se quitó nada del texto antes de enviarlo.',
    'removedLead': 'Se quitó del texto antes de enviarlo: ',
    'removedTail': '. En la pantalla, el mensaje aparece tal como lo escribiste.',
    'kind.person.1': 'nombre', 'kind.person.n': 'nombres',
    'kind.email.1': 'dirección de correo', 'kind.email.n': 'direcciones de correo',
    'kind.phone.1': 'número de teléfono', 'kind.phone.n': 'números de teléfono',
    'kind.hetu.1': 'número de identidad', 'kind.hetu.n': 'números de identidad',
    'kind.iban.1': 'número de cuenta', 'kind.iban.n': 'números de cuenta',
    'kind.address.1': 'dirección postal', 'kind.address.n': 'direcciones postales',
  },
};

/**
 * One string in the language in force, with its `{holes}` filled. English answers when the table
 * carries none of the languages asked for.
 * @param {string} key @param {string[]} langs @param {Record<string, any>} [values]
 * @returns {string}
 */
export function sayDecide(key, langs, values) {
  const map = {};
  for (const lang of Object.keys(DECIDE_WORDS)) {
    if (DECIDE_WORDS[lang][key] != null) map[lang] = DECIDE_WORDS[lang][key];
  }
  const got = pickLang(map, (langs || []).concat('en'));
  const text = got ? String(got.text) : String(key);
  return text.replace(/\{([A-Za-z0-9_]+)\}/g, function (whole, name) {
    const v = values ? values[name] : undefined;
    return v == null ? whole : String(v);
  });
}
