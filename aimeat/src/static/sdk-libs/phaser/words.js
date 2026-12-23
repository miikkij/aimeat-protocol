/**
 * @file phaser/words.js
 * @description The built-in words of the game kit in the three languages, chosen by the page's
 *   language: the page controls, the trophy views, the pause menu, the cutscene's skip button, the
 *   quest list, the boss phase, the orientation prompt and the settings page. A spec that names a
 *   label still wins. The words of the author's tools are in words-tools.js.
 * @structure WORDS · KEY_WORDS (en, fi, es each) · gameWords() · keyWord(name) ·
 *   shownName(table, name) · fillWords(text, values)
 * @usage import { gameWords } from './words.js';  gameWords().fullscreen;
 *   fillWords(gameWords().phase, { n: 2 });   // 'phase 2'
 * @version-history
 *   v1.1.1 — 2026-12-23 — The key button's name in English holds the word on it, as in Finnish and
 *     Spanish, so a person who says "Rebind" by voice reaches it (WCAG 2.5.3).
 *   v1.1.0 — 2026-12-23 — The pause menu, the cutscene, the quest list, the boss phase, the
 *     orientation prompt, the settings page and the key names.
 *   v1.0.0 — 2026-12-23 — Initial: words that were English literals in boot, controls and achievements.
 */
import { pageLang } from '../_core/lang.js';

/** @type {Record<string, Record<string, string>>} */
export const WORDS = {
  en: {
    fullscreen: 'Full screen', exitFullscreen: 'Leave full screen',
    stick: 'Movement stick', jump: 'Jump', act: 'Act',
    trophyUnlocked: 'Trophy unlocked', trophies: 'Trophies', close: 'Close', unlocked: 'Unlocked',
    paused: 'Paused', resume: 'Resume', restart: 'Restart', settings: 'Settings', quit: 'Quit',
    holdToSkip: 'Hold to skip', quests: 'Quests', phase: 'phase {n}',
    turnPhone: 'Turn your phone',
    playLandscape: 'This game is played with the phone on its side.',
    playPortrait: 'This game is played with the phone upright.',
    // The settings page.
    moveLeft: 'Move left', moveRight: 'Move right', moveUp: 'Move up', moveDown: 'Move down',
    action: 'Action', pause: 'Pause',
    key: 'Key', change: 'Change', changeKeyFor: 'Rebind the key for {action}',
    rebind: 'Rebind', pressKey: 'Press a key', unbound: 'Unbound',
    sound: 'Sound', volume: 'Overall volume', music: 'Music', effects: 'Effects', muteAll: 'Mute everything',
    display: 'Display', fullscreenSwitch: 'Fullscreen',
    fullscreenHint: 'The game fills the screen until you leave it.',
    controls: 'Controls', touchButtons: 'On-screen buttons', touchHint: 'Show the touch controls over the game.',
    motion: 'Motion', lessMotion: 'Less motion',
    lessMotionHint: 'Menus and scene changes stop moving; the game itself is unchanged.',
    resetDefaults: 'Reset to defaults',
  },
  fi: {
    fullscreen: 'Koko näyttö', exitFullscreen: 'Poistu koko näytöstä',
    stick: 'Ohjaussauva', jump: 'Hyppää', act: 'Toiminto',
    trophyUnlocked: 'Uusi palkinto', trophies: 'Palkinnot', close: 'Sulje', unlocked: 'Saatu',
    paused: 'Tauko', resume: 'Jatka', restart: 'Aloita alusta', settings: 'Asetukset', quit: 'Lopeta',
    holdToSkip: 'Ohita pitämällä painettuna', quests: 'Tehtävät', phase: 'vaihe {n}',
    turnPhone: 'Käännä puhelin',
    playLandscape: 'Tätä peliä pelataan puhelin vaakasuunnassa.',
    playPortrait: 'Tätä peliä pelataan puhelin pystysuunnassa.',
    moveLeft: 'Liiku vasemmalle', moveRight: 'Liiku oikealle', moveUp: 'Liiku ylös', moveDown: 'Liiku alas',
    action: 'Toiminto', pause: 'Tauko',
    key: 'Näppäin', change: 'Vaihda', changeKeyFor: 'Vaihda näppäin: {action}',
    rebind: 'Vaihda', pressKey: 'Paina näppäintä', unbound: 'Ei näppäintä',
    sound: 'Ääni', volume: 'Äänenvoimakkuus', music: 'Musiikki', effects: 'Tehosteet', muteAll: 'Mykistä kaikki',
    display: 'Näyttö', fullscreenSwitch: 'Koko näyttö',
    fullscreenHint: 'Peli täyttää näytön, kunnes poistut koko näytöstä.',
    controls: 'Ohjaus', touchButtons: 'Näyttöpainikkeet', touchHint: 'Näytä kosketusohjaimet pelin päällä.',
    motion: 'Liike', lessMotion: 'Vähemmän liikettä',
    lessMotionHint: 'Valikot ja kohtausten vaihdot eivät liiku. Peli itse ei muutu.',
    resetDefaults: 'Palauta oletukset',
  },
  es: {
    fullscreen: 'Pantalla completa', exitFullscreen: 'Salir de pantalla completa',
    stick: 'Palanca de movimiento', jump: 'Saltar', act: 'Acción',
    trophyUnlocked: 'Trofeo conseguido', trophies: 'Trofeos', close: 'Cerrar', unlocked: 'Conseguido',
    paused: 'En pausa', resume: 'Reanudar', restart: 'Reiniciar', settings: 'Configuración', quit: 'Salir',
    holdToSkip: 'Mantén presionado para omitir', quests: 'Misiones', phase: 'fase {n}',
    turnPhone: 'Gira tu celular',
    playLandscape: 'Este juego se juega con el celular en horizontal.',
    playPortrait: 'Este juego se juega con el celular en vertical.',
    moveLeft: 'Mover a la izquierda', moveRight: 'Mover a la derecha', moveUp: 'Mover hacia arriba', moveDown: 'Mover hacia abajo',
    action: 'Acción', pause: 'Pausa',
    key: 'Tecla', change: 'Cambiar', changeKeyFor: 'Cambiar la tecla: {action}',
    rebind: 'Cambiar', pressKey: 'Presiona una tecla', unbound: 'Sin asignar',
    sound: 'Sonido', volume: 'Volumen general', music: 'Música', effects: 'Efectos', muteAll: 'Silenciar todo',
    display: 'Pantalla', fullscreenSwitch: 'Pantalla completa',
    fullscreenHint: 'El juego ocupa toda la pantalla hasta que salgas de ella.',
    controls: 'Controles', touchButtons: 'Botones en pantalla', touchHint: 'Muestra los controles táctiles sobre el juego.',
    motion: 'Movimiento', lessMotion: 'Menos movimiento',
    lessMotionHint: 'Los menús y los cambios de escena dejan de moverse. El juego no cambia.',
    resetDefaults: 'Restablecer valores predeterminados',
  },
};

