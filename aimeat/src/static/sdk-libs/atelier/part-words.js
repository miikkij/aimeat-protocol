/**
 * @file atelier/part-words.js
 * @description The few built-in words of the media, motion, schedule and 3D parts in the kit's three
 *   languages: accessible names, the default weekdays and the states of a 3D view. They are kept
 *   beside the dictionary (i18n.js) because each belongs to one part, and a part whose spec takes the
 *   text still prefers the app's own.
 * @structure WORDS (en, fi, es) · partWords()
 * @usage import { partWords } from './part-words.js';  partWords().picture;
 * @version-history
 *   2026-12-23 — Initial: words that were English literals in the parts.
 */
import { i18n } from './i18n.js';

const WORDS = {
  en: {
    contents: 'Contents', media: 'Media', picture: 'Picture',
    cards: 'Cards', swipeLeft: 'Swipe left', swipeRight: 'Swipe right',
    weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    noView3d: '3D view unavailable',
    noLibrary3d: 'The 3D library could not be loaded.',
    noBrowser3d: 'This browser cannot show 3D.',
    noModel3d: 'The model could not be loaded from its address.',
  },
  fi: {
    contents: 'Sisällys', media: 'Kuvat ja videot', picture: 'Kuva',
    cards: 'Kortit', swipeLeft: 'Pyyhkäise vasemmalle', swipeRight: 'Pyyhkäise oikealle',
    weekdays: ['ma', 'ti', 'ke', 'to', 'pe'],
    noView3d: '3D-näkymä ei ole käytettävissä',
    noLibrary3d: '3D-kirjaston lataus epäonnistui.',
    noBrowser3d: 'Tämä selain ei pysty näyttämään 3D-kuvaa.',
    noModel3d: 'Mallin lataus osoitteesta epäonnistui.',
  },
  es: {
    contents: 'Contenido', media: 'Imágenes y videos', picture: 'Imagen',
    cards: 'Tarjetas', swipeLeft: 'Desliza a la izquierda', swipeRight: 'Desliza a la derecha',
    weekdays: ['lun', 'mar', 'mié', 'jue', 'vie'],
    noView3d: 'La vista 3D no está disponible',
    noLibrary3d: 'No se pudo cargar la biblioteca 3D.',
    noBrowser3d: 'Este navegador no puede mostrar 3D.',
    noModel3d: 'No se pudo cargar el modelo desde su dirección.',
  },
};

/**
 * The words in the kit's current language, English for a language the table does not carry.
 * @returns {typeof WORDS.en}
 */
export function partWords() {
  const lang = /** @type {keyof typeof WORDS} */ (i18n.lang());
  return WORDS[lang] || WORDS.en;
}
