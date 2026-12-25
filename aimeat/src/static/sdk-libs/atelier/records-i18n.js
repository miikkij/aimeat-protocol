/**
 * @file atelier/records-i18n.js
 * @description The words of the records component in the kit's three languages. Each language is
 *   written in that language. A host overrides any key by defining it under the `records.` prefix in
 *   i18n.use().
 * @structure STRINGS (en/fi/es) · tr(key, vars) — host override first, then this dictionary ·
 *   actionFault(name, id, e) — what a row or a card says when its action did not go through
 * @usage
 *   import { tr } from './records-i18n.js';
 *   tr('late', { n: 3 });
 * @version-history
 *   v0.81.0 — 2026-12-25 — A save that never reached the node stands alone too.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-rivikomponentti).
 */
import { i18n, t as kitWord } from './i18n.js';
import { refusal } from './members-shared.js';

/** What the data model says in the page's language: a rule of the app, a record another device removed, a lost connection. */
const MODEL_REFUSALS = new Set(['INVALID_RECORD', 'RECORD_GONE', 'RECORD_CHANGED', 'OFFLINE']);

const STRINGS = {
  en: {
    'today': 'Today',
    'tomorrow': 'Tomorrow',
    'left': 'days left',
    'late.one': 'day late',
    'late': 'days late',
    'starts': 'starts',
    'noEnd': 'No end date',
    'undo': 'Undo',
    'undone': 'Undone: {title}',
    'cancel': 'Cancel',
    'done': 'Done',
    'ask': '{label}?',
    'failed': 'The action failed: {why}',
    'failedPlain': 'The action failed. Try again.',
    'col.mark': 'Status',
    'col.title': 'Name',
    'col.person': 'Person',
    'col.when': 'Date',
    'col.state': 'State',
    'col.acts': 'Actions',
  },
  fi: {
    'today': 'Tänään',
    'tomorrow': 'Huomenna',
    'left': 'päivää jäljellä',
    'late.one': 'päivä myöhässä',
    'late': 'päivää myöhässä',
    'starts': 'alkaa',
    'noEnd': 'Ei loppupäivää',
    'undo': 'Kumoa',
    'undone': 'Kumottu: {title}',
    'cancel': 'Peruuta',
    'done': 'Tehty',
    'ask': '{label}?',
    'failed': 'Toiminto epäonnistui: {why}',
    'failedPlain': 'Toiminto epäonnistui. Yritä uudelleen.',
    'col.mark': 'Tilanne',
    'col.title': 'Nimi',
    'col.person': 'Henkilö',
    'col.when': 'Päivä',
    'col.state': 'Tila',
    'col.acts': 'Toiminnot',
  },
  es: {
    'today': 'Hoy',
    'tomorrow': 'Mañana',
    'left': 'días restantes',
    'late.one': 'día de retraso',
    'late': 'días de retraso',
    'starts': 'empieza',
    'noEnd': 'Sin fecha final',
    'undo': 'Deshacer',
    'undone': 'Deshecho: {title}',
    'cancel': 'Cancelar',
    'done': 'Hecho',
    'ask': '¿{label}?',
    'failed': 'La acción falló: {why}',
    'failedPlain': 'La acción falló. Inténtalo de nuevo.',
    'col.mark': 'Situación',
    'col.title': 'Nombre',
    'col.person': 'Persona',
    'col.when': 'Fecha',
    'col.state': 'Estado',
    'col.acts': 'Acciones',
  },
};

/**
 * One word of the component, in the page's language, English when that language lacks the key.
 * @param {string} key
 * @param {Record<string, any>} [vars]
 * @returns {string}
 */
export function tr(key, vars) {
  const hosted = kitWord('records.' + key, vars);
  if (hosted !== 'records.' + key) return hosted;
  const table = /** @type {Record<string, string>} */ (
    STRINGS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || STRINGS.en);
  const text = table[key] || /** @type {Record<string, string>} */ (STRINGS.en)[key] || '';
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, function (whole, name) {
    return vars[name] == null ? whole : String(vars[name]);
  });
}

/**
 * What a person reads when an action did not go through. A refusal of the data model is the app's own
 * sentence, so it stands alone and is no fault for the console; anything else is named as a failure.
 * @param {string} component @param {string} id The action's id. @param {any} e
 * @returns {string}
 */
export function actionFault(component, id, e) {
  if (e && MODEL_REFUSALS.has(e.code) && e.message) return e.message;
  console.error('[atelier] ' + component + ': the action "' + id + '" failed', e);
  const why = refusal(e) || (e && typeof e.message === 'string' ? e.message : '');
  return why ? tr('failed', { why: why }) : tr('failedPlain');
}
