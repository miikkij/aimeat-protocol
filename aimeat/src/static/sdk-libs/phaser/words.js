/**
 * @file phaser/words.js
 * @description The built-in words of the game kit's page controls and trophy views in the three
 *   languages, chosen by the page's language. A spec that names a label still wins.
 * @structure WORDS (en, fi, es) · gameWords()
 * @usage import { gameWords } from './words.js';  gameWords().fullscreen;
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: words that were English literals in boot, controls and achievements.
 */
import { pageLang } from '../_core/lang.js';

/** @type {Record<string, Record<string, string>>} */
const WORDS = {
  en: {
    fullscreen: 'Full screen', exitFullscreen: 'Leave full screen',
    stick: 'Movement stick', jump: 'Jump', act: 'Act',
    trophyUnlocked: 'Trophy unlocked', trophies: 'Trophies', close: 'Close', unlocked: 'Unlocked',
  },
  fi: {
    fullscreen: 'Koko näyttö', exitFullscreen: 'Poistu koko näytöstä',
    stick: 'Ohjaussauva', jump: 'Hyppää', act: 'Toiminto',
    trophyUnlocked: 'Uusi palkinto', trophies: 'Palkinnot', close: 'Sulje', unlocked: 'Saatu',
  },
  es: {
    fullscreen: 'Pantalla completa', exitFullscreen: 'Salir de pantalla completa',
    stick: 'Palanca de movimiento', jump: 'Saltar', act: 'Acción',
    trophyUnlocked: 'Trofeo conseguido', trophies: 'Trofeos', close: 'Cerrar', unlocked: 'Conseguido',
  },
};

/**
 * The words in the page's language, English for a language the table does not carry.
 * @returns {Record<string, string>}
 */
export function gameWords() {
  return WORDS[pageLang()] || WORDS.en;
}
