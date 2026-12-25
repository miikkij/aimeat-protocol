/**
 * @file atelier/line-items-i18n.js
 * @description The words of the rows inside one record (line-items.js) in the kit's three languages. A host
 *   overrides any key under the `lines.` prefix in i18n.use().
 * @structure STRINGS (en/fi/es) · tl(key, vars) — host override first, then this dictionary
 * @usage import { tl } from './line-items-i18n.js'; tl('row', { n: 2 });
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { i18n, t as kitWord } from './i18n.js';

const STRINGS = {
  en: {
    'rows': 'Rows',
    'no': 'No.',
    'row': 'Row {n}',
    'acts': 'Move or remove',
    'add': 'Add a row',
    'product': 'What to add',
    'own': 'A row of your own',
    'pickOwn': 'Leave this empty to add a row of your own.',
    'up': 'Move row {n} up',
    'down': 'Move row {n} down',
    'remove': 'Remove row {n}',
    'removed': 'Row removed',
    'undo': 'Undo',
    'none': 'No rows yet.',
    'unsaved': 'The changes are not saved yet.',
    'save': 'Save',
    'reset': 'Undo the changes',
    'wasReset': 'The changes were undone',
    'saved': 'Saved.',
    'changed': 'The stored rows have changed. Your own changes are still here and not saved.',
    'showStored': 'Show the stored rows',
    'aside': 'You have unsaved changes to these rows. They come back when the rows can be edited again.',
    'number': 'Write a number, for example {example}.',
    'choose': 'Not chosen',
    'yes': 'Yes',
    'noWord': 'No',
    'failed': 'The rows were not saved. Try again.',
  },
  fi: {
    'rows': 'Rivit',
    'no': 'Nro',
    'row': 'Rivi {n}',
    'acts': 'Siirrä tai poista',
    'add': 'Lisää rivi',
    'product': 'Mitä lisätään',
    'own': 'Oma rivi',
    'pickOwn': 'Jätä tyhjäksi, jos haluat lisätä oman rivin.',
    'up': 'Siirrä riviä {n} ylöspäin',
    'down': 'Siirrä riviä {n} alaspäin',
    'remove': 'Poista rivi {n}',
    'removed': 'Rivi poistettu',
    'undo': 'Kumoa',
    'none': 'Ei vielä rivejä.',
    'unsaved': 'Muutoksia ei ole vielä tallennettu.',
    'save': 'Tallenna',
    'reset': 'Kumoa muutokset',
    'wasReset': 'Muutokset kumottu',
    'saved': 'Tallennettu.',
    'changed': 'Tallennetut rivit ovat muuttuneet. Omat muutoksesi ovat tässä, eikä niitä ole vielä tallennettu.',
    'showStored': 'Näytä tallennetut rivit',
    'aside': 'Sinulla on tallentamattomia muutoksia näihin riveihin. Ne palaavat, kun rivejä voi taas muokata.',
    'number': 'Kirjoita luku, esimerkiksi {example}.',
    'choose': 'Ei valittu',
    'yes': 'Kyllä',
    'noWord': 'Ei',
    'failed': 'Rivejä ei tallennettu. Yritä uudelleen.',
  },
  es: {
    'rows': 'Filas',
    'no': 'N.º',
    'row': 'Fila {n}',
    'acts': 'Mover o quitar',
    'add': 'Añadir una fila',
    'product': 'Qué añadir',
    'own': 'Una fila propia',
    'pickOwn': 'Déjalo vacío para añadir una fila propia.',
    'up': 'Subir la fila {n}',
    'down': 'Bajar la fila {n}',
    'remove': 'Quitar la fila {n}',
    'removed': 'Fila quitada',
    'undo': 'Deshacer',
    'none': 'Todavía no hay filas.',
    'unsaved': 'Los cambios aún no están guardados.',
    'save': 'Guardar',
    'reset': 'Deshacer los cambios',
    'wasReset': 'Cambios deshechos',
    'saved': 'Guardado.',
    'changed': 'Las filas guardadas han cambiado. Tus cambios siguen aquí y no están guardados.',
    'showStored': 'Mostrar las filas guardadas',
    'aside': 'Tienes cambios sin guardar en estas filas. Vuelven cuando las filas se puedan editar de nuevo.',
    'number': 'Escribe un número, por ejemplo {example}.',
    'choose': 'Sin elegir',
    'yes': 'Sí',
    'noWord': 'No',
    'failed': 'Las filas no se han guardado. Inténtalo de nuevo.',
  },
};

/** @param {string} key @param {Record<string, string|number>} [vars] @returns {string} */
export function tl(key, vars) {
  const hosted = kitWord('lines.' + key, vars);
  if (hosted !== 'lines.' + key) return hosted;
  const table = /** @type {Record<string, string>} */ (STRINGS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || STRINGS.en);
  const text = table[key] || /** @type {Record<string, string>} */ (STRINGS.en)[key] || '';
  return vars ? text.replace(/\{(\w+)\}/g, function (whole, name) { return vars[name] == null ? whole : String(vars[name]); }) : text;
}
