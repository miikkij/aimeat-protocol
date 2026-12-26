/**
 * @file atelier/chart-i18n.js
 * @description The words the full chart puts on screen itself, in the kit's three languages. A host
 *   overrides any key under the `chart.` prefix in i18n.use().
 * @structure CHART_WORDS (en/fi/es) · tc(key) — host override first, then this dictionary
 * @usage
 *   import { tc } from './chart-i18n.js';
 *   tc('table');
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { i18n, t as kitWord } from './i18n.js';

export const CHART_WORDS = {
  en: {
    'legend': 'Choose what the chart shows',
    'table': 'Show the figures as a table',
    'enter': 'Press Enter to choose this step.',
    'period': 'Period',
    'name': 'Name',
    'value': 'Value',
    'day': 'Day',
    'from': 'From',
    'to': 'To',
  },
  fi: {
    'legend': 'Valitse, mitä kaavio näyttää',
    'table': 'Näytä luvut taulukkona',
    'enter': 'Valitse tämä kohta painamalla Enter.',
    'period': 'Ajanjakso',
    'name': 'Nimi',
    'value': 'Arvo',
    'day': 'Päivä',
    'from': 'Mistä',
    'to': 'Mihin',
  },
  es: {
    'legend': 'Elige qué muestra el gráfico',
    'table': 'Ver las cifras en una tabla',
    'enter': 'Pulsa Intro para elegir este punto.',
    'period': 'Periodo',
    'name': 'Nombre',
    'value': 'Valor',
    'day': 'Día',
    'from': 'De',
    'to': 'A',
  },
};

/** @param {keyof typeof CHART_WORDS.en} key @returns {string} */
export function tc(key) {
  const hosted = kitWord('chart.' + key);
  if (hosted !== 'chart.' + key) return hosted;
  const table = CHART_WORDS[/** @type {'en'|'fi'|'es'} */ (i18n.lang())] || CHART_WORDS.en;
  return table[key] || CHART_WORDS.en[key];
}