/** Phaser's key names as the settings page shows them. The stored binding keeps Phaser's name, and
 *  English shows that name itself. A letter is its own name in every language. */
/** @type {Record<string, Record<string, string>>} */
export const KEY_WORDS = {
  en: {
    LEFT: 'LEFT', RIGHT: 'RIGHT', UP: 'UP', DOWN: 'DOWN', SPACE: 'SPACE', ENTER: 'ENTER', ESC: 'ESC',
    TAB: 'TAB', BACKSPACE: 'BACKSPACE', SHIFT: 'SHIFT', CTRL: 'CTRL', ALT: 'ALT',
    ZERO: 'ZERO', ONE: 'ONE', TWO: 'TWO', THREE: 'THREE', FOUR: 'FOUR',
    FIVE: 'FIVE', SIX: 'SIX', SEVEN: 'SEVEN', EIGHT: 'EIGHT', NINE: 'NINE',
  },
  fi: {
    LEFT: 'Nuoli vasemmalle', RIGHT: 'Nuoli oikealle', UP: 'Nuoli ylös', DOWN: 'Nuoli alas',
    SPACE: 'Välilyönti', ENTER: 'Enter', ESC: 'Esc',
    TAB: 'Sarkain', BACKSPACE: 'Askelpalautin', SHIFT: 'Vaihto', CTRL: 'Ctrl', ALT: 'Alt',
    ZERO: '0', ONE: '1', TWO: '2', THREE: '3', FOUR: '4', FIVE: '5', SIX: '6', SEVEN: '7', EIGHT: '8', NINE: '9',
  },
  es: {
    LEFT: 'Flecha izquierda', RIGHT: 'Flecha derecha', UP: 'Flecha arriba', DOWN: 'Flecha abajo',
    SPACE: 'Barra espaciadora', ENTER: 'Enter', ESC: 'Esc',
    TAB: 'Tab', BACKSPACE: 'Retroceso', SHIFT: 'Mayús', CTRL: 'Ctrl', ALT: 'Alt',
    ZERO: '0', ONE: '1', TWO: '2', THREE: '3', FOUR: '4', FIVE: '5', SIX: '6', SEVEN: '7', EIGHT: '8', NINE: '9',
  },
};

/**
 * The words in the page's language, English for a language the table does not carry.
 * @returns {Record<string, string>}
 */
export function gameWords() {
  return WORDS[pageLang()] || WORDS.en;
}

/**
 * What an id is called in the page's language, or the id itself when the table does not carry it
 * (an app's own name). Only for showing: the id is what is stored and exported.
 * @param {Record<string, Record<string, string>>} table  language → id → word
 * @param {string} name
 * @returns {string}
 */
export function shownName(table, name) {
  const words = table[pageLang()] || table.en;
  return Object.prototype.hasOwnProperty.call(words, name) ? words[name] : name;
}

/** What a Phaser key name is called on the settings page. @param {string} name @returns {string} */
export function keyWord(name) {
  return shownName(KEY_WORDS, name);
}

/**
 * A text with its {name} places filled in. A place with no value stays as it is written.
 * @param {string} text
 * @param {Record<string, string|number>} values
 * @returns {string}
 */
export function fillWords(text, values) {
  return text.replace(/\{(\w+)\}/g, function (whole, name) {
    return values[name] == null ? whole : String(values[name]);
  });
}
