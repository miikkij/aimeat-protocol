/**
 * @file markdown/memory-words.js
 * @description The words of a live memory block (an aimeat-memory fence) in the three languages:
 *   its loading, empty and refused states and its refresh button. Pure data and one lookup.
 * @structure WORDS (en, fi, es) · memoryWords(lang)
 * @usage import { memoryWords } from './memory-words.js';  memoryWords(pageLang()).loading;
 * @version-history
 *   v1.1.0 — 2026-12-25 — waiting: a block that loads only on the refresh button (security review portion 57).
 *   v1.0.0 — 2026-12-23 — Initial: the English words moved here from index.js, with Finnish and Spanish.
 */

/** @type {Record<string, Record<string, string>>} */
const WORDS = {
  en: {
    loading: 'Loading…',
    waiting: 'Not loaded yet. Press Refresh to load it.',
    refresh: 'Refresh',
    signIn: 'Sign in to view this data',
    notFound: 'Memory key not found',
    noPermission: 'You do not have permission to read this memory key',
    noKey: 'The block has no memory key',
    failed: 'Loading failed',
    empty: '(empty)',
    moreRows: 'more rows',
  },
  fi: {
    loading: 'Ladataan…',
    waiting: 'Ei vielä ladattu. Lataa painamalla Päivitä.',
    refresh: 'Päivitä',
    signIn: 'Kirjaudu sisään, niin näet tiedot',
    notFound: 'Muistiavainta ei löydy',
    noPermission: 'Sinulla ei ole oikeutta lukea tätä muistiavainta',
    noKey: 'Osiosta puuttuu muistiavain',
    failed: 'Lataus epäonnistui',
    empty: '(tyhjä)',
    moreRows: 'riviä lisää',
  },
  es: {
    loading: 'Cargando…',
    waiting: 'Aún no se ha cargado. Presiona Actualizar para cargarlo.',
    refresh: 'Actualizar',
    signIn: 'Inicia sesión para ver estos datos',
    notFound: 'No se encontró la clave de memoria',
    noPermission: 'No tienes permiso para leer esta clave de memoria',
    noKey: 'Al bloque le falta la clave de memoria',
    failed: 'No se pudo cargar',
    empty: '(vacío)',
    moreRows: 'filas más',
  },
};

/**
 * The words in one language, English for a language the table does not carry.
 * @param {string} [lang]
 * @returns {Record<string, string>}
 */
export function memoryWords(lang) {
  return WORDS[String(lang || '')] || WORDS.en;
}
