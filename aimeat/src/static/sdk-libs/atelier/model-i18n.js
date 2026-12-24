/**
 * @file atelier/model-i18n.js
 * @description The words of the parts that draw an app's data model (records and form with `from`,
 *   detail) in the kit's three languages. A host overrides any key under the `model.` prefix in
 *   i18n.use().
 * @structure STRINGS (en/fi/es) · tb(key, vars) — host override first, then this dictionary
 * @usage
 *   import { tb } from './model-i18n.js';
 *   tb('add', { what: 'Loan' });
 * @version-history
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { i18n, t as kitWord } from './i18n.js';

const STRINGS = {
  en: {
    'add': 'Add',
    'addTitle': 'Add: {what}',
    'edit': 'Edit',
    'editTitle': 'Edit: {what}',
    'remove': 'Delete',
    'removeAsk': 'Delete {title}?',
    'removed': 'Deleted',
    'open': 'Open',
    'signedOut': 'Sign in to see your data.',
    'unset': 'No workspace chosen yet',
    'unsetHint': 'Choose where the app keeps its shared data.',
    'gone': 'This record is no longer here.',
    'none': 'Not chosen',
    'listHint': 'One on each line.',
    'personHint': 'Name or account name',
    'picture': 'Choose a picture',
    'pictureChange': 'Change the picture',
    'pictureRemove': 'Remove the picture',
    'pictureBusy': 'Saving the picture…',
    'pictureFailed': 'The picture was not saved: {why}',
    'daysFirst': 'Choose the first day.',
    'daysOne': '{day}. Choose the last day if you need more days.',
    'daysSpan': '{from} – {to}, {n} days',
    'daysTaken': 'taken',
    'daysClear': 'Clear',
  },
  fi: {
    'add': 'Lisää',
    'addTitle': 'Lisää: {what}',
    'edit': 'Muokkaa',
    'editTitle': 'Muokkaa: {what}',
    'remove': 'Poista',
    'removeAsk': 'Poistetaanko {title}?',
    'removed': 'Poistettu',
    'open': 'Avaa',
    'signedOut': 'Kirjaudu sisään, niin näet tietosi.',
    'unset': 'Työtilaa ei ole vielä valittu',
    'unsetHint': 'Valitse, mihin sovellus tallentaa yhteiset tiedot.',
    'gone': 'Tätä tietoa ei enää ole.',
    'none': 'Ei valittu',
    'listHint': 'Kirjoita jokainen omalle rivilleen.',
    'personHint': 'Nimi tai käyttäjätunnus',
    'picture': 'Valitse kuva',
    'pictureChange': 'Vaihda kuva',
    'pictureRemove': 'Poista kuva',
    'pictureBusy': 'Kuvaa tallennetaan…',
    'pictureFailed': 'Kuvaa ei tallennettu: {why}',
    'daysFirst': 'Valitse ensimmäinen päivä.',
    'daysOne': '{day}. Valitse viimeinen päivä, jos tarvitset useamman päivän.',
    'daysSpan': '{from} – {to}, {n} päivää',
    'daysTaken': 'varattu',
    'daysClear': 'Tyhjennä',
  },
  es: {
    'add': 'Agregar',
    'addTitle': 'Agregar: {what}',
    'edit': 'Editar',
    'editTitle': 'Editar: {what}',
    'remove': 'Eliminar',
    'removeAsk': '¿Eliminar {title}?',
    'removed': 'Eliminado',
    'open': 'Abrir',
    'signedOut': 'Inicia sesión para ver tus datos.',
    'unset': 'Todavía no hay un espacio de trabajo elegido',
    'unsetHint': 'Elige dónde guarda la aplicación los datos compartidos.',
    'gone': 'Este registro ya no está.',
    'none': 'Sin elegir',
    'listHint': 'Uno en cada línea.',
    'personHint': 'Nombre o cuenta',
    'picture': 'Elige una imagen',
    'pictureChange': 'Cambiar la imagen',
    'pictureRemove': 'Quitar la imagen',
    'pictureBusy': 'Guardando la imagen…',
    'pictureFailed': 'La imagen no se guardó: {why}',
    'daysFirst': 'Elige el primer día.',
    'daysOne': '{day}. Elige el último día si necesitas más días.',
    'daysSpan': '{from} – {to}, {n} días',
    'daysTaken': 'ocupado',
    'daysClear': 'Borrar',
  },
};

/** @param {string} key @param {Record<string, string|number>} [vars] @returns {string} */
export function tb(key, vars) {
  const hosted = kitWord('model.' + key, vars);
  if (hosted !== 'model.' + key) return hosted;
  const table = /** @type {Record<string, string>} */ (STRINGS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || STRINGS.en);
  const text = table[key] || /** @type {Record<string, string>} */ (STRINGS.en)[key] || '';
  return vars ? text.replace(/\{(\w+)\}/g, function (whole, name) { return vars[name] == null ? whole : String(vars[name]); }) : text;
}
