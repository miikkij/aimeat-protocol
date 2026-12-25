/**
 * @file ai/spend-words.js
 * @description The sentences AIMEAT.ai gives the confirm dialog (_core/spend.js), in English, Finnish
 *   and Spanish, in the language that the dialog itself uses.
 * @structure spendWord(key)
 * @usage import { spendWord } from './spend-words.js'; what: spendWord('job')
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial: a job, an AI function, and a price that is not known (security review
 *     portion 56).
 */
import { dialogLang } from '../_core/spend.js';

const WORDS = {
  en: { job: 'Start an AI job in the background.', fn: 'Run an AI function.', unpriced: 'The price is not known.' },
  fi: { job: 'Käynnistä tekoälyn taustatyö.', fn: 'Aja tekoälyfunktio.', unpriced: 'Hinta ei ole tiedossa.' },
  es: { job: 'Iniciar un trabajo de IA en segundo plano.', fn: 'Ejecutar una función de IA.', unpriced: 'No se conoce el precio.' },
};

/**
 * One sentence in the dialog's language.
 * @param {'job' | 'fn' | 'unpriced'} key
 * @returns {string}
 */
export function spendWord(key) {
  return (WORDS[dialogLang()] || WORDS.en)[key];
}
