/**
 * @file phaser/words-tools.js
 * @description The built-in words of the author's tools in the three languages: the level editor
 *   (editor.js) and the two designer panels (designer-fx.js, designer-parallax.js). The words a
 *   player sees are in words.js.
 *
 *   A NAME IS SHOWN IN THE PAGE'S LANGUAGE AND KEPT IN ENGLISH. A tile kind, a preset, a layer and
 *   a colour token are ids: they go into the map, the copied code and the JSON as they are.
 *   tileWord(), sceneWord() and toneWord() answer what is shown for one, and a name no table
 *   carries (an app's own) is shown as it is.
 * @structure TOOL_WORDS · TILE_WORDS · SCENE_WORDS · TONE_WORDS (en, fi, es each) · toolWords() ·
 *   tileWord(kind) · sceneWord(name) · toneWord(token)
 * @usage import { toolWords, tileWord } from './words-tools.js';  toolWords().undo; tileWord('coin');
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the words that were English literals in the editor and designers.
 */
import { shownName } from './words.js';
import { pageLang } from '../_core/lang.js';

/** @type {Record<string, Record<string, string>>} */
export const TOOL_WORDS = {
  en: {
    // The level editor.
    mapHelp: 'The level map. Arrow keys move the cursor, space paints, the number keys pick a tool.',
    tools: 'Tools', mapAsText: 'The map as text',
    levelName: 'Level name', savedLevels: 'Saved levels', untitled: 'Untitled level',
    size: 'Size', columns: 'Columns', rows: 'Rows',
    undo: 'Undo', redo: 'Redo', clear: 'Clear',
    save: 'Save', load: 'Load', newLevel: 'New', remove: 'Delete',
    pickLevel: 'Pick a level', noLevels: 'Nothing saved yet', pickFirst: 'Pick a level first.',
    levelSaved: 'Saved as "{name}".', levelOpened: 'Opened "{name}".', levelDeleted: 'Deleted "{name}".',
    freshMap: 'A fresh map. Save it to give it a name.',
    nothingToUndo: 'Nothing to undo.', nothingToRedo: 'Nothing to redo.',
    rowsCopied: 'Copied. Paste it straight into a source file.',
    rowsBlocked: 'This browser blocks the clipboard. The rows are in the text box below.',
    rowsRefused: 'The clipboard refused. The rows are in the text box below.',
    levelsUnread: 'The saved levels could not be read.',
    levelsUnwritten: 'The levels could not be written to the store.',
    // Both designers.
    preset: 'Preset', presetOwn: "The preset's own",
    copyJs: 'Copy as JS', exportJson: 'Export JSON', codeBox: 'The code and the settings, as text',
    codeCopied: 'Copied. Paste it into your scene.',
    codeBlocked: 'This browser keeps the clipboard closed. The code is in the box below.',
    // The particle designer.
    familyAt: 'Bursts', familyWeather: 'Weather', familyFollow: 'Follow',
    count: 'Particles per burst', density: 'Density', wind: 'Wind', speed: 'Speed',
    speedY: 'Vertical speed', angle: 'Angle', lifespan: 'Lifespan', scale: 'Scale', alpha: 'Alpha',
    gravityY: 'Gravity', rotate: 'Rotation', quantity: 'Particles per emission',
    frequency: 'Time between emissions', degrees: 'deg',
    pairStart: 'start', pairEnd: 'end', pairMin: 'min', pairMax: 'max',
    colour: 'Colour', additive: 'Additive blend',
    play: 'Play', stop: 'Stop', resetPreset: 'Reset to preset',
    stopped: 'Stopped. Play fires it again.', presetBack: 'Back to the preset.',
    presetNoForm: 'The preset "{name}" has no {family} form. Pick another.',
    noPresetForm: 'fx has no preset with a {family} form. Define one first.',
    presetJson: 'The preset as JSON is in the box below.',
    // The backdrop designer.
    timeOfDay: 'Time of day', day: 'Day', dusk: 'Dusk', night: 'Night',
    seed: 'Seed', reroll: 'Reroll', scroll: 'Scroll', height: 'Height', haze: 'Haze', drift: 'Drift',
    tone: 'Tone', visible: 'Visible', removeLayer: 'Remove', removeLayerNamed: 'Remove the {name} layer',
    layerRemoved: 'The {name} layer is gone.', addLayer: 'Add a layer', add: 'Add',
    layerAdded: 'A {name} layer was added at the front.',
    hiddenOne: 'The one hidden layer was left out.', hiddenMany: 'The {n} hidden layers were left out.',
    backdropJson: 'The backdrop as JSON is in the box below.',
  },
  fi: {
    mapHelp: 'Kentän kartta. Nuolinäppäimet siirtävät kohdistinta, välilyönti maalaa ja numeronäppäimet valitsevat työkalun.',
    tools: 'Työkalut', mapAsText: 'Kartta tekstinä',
    levelName: 'Kentän nimi', savedLevels: 'Tallennetut kentät', untitled: 'Nimetön kenttä',
    size: 'Koko', columns: 'Sarakkeet', rows: 'Rivit',
    undo: 'Kumoa', redo: 'Tee uudelleen', clear: 'Tyhjennä',
    save: 'Tallenna', load: 'Avaa', newLevel: 'Uusi', remove: 'Poista',
    pickLevel: 'Valitse kenttä', noLevels: 'Ei tallennettuja kenttiä', pickFirst: 'Valitse ensin kenttä.',
    levelSaved: 'Tallennettu nimellä "{name}".', levelOpened: 'Avattu: "{name}".', levelDeleted: 'Poistettu: "{name}".',
    freshMap: 'Uusi tyhjä kartta. Anna sille nimi ja tallenna se.',
    nothingToUndo: 'Ei kumottavaa.', nothingToRedo: 'Ei uudelleen tehtävää.',
    rowsCopied: 'Kopioitu. Liitä rivit suoraan lähdekooditiedostoon.',
    rowsBlocked: 'Selain estää leikepöydän käytön. Rivit ovat alla olevassa tekstiruudussa.',
    rowsRefused: 'Kopiointi leikepöydälle epäonnistui. Rivit ovat alla olevassa tekstiruudussa.',
    levelsUnread: 'Tallennettuja kenttiä ei voitu lukea.',
    levelsUnwritten: 'Kenttiä ei voitu tallentaa.',
    preset: 'Esiasetus', presetOwn: 'Esiasetuksen mukaan',
    copyJs: 'Kopioi JS-koodina', exportJson: 'Vie JSON', codeBox: 'Koodi ja asetukset tekstinä',
    codeCopied: 'Kopioitu. Liitä koodi kohtaukseesi.',
    codeBlocked: 'Selain estää leikepöydän käytön. Koodi on alla olevassa tekstiruudussa.',
    familyAt: 'Purkaukset', familyWeather: 'Sää', familyFollow: 'Seuranta',
    count: 'Hiukkasia purkauksessa', density: 'Tiheys', wind: 'Tuuli', speed: 'Nopeus',
    speedY: 'Pystynopeus', angle: 'Kulma', lifespan: 'Elinaika', scale: 'Skaalaus', alpha: 'Peittävyys',
    gravityY: 'Painovoima', rotate: 'Kierto', quantity: 'Hiukkasia kerralla',
    frequency: 'Lähetysväli', degrees: '°',
    pairStart: 'alku', pairEnd: 'loppu', pairMin: 'min', pairMax: 'maks',
    colour: 'Väri', additive: 'Additiivinen sekoitus',
    play: 'Toista', stop: 'Pysäytä', resetPreset: 'Palauta esiasetus',
    stopped: 'Pysäytetty. Käynnistä uudelleen painamalla Toista.', presetBack: 'Esiasetus palautettu.',
    presetNoForm: 'Esiasetuksessa "{name}" ei ole tyyppiä {family}. Valitse toinen.',
    noPresetForm: 'Missään fx-esiasetuksessa ei ole tyyppiä {family}. Määritä sellainen ensin.',
    presetJson: 'Esiasetus on JSON-muodossa alla olevassa tekstiruudussa.',
    timeOfDay: 'Vuorokaudenaika', day: 'Päivä', dusk: 'Iltahämärä', night: 'Yö',
    seed: 'Siemenluku', reroll: 'Arvo uusi', scroll: 'Vieritys', height: 'Korkeus', haze: 'Utu', drift: 'Oma liike',
    tone: 'Sävy', visible: 'Näkyvissä', removeLayer: 'Poista', removeLayerNamed: 'Poista kerros: {name}',
    layerRemoved: 'Kerros "{name}" on poistettu.', addLayer: 'Lisää kerros', add: 'Lisää',
    layerAdded: 'Kerros "{name}" lisättiin etualalle.',
    hiddenOne: 'Yksi piilotettu kerros jäi pois.', hiddenMany: '{n} piilotettua kerrosta jäi pois.',
    backdropJson: 'Tausta on JSON-muodossa alla olevassa tekstiruudussa.',
  },
  es: {
    mapHelp: 'El mapa del nivel. Las flechas mueven el cursor, la barra espaciadora pinta y las teclas numéricas eligen una herramienta.',
    tools: 'Herramientas', mapAsText: 'El mapa como texto',
    levelName: 'Nombre del nivel', savedLevels: 'Niveles guardados', untitled: 'Nivel sin título',
    size: 'Tamaño', columns: 'Columnas', rows: 'Filas',
    undo: 'Deshacer', redo: 'Rehacer', clear: 'Vaciar',
    save: 'Guardar', load: 'Abrir', newLevel: 'Nuevo', remove: 'Eliminar',
    pickLevel: 'Elige un nivel', noLevels: 'No hay niveles guardados', pickFirst: 'Primero elige un nivel.',
    levelSaved: 'Se guardó como "{name}".', levelOpened: 'Se abrió "{name}".', levelDeleted: 'Se eliminó "{name}".',
    freshMap: 'Un mapa nuevo y vacío. Ponle un nombre y guárdalo.',
    nothingToUndo: 'No hay nada que deshacer.', nothingToRedo: 'No hay nada que rehacer.',
    rowsCopied: 'Copiado. Pega las filas directamente en un archivo de código.',
    rowsBlocked: 'Este navegador bloquea el portapapeles. Las filas están en el cuadro de texto de abajo.',
    rowsRefused: 'No se pudo copiar al portapapeles. Las filas están en el cuadro de texto de abajo.',
    levelsUnread: 'No se pudieron leer los niveles guardados.',
    levelsUnwritten: 'No se pudieron guardar los niveles.',
    preset: 'Preajuste', presetOwn: 'Según el preajuste',
    copyJs: 'Copiar como JS', exportJson: 'Exportar JSON', codeBox: 'El código y la configuración como texto',
    codeCopied: 'Copiado. Pega el código en tu escena.',
    codeBlocked: 'Este navegador bloquea el portapapeles. El código está en el cuadro de texto de abajo.',
    familyAt: 'Ráfagas', familyWeather: 'Clima', familyFollow: 'Seguimiento',
    count: 'Partículas por ráfaga', density: 'Densidad', wind: 'Viento', speed: 'Velocidad',
    speedY: 'Velocidad vertical', angle: 'Ángulo', lifespan: 'Tiempo de vida', scale: 'Escala', alpha: 'Opacidad',
    gravityY: 'Gravedad', rotate: 'Rotación', quantity: 'Partículas por emisión',
    frequency: 'Tiempo entre emisiones', degrees: '°',
    pairStart: 'inicio', pairEnd: 'fin', pairMin: 'mín.', pairMax: 'máx.',
    colour: 'Color', additive: 'Mezcla aditiva',
    play: 'Reproducir', stop: 'Detener', resetPreset: 'Restablecer el preajuste',
    stopped: 'Detenido. Presiona Reproducir para verlo de nuevo.', presetBack: 'Se restableció el preajuste.',
    presetNoForm: 'El preajuste "{name}" no tiene el tipo {family}. Elige otro.',
    noPresetForm: 'Ningún preajuste de fx tiene el tipo {family}. Primero define uno.',
    presetJson: 'El preajuste está en formato JSON en el cuadro de texto de abajo.',
    timeOfDay: 'Momento del día', day: 'Día', dusk: 'Atardecer', night: 'Noche',
    seed: 'Semilla', reroll: 'Generar otra', scroll: 'Desplazamiento', height: 'Altura', haze: 'Bruma', drift: 'Movimiento propio',
    tone: 'Tono', visible: 'Visible', removeLayer: 'Eliminar', removeLayerNamed: 'Eliminar la capa: {name}',
    layerRemoved: 'Se eliminó la capa "{name}".', addLayer: 'Agregar una capa', add: 'Agregar',
    layerAdded: 'Se agregó la capa "{name}" al frente.',
    hiddenOne: 'Se omitió la única capa oculta.', hiddenMany: 'Se omitieron las {n} capas ocultas.',
    backdropJson: 'El fondo está en formato JSON en el cuadro de texto de abajo.',
  },
};

