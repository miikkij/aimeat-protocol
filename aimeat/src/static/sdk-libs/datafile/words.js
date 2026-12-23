/**
 * @file datafile/words.js
 * @description The words of aimeat-datafile in English, Finnish and Spanish: what a person reads
 *   when a file does not open, a row is wrong, or the preview asks them to check before saving.
 *   The language is the page's (_core/lang.js pageLang: the platform language when the page
 *   declares its languages, then the browser's), so a Finnish page says it in Finnish.
 * @structure WORDS · say(key, vars, lang?) · langOf(lang?)
 * @usage import { say } from './words.js';  say('required', { row: 4, column: 'email' })
 * @version-history
 *   2026-12-23 — The approved vocabulary: "aplicación" in Spanish.
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import { pageLang } from '../_core/lang.js';

/** @type {Record<string, Record<string, string>>} */
export const WORDS = {
  en: {
    empty: 'The file is empty.',
    tooBig: 'The file is {size}, and the limit is {limit}.',
    unknownKind: 'Open a JSON or CSV file.',
    notJson: 'The file is not valid JSON: {reason}',
    notRows: 'The file holds no table rows.',
    wrongApp: 'This file was saved by {found}, not by {app}.',
    newerVersion: 'This file is from a newer version ({found}) than this app reads ({version}).',
    missingColumn: 'The file has no column {column}.',
    fieldCount: 'Row {row} has {found} fields, and the header row has {expected}.',
    required: 'Row {row}: {column} is empty.',
    number: 'Row {row}: {column} is not a number ({value}).',
    integer: 'Row {row}: {column} is not a whole number ({value}).',
    date: 'Row {row}: {column} is not a date ({value}). Write it as 2026-12-31 or 31.12.2026.',
    boolean: 'Row {row}: {column} is not yes or no ({value}).',
    check: 'Row {row}: {message}',
    title: 'Check before saving',
    summary: '{rows} rows and {columns} columns from {name}',
    shown: 'The first {n} rows are shown.',
    problems: 'Fix these first:',
    more: 'and {n} more',
    save: 'Save',
    saveGood: 'Save the {n} rows without problems',
    cancel: 'Cancel',
    saving: 'Saving…',
    saved: 'Saved.',
    failed: 'Saving failed: {reason}',
    row: 'Row',
  },
  fi: {
    empty: 'Tiedosto on tyhjä.',
    tooBig: 'Tiedosto on {size}, ja raja on {limit}.',
    unknownKind: 'Avaa JSON- tai CSV-tiedosto.',
    notJson: 'Tiedosto ei ole kelvollista JSONia: {reason}',
    notRows: 'Tiedostossa ei ole taulukon rivejä.',
    wrongApp: 'Tämän tiedoston on tallentanut {found}, ei {app}.',
    newerVersion: 'Tiedosto on uudemmasta versiosta ({found}) kuin tämä sovellus lukee ({version}).',
    missingColumn: 'Tiedostossa ei ole saraketta {column}.',
    fieldCount: 'Rivillä {row} on {found} kenttää, ja otsikkorivillä on {expected}.',
    required: 'Rivi {row}: {column} puuttuu.',
    number: 'Rivi {row}: {column} ei ole luku ({value}).',
    integer: 'Rivi {row}: {column} ei ole kokonaisluku ({value}).',
    date: 'Rivi {row}: {column} ei ole päivämäärä ({value}). Kirjoita se muodossa 2026-12-31 tai 31.12.2026.',
    boolean: 'Rivi {row}: {column} ei ole kyllä tai ei ({value}).',
    check: 'Rivi {row}: {message}',
    title: 'Tarkista ennen tallennusta',
    summary: '{rows} riviä ja {columns} saraketta tiedostosta {name}',
    shown: 'Näytetään ensimmäiset {n} riviä.',
    problems: 'Korjaa nämä ensin:',
    more: 'ja {n} muuta',
    save: 'Tallenna',
    saveGood: 'Tallenna {n} kunnossa olevaa riviä',
    cancel: 'Peruuta',
    saving: 'Tallennetaan…',
    saved: 'Tallennettu.',
    failed: 'Tallennus epäonnistui: {reason}',
    row: 'Rivi',
  },
  es: {
    empty: 'El archivo está vacío.',
    tooBig: 'El archivo ocupa {size}, y el límite es {limit}.',
    unknownKind: 'Abre un archivo JSON o CSV.',
    notJson: 'El archivo no es JSON válido: {reason}',
    notRows: 'El archivo no tiene filas de tabla.',
    wrongApp: 'Este archivo lo guardó {found}, no {app}.',
    newerVersion: 'Este archivo es de una versión más reciente ({found}) que la que lee esta aplicación ({version}).',
    missingColumn: 'El archivo no tiene la columna {column}.',
    fieldCount: 'La fila {row} tiene {found} campos, y la fila de cabecera tiene {expected}.',
    required: 'Fila {row}: falta {column}.',
    number: 'Fila {row}: {column} no es un número ({value}).',
    integer: 'Fila {row}: {column} no es un número entero ({value}).',
    date: 'Fila {row}: {column} no es una fecha ({value}). Escríbela como 2026-12-31 o 31.12.2026.',
    boolean: 'Fila {row}: {column} no es sí o no ({value}).',
    check: 'Fila {row}: {message}',
    title: 'Revisa antes de guardar',
    summary: '{rows} filas y {columns} columnas de {name}',
    shown: 'Se muestran las primeras {n} filas.',
    problems: 'Corrige esto primero:',
    more: 'y {n} más',
    save: 'Guardar',
    saveGood: 'Guardar las {n} filas sin problemas',
    cancel: 'Cancelar',
    saving: 'Guardando…',
    saved: 'Guardado.',
    failed: 'No se pudo guardar: {reason}',
    row: 'Fila',
  },
};

/**
 * The language the words are said in: the one asked, else the page's, when this library has it;
 * English otherwise.
 * @param {string} [lang]
 * @returns {'en'|'fi'|'es'}
 */
export function langOf(lang) {
  const wanted = String(lang || pageLang() || 'en').slice(0, 2).toLowerCase();
  return wanted === 'fi' || wanted === 'es' ? wanted : 'en';
}

/** The size units per language: Finnish writes kt and Mt, and a decimal comma. */
const UNITS = { en: ['kB', 'MB', '.'], fi: ['kt', 'Mt', ','], es: ['kB', 'MB', ','] };

/**
 * A file size as a person reads it: whole kilobytes under a megabyte, else megabytes to one decimal.
 * @param {number} bytes
 * @param {string} [lang]
 * @returns {string}
 */
export function sizeText(bytes, lang) {
  const [kb, mb, mark] = UNITS[langOf(lang)];
  if (bytes < 1024 * 1024) return Math.max(1, Math.ceil(bytes / 1024)) + ' ' + kb;
  return String(Math.round(bytes / 104857.6) / 10).replace('.', mark) + ' ' + mb;
}

/**
 * One sentence in the reader's language, with {name} places filled.
 * @param {string} key
 * @param {Record<string, unknown>} [vars]
 * @param {string} [lang]
 * @returns {string}
 */
export function say(key, vars, lang) {
  const text = WORDS[langOf(lang)][key] || WORDS.en[key] || key;
  return text.replace(/\{(\w+)\}/g, (_m, name) => (vars && vars[name] != null ? String(vars[name]) : ''));
}