/** What the editor calls each tile kind of the platformer legend. */
/** @type {Record<string, Record<string, string>>} */
export const TILE_WORDS = {
  en: {
    ground: 'Ground', brick: 'Brick', spike: 'Spike', coin: 'Coin', enemy: 'Enemy',
    spawn: 'Player start', goal: 'Goal', empty: 'Eraser',
  },
  fi: {
    ground: 'Maa', brick: 'Tiili', spike: 'Piikki', coin: 'Kolikko', enemy: 'Vihollinen',
    spawn: 'Aloituspaikka', goal: 'Maali', empty: 'Pyyhekumi',
  },
  es: {
    ground: 'Suelo', brick: 'Ladrillo', spike: 'Púa', coin: 'Moneda', enemy: 'Enemigo',
    spawn: 'Inicio del jugador', goal: 'Meta', empty: 'Borrador',
  },
};

/** The built-in particle presets, backdrop presets, layer kinds and layer names. English shows the
 *  id itself, as it always has. */
/** @type {Record<string, Record<string, string>>} */
export const SCENE_WORDS = {
  en: {
    rain: 'rain', snow: 'snow', fog: 'fog', smoke: 'smoke', fire: 'fire', embers: 'embers',
    sparks: 'sparks', dust: 'dust', bubbles: 'bubbles', stars: 'stars', leaves: 'leaves',
    confetti: 'confetti', explosion: 'explosion', portal: 'portal', trail: 'trail',
    splash: 'splash', footsteps: 'footsteps',
    hills: 'hills', night: 'night', city: 'city', sea: 'sea', forest: 'forest', desert: 'desert', cave: 'cave',
    sky: 'sky', clouds: 'clouds', mountains: 'mountains', ground: 'ground',
    'hills-far': 'hills-far', 'city-far': 'city-far', 'sea-far': 'sea-far', shore: 'shore',
    'forest-far': 'forest-far', 'dunes-far': 'dunes-far', dunes: 'dunes', ceiling: 'ceiling',
    'rocks-far': 'rocks-far', rubble: 'rubble',
  },
  fi: {
    rain: 'sade', snow: 'lumisade', fog: 'sumu', smoke: 'savu', fire: 'tuli', embers: 'hiillos',
    sparks: 'kipinät', dust: 'pöly', bubbles: 'kuplat', stars: 'tähdet', leaves: 'lehdet',
    confetti: 'konfetti', explosion: 'räjähdys', portal: 'portaali', trail: 'vana',
    splash: 'roiske', footsteps: 'jalanjäljet',
    hills: 'kukkulat', night: 'yö', city: 'kaupunki', sea: 'meri', forest: 'metsä', desert: 'aavikko', cave: 'luola',
    sky: 'taivas', clouds: 'pilvet', mountains: 'vuoret', ground: 'maa',
    'hills-far': 'kaukaiset kukkulat', 'city-far': 'kaukainen kaupunki', 'sea-far': 'kaukainen meri', shore: 'ranta',
    'forest-far': 'kaukainen metsä', 'dunes-far': 'kaukaiset dyynit', dunes: 'dyynit', ceiling: 'luolan katto',
    'rocks-far': 'kaukaiset kalliot', rubble: 'kivikko',
  },
  es: {
    rain: 'lluvia', snow: 'nieve', fog: 'niebla', smoke: 'humo', fire: 'fuego', embers: 'brasas',
    sparks: 'chispas', dust: 'polvo', bubbles: 'burbujas', stars: 'estrellas', leaves: 'hojas',
    confetti: 'confeti', explosion: 'explosión', portal: 'portal', trail: 'estela',
    splash: 'salpicadura', footsteps: 'huellas',
    hills: 'colinas', night: 'noche', city: 'ciudad', sea: 'mar', forest: 'bosque', desert: 'desierto', cave: 'cueva',
    sky: 'cielo', clouds: 'nubes', mountains: 'montañas', ground: 'suelo',
    'hills-far': 'colinas lejanas', 'city-far': 'ciudad lejana', 'sea-far': 'mar lejano', shore: 'orilla',
    'forest-far': 'bosque lejano', 'dunes-far': 'dunas lejanas', dunes: 'dunas', ceiling: 'techo de la cueva',
    'rocks-far': 'rocas lejanas', rubble: 'escombros',
  },
};

/** The theme's colour tokens as the pickers show them. English shows the token itself. */
/** @type {Record<string, Record<string, string>>} */
export const TONE_WORDS = {
  en: {
    bg: 'bg', surface: 'surface', ink: 'ink', inkDim: 'inkDim', line: 'line', accent: 'accent',
    ok: 'ok', warn: 'warn', err: 'err', ch1: 'ch1', ch2: 'ch2', ch3: 'ch3', ch4: 'ch4',
    light: 'light', dark: 'dark',
  },
  fi: {
    bg: 'tausta', surface: 'pinta', ink: 'teksti', inkDim: 'himmeä teksti', line: 'viiva', accent: 'korostus',
    ok: 'onnistuminen', warn: 'varoitus', err: 'virhe', ch1: 'väri 1', ch2: 'väri 2', ch3: 'väri 3', ch4: 'väri 4',
    light: 'vaalea', dark: 'tumma',
  },
  es: {
    bg: 'fondo', surface: 'superficie', ink: 'texto', inkDim: 'texto tenue', line: 'línea', accent: 'acento',
    ok: 'éxito', warn: 'advertencia', err: 'error', ch1: 'color 1', ch2: 'color 2', ch3: 'color 3', ch4: 'color 4',
    light: 'claro', dark: 'oscuro',
  },
};

/**
 * The tools' words in the page's language, English for a language the table does not carry.
 * @returns {Record<string, string>}
 */
export function toolWords() {
  return TOOL_WORDS[pageLang()] || TOOL_WORDS.en;
}

/** What a tile kind is called on the palette. @param {string} kind @returns {string} */
export function tileWord(kind) {
  return shownName(TILE_WORDS, kind);
}

/**
 * What a preset, a layer kind or a layer name is called on a panel. A repeated layer carries a
 * number after its kind ('clouds-2'), and the number stays.
 * @param {string} name @returns {string}
 */
export function sceneWord(name) {
  const repeat = /^(.+)(-\d+)$/.exec(String(name));
  return repeat ? shownName(SCENE_WORDS, repeat[1]) + repeat[2] : shownName(SCENE_WORDS, name);
}

/** What a colour token is called in a picker. @param {string} token @returns {string} */
export function toneWord(token) {
  return shownName(TONE_WORDS, token);
}
