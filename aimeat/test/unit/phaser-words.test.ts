/**
 * @file test/unit/phaser-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The served game kit's own texts are in the page's language. The level editor, the
 *   settings page, the two designers and the in-game defaults are drawn in English, Finnish and
 *   Spanish; English is the text they drew before. What is stored or exported is the same in every
 *   language: a level saved in one opens in another, a rebound key keeps Phaser's name, and the
 *   designers copy the same code. A label the app gives wins over the built-in word.
 * @usage cd aimeat && pnpm exec vitest run test/unit/phaser-words.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-23 - Initial.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installGlobals, makeScene, makeStore } from './phaser-stub.mjs';

// The library is plain JavaScript with no declaration files, so its modules are loaded by a path
// the compiler does not resolve (as phaser-stub.test.ts does).
const LIB = '../../src/static/sdk-libs/';
const LANGS = ['en', 'fi', 'es'] as const;
type Lang = typeof LANGS[number];

let restore: any;
let words: any;
let tools: any;
let lib: any;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  words = await import(LIB + 'phaser/words.js');
  tools = await import(LIB + 'phaser/words-tools.js');
  lib = Object.assign({}, ...await Promise.all([
    'phaser/editor.js', 'phaser/settings.js', 'phaser/designer.js', 'phaser/fx.js', 'phaser/fx-presets.js',
    'phaser/parallax.js', 'phaser/menus.js', 'phaser/cutscene.js', 'phaser/mobile.js', 'phaser/status.js',
    'phaser/boss.js', 'atelier/i18n.js', 'atelier/lenis-director.js',
  ].map((file) => import(LIB + file))));
  lib.LAYER_KINDS = (await import(LIB + 'phaser/parallax-layers.js')).KINDS;
});
afterEach(() => { restore.document.body.innerHTML = ''; page('en'); });
afterAll(() => restore());

/** Put the page in one language, as the person's own choice does. */
function page(lang: Lang): void {
  localStorage.setItem('aimeat-lang', lang);
  lib.i18n.setLang(lang);
}

function host(): any {
  const node = restore.document.createElement('div');
  restore.document.body.appendChild(node);
  return node;
}
function all(root: any): any[] {
  return [root].concat(...(root.children || []).map(all));
}
const byClass = (root: any, cls: string) => all(root)
  .filter((n) => String(n.className || '').split(/\s+/).includes(cls));
const fire = (n: any, type: string) => n.dispatchEvent({ type, bubbles: true });
const press = (root: any, label: string) => {
  const found = all(root).find((n) => n.tagName === 'BUTTON' && n.textContent === label);
  if (!found) throw new Error('no button says ' + label);
  fire(found, 'click');
};
/** Let the store's promises land. */
const settle = () => new Promise((done) => setTimeout(done, 0));

/** What a person sees or hears: leaf text, aria-label, placeholder and title. */
function heard(root: any): string[] {
  const out: string[] = [];
  for (const n of all(root)) {
    if (!(n.children || []).length && n.textContent) out.push(String(n.textContent).trim());
    for (const a of ['aria-label', 'placeholder', 'title']) if (n.attrs && n.attrs[a]) out.push(String(n.attrs[a]).trim());
  }
  return out.filter(Boolean);
}

/** The English words of a table that the given page still shows, words both languages share aside. */
function englishLeft(seen: string[], table: Record<string, Record<string, string>>, lang: Lang): string[] {
  return Object.keys(table.en)
    .filter((key) => table[lang][key] !== table.en[key] && !Object.values(table[lang]).includes(table.en[key]))
    .map((key) => table.en[key])
    .filter((text) => seen.includes(text));
}

const EDITOR_ENGLISH = [
  'The level map. Arrow keys move the cursor, space paints, the number keys pick a tool.',
  'Tools', 'The map as text', 'Level name', 'Saved levels', 'Columns', 'Rows', 'Size',
  'Undo', 'Redo', 'Clear', 'Copy as JS', 'Save', 'Load', 'New', 'Delete', 'Nothing saved yet',
  'Ground', 'Brick', 'Spike', 'Coin', 'Enemy', 'Player start', 'Goal', 'Eraser', 'Coin (o)',
];
const SETTINGS_ENGLISH = [
  'Sound', 'Overall volume', 'Music', 'Effects', 'Mute everything',
  'Display', 'Fullscreen', 'The game fills the screen until you leave it.',
  'Controls', 'On-screen buttons', 'Show the touch controls over the game.',
  'Action', 'Key', 'Change', 'Rebind', 'Move left', 'Move right', 'Move up', 'Move down', 'Jump', 'Pause',
  'Rebind the key for Jump', 'LEFT / A', 'SPACE / UP / W', 'ESC / P',
  'Motion', 'Less motion', 'Menus and scene changes stop moving; the game itself is unchanged.', 'Reset to defaults',
];

describe('the language tables', () => {
  it('carry the same keys and the same {places} in en, fi and es, with no empty text', () => {
    const tables: Record<string, any> = {
      WORDS: words.WORDS, KEY_WORDS: words.KEY_WORDS, TOOL_WORDS: tools.TOOL_WORDS,
      TILE_WORDS: tools.TILE_WORDS, SCENE_WORDS: tools.SCENE_WORDS, TONE_WORDS: tools.TONE_WORDS,
    };
    const places = (text: string) => (text.match(/\{\w+\}/g) || []).sort();
    for (const [name, table] of Object.entries(tables)) {
      expect(Object.keys(table).sort(), name).toEqual(['en', 'es', 'fi']);
      for (const lang of LANGS) {
        expect(Object.keys(table[lang]).sort(), name + ' ' + lang).toEqual(Object.keys(table.en).sort());
        for (const key of Object.keys(table.en)) {
          const at = name + '.' + lang + '.' + key;
          expect(table[lang][key], at).toMatch(/\S/);
          expect(table[lang][key], at).not.toMatch(/\u2014/);
          expect(places(table[lang][key]), at).toEqual(places(table.en[key]));
        }
      }
    }
  });

  it('name every built-in preset and layer kind, and show an unknown id as it is', () => {
    const ids = [...Object.keys(lib.PRESETS), ...lib.PARALLAX_PRESETS, ...lib.LAYER_KINDS];
    expect(ids.length).toBeGreaterThan(20);
    for (const id of ids) expect(Object.keys(tools.SCENE_WORDS.en), id).toContain(id);
    page('fi');
    expect(tools.sceneWord('clouds-2')).toBe('pilvet-2');
    expect(tools.sceneWord('my-own')).toBe('my-own');
    expect(tools.tileWord('constructor')).toBe('constructor');
    expect(words.keyWord('A')).toBe('A');
  });
});

describe('the level editor', () => {
  const open = (extra?: any) => lib.levelEditor(Object.assign({ target: host(), store: makeStore() }, extra));

  it('is drawn in the page\'s language, and English is the text it drew before', async () => {
    const seen: Record<string, string[]> = {};
    for (const lang of LANGS) {
      page(lang);
      const ed = open();
      await settle();
      seen[lang] = heard(ed.el);
      ed.destroy();
    }
    for (const text of EDITOR_ENGLISH) expect(seen.en).toContain(text);
    for (const text of ['Työkalut', 'Kumoa', 'Tallenna', 'Kentän nimi', 'Kolikko (o)', 'Pyyhekumi', 'Ei tallennettuja kenttiä']) expect(seen.fi).toContain(text);
    for (const text of ['Herramientas', 'Deshacer', 'Guardar', 'Nombre del nivel', 'Moneda (o)', 'Borrador', 'No hay niveles guardados']) expect(seen.es).toContain(text);
    for (const lang of ['fi', 'es'] as const) {
      expect(englishLeft(seen[lang], tools.TOOL_WORDS, lang)).toEqual([]);
      expect(englishLeft(seen[lang], tools.TILE_WORDS, lang)).toEqual([]);
      expect(seen[lang].length).toBe(seen.en.length);
    }
  });

  it('shows the app\'s own legend label in every language', () => {
    for (const lang of LANGS) {
      page(lang);
      const ed = open({ legend: { o: { kind: 'coin', label: 'Gem' }, '~': { kind: 'lava' } } });
      const names = byClass(ed.el, 'ak-leveled__toolname').map((n) => n.textContent);
      expect(names).toContain('Gem');
      expect(names).toContain('lava');
      expect(names).not.toContain(tools.TILE_WORDS[lang].coin);
      ed.destroy();
    }
  });

  it('saves the same record in every language, and a level saved in Finnish opens in Spanish and English', async () => {
    const map = ['.P.o', '..=G', '####'];
    const store = makeStore();
    page('fi');
    const fi = open({ store, map });
    await settle();
    press(fi.el, 'Tallenna');
    await settle();
    expect(byClass(fi.el, 'ak-leveled__status')[0].textContent).toBe('Tallennettu nimellä "Nimetön kenttä".');
    fi.destroy();
    expect(store.state.levelSet).toHaveLength(1);
    expect(store.state.levelSet[0]).toMatchObject({ name: 'Untitled level', rows: map });
    const id = store.state.levelSet[0].id;

    for (const [lang, load, save, shown] of [
      ['es', 'Abrir', 'Guardar', 'Nivel sin título'], ['en', 'Load', 'Save', 'Untitled level'],
    ] as const) {
      page(lang);
      const ed = open({ store });
      await settle();
      const picker = byClass(ed.el, 'ak-leveled__picker')[0];
      expect(heard(picker)).toContain(shown);
      picker.value = id;
      press(ed.el, load);
      expect(ed.rows()).toEqual(map);
      expect(byClass(ed.el, 'ak-leveled__name')[0].value).toBe(shown);
      press(ed.el, save);
      await settle();
      expect(store.state.levelSet).toHaveLength(1);
      expect(store.state.levelSet[0]).toMatchObject({ id, name: 'Untitled level', rows: map });
      ed.destroy();
    }
  });

  it('keeps a name the person typed, and copies the same code in every language', async () => {
    const copied: string[] = [];
    for (const lang of LANGS) {
      page(lang);
      const store = makeStore();
      const ed = open({ store, map: ['P..G', '####'] });
      await settle();
      byClass(ed.el, 'ak-leveled__name')[0].value = 'Cellar';
      press(ed.el, tools.TOOL_WORDS[lang].save);
      await settle();
      expect(store.state.levelSet[0].name).toBe('Cellar');
      press(ed.el, tools.TOOL_WORDS[lang].copyJs);
      await settle();
      copied.push((navigator as any).clipboard.writes.at(-1));
      expect(byClass(ed.el, 'ak-leveled__status')[0].textContent).toBe(tools.TOOL_WORDS[lang].rowsCopied);
      ed.destroy();
    }
    expect(new Set(copied)).toEqual(new Set(["[\n  'P..G',\n  '####'\n]"]));
  });
});

describe('the settings page', () => {
  it('is drawn in the page\'s language, and English is the text it drew before', () => {
    const seen: Record<string, string[]> = {};
    for (const lang of LANGS) {
      page(lang);
      const panel = lib.settingsPanel({ target: host() });
      seen[lang] = heard(panel.el);
      panel.destroy();
    }
    for (const text of SETTINGS_ENGLISH) expect(seen.en).toContain(text);
    for (const text of ['Ääni', 'Mykistä kaikki', 'Vähemmän liikettä', 'Vaihda näppäin: Hyppää', 'Nuoli vasemmalle / A', 'Palauta oletukset']) expect(seen.fi).toContain(text);
    for (const text of ['Sonido', 'Silenciar todo', 'Menos movimiento', 'Cambiar la tecla: Saltar', 'Flecha izquierda / A', 'Restablecer valores predeterminados']) expect(seen.es).toContain(text);
    for (const lang of ['fi', 'es'] as const) {
      expect(englishLeft(seen[lang], words.WORDS, lang)).toEqual([]);
      expect(seen[lang].length).toBe(seen.en.length);
    }
  });

  it('stores Phaser\'s key name when a key is rebound on a Finnish page', () => {
    page('fi');
    const store = makeStore();
    const panel = lib.settingsPanel({ target: host(), saves: store, sections: ['controls'] });
    const jump = all(panel.el).find((n) => n.attrs && n.attrs['aria-label'] === 'Vaihda näppäin: Hyppää');
    fire(jump, 'click');
    expect(jump.textContent).toBe('Paina näppäintä');
    restore.windowEvents.emit('keydown', { type: 'keydown', key: ' ', preventDefault() {}, stopPropagation() {} });
    expect(jump.textContent).toBe('Vaihda');
    expect(store.state.settings.keys.jump).toEqual(['SPACE']);
    expect(heard(panel.el)).toContain('Välilyönti');
    panel.destroy();
  });

  it('shows an action the game added by its own name', () => {
    page('es');
    const controls = { bindings: () => ({ jump: ['SPACE'], dash: ['Q'] }) };
    const panel = lib.settingsPanel({ target: host(), controls, sections: ['controls'] });
    expect(heard(panel.el)).toEqual(expect.arrayContaining(['Saltar', 'dash', 'Q', 'Barra espaciadora']));
    panel.destroy();
  });
});

describe('the designers', () => {
  /** The picker's stored values, and what each shows. */
  const options = (root: any) => all(root).filter((n) => n.tagName === 'OPTION')
    .map((n) => ({ value: n.getAttribute('value') ?? n.value, text: n.textContent }));

  it('show the particle panel in the page\'s language and copy the same code', () => {
    for (const family of ['at', 'weather', 'follow']) {
      const codes = new Set<string>();
      const values = new Set<string>();
      for (const lang of LANGS) {
        page(lang);
        const scene = makeScene();
        const panel = lib.fxDesigner({ target: host(), fx: lib.fx(scene), scene, family });
        const seen = heard(panel.el);
        expect(seen).toContain(tools.TOOL_WORDS[lang].resetPreset);
        expect(seen).toContain(tools.TONE_WORDS[lang].accent);
        if (lang !== 'en') {
          expect(englishLeft(seen, tools.TOOL_WORDS, lang)).toEqual([]);
          expect(englishLeft(seen, tools.SCENE_WORDS, lang)).toEqual([]);
        }
        expect(seen.filter((text) => /undefined/.test(text))).toEqual([]);
        codes.add(panel.code());
        values.add(options(panel.el).map((o) => o.value).join());
        panel.destroy();
      }
      expect(codes.size, family).toBe(1);
      expect(values.size, family).toBe(1);
    }
  });

  it('show the backdrop panel in the page\'s language and copy the same code', () => {
    const codes = new Set<string>();
    const values = new Set<string>();
    for (const lang of LANGS) {
      page(lang);
      const backdrop = lib.parallax(makeScene(), { preset: 'hills' });
      const panel = lib.parallaxDesigner({ target: host(), parallax: backdrop, preset: 'hills' });
      press(panel.el, tools.TOOL_WORDS[lang].add);
      const seen = heard(panel.el);
      expect(seen).toContain(tools.TOOL_WORDS[lang].timeOfDay);
      expect(seen.filter((text) => /undefined|\{/.test(text))).toEqual([]);
      if (lang !== 'en') expect(englishLeft(seen, tools.TOOL_WORDS, lang)).toEqual([]);
      codes.add(panel.code());
      values.add(options(panel.el).map((o) => o.value).join());
      panel.destroy();
    }
    expect(codes.size).toBe(1);
    expect(values.size).toBe(1);
  });
});

describe('the defaults a player sees in the game', () => {
  /** Every text drawn on a scene. */
  const drawn = (scene: any) => scene.live('text').map((t: any) => t.text);

  it('the pause menu, and the app\'s own label over it', () => {
    const menu = (spec: any) => {
      const scene = makeScene();
      lib.pauseMenu(scene, spec);
      const config = scene.scene.log.find((entry: any[]) => entry[0] === 'add')[2];
      const paused = makeScene();
      config.create.call(paused, { spec, close() {} });
      return drawn(paused);
    };
    expect(menu({})).toEqual(expect.arrayContaining(['Paused', 'Resume', 'Restart', 'Settings', 'Quit']));
    page('fi');
    expect(menu({ labels: { quit: 'Kartalle' } })).toEqual(expect.arrayContaining(['Tauko', 'Jatka', 'Aloita alusta', 'Asetukset', 'Kartalle']));
    page('es');
    expect(menu({ title: 'Alto' })).toEqual(expect.arrayContaining(['Alto', 'Reanudar', 'Reiniciar', 'Configuración', 'Salir']));
  });

  it('the cutscene\'s skip button and the quest list', () => {
    for (const [lang, skip, quests] of [
      ['en', 'Hold to skip', 'Quests'], ['fi', 'Ohita pitämällä painettuna', 'Tehtävät'], ['es', 'Mantén presionado para omitir', 'Misiones'],
    ] as const) {
      page(lang);
      const film = makeScene();
      lib.cutscene(film, [{ wait: 100 }], { skippable: true });
      expect(drawn(film)).toContain(skip);
      const play = makeScene();
      const st = lib.status(play, {});
      st.quest.set('gate', { title: 'Gate', steps: [{ text: 'Key', done: false }] });
      expect(drawn(play).map((t: string) => t.toLowerCase())).toContain(quests.toLowerCase());
    }
  });

  it('a boss phase with no name is shown translated and keeps its name for the game', () => {
    page('fi');
    const scene = makeScene();
    const names: string[] = [];
    const b = lib.boss(scene, {
      actor: scene.physics.add.sprite(100, 100, 'boss'), health: 100, name: 'Warden',
      patterns: { p: [{ wait: 100 }] },
      phases: [{ at: 1, patterns: ['p'] }, { at: 0.5, patterns: ['p'] }, { at: 0.2, name: 'Rage', patterns: ['p'] }],
    });
    b.on('phase', (name: string) => names.push(name));
    expect(b.phase()).toBe('phase 1');
    expect(drawn(scene).join('|').toLowerCase()).toContain('vaihe 1');
    b.start();
    expect(b.skipTo('phase 2')).toBe(true);
    expect(b.phase()).toBe('phase 2');
    expect(drawn(scene).join('|').toLowerCase()).toContain('vaihe 2');
    b.skipTo('Rage');
    expect(drawn(scene).join('|').toLowerCase()).toContain('rage');
    expect(names).toEqual(expect.arrayContaining(['phase 2', 'Rage']));
    b.destroy();
  });

  it('the orientation prompt, and the story rail\'s accessible name', () => {
    for (const [lang, title, hint, rail] of [
      ['en', 'Turn your phone', 'This game is played with the phone on its side.', 'Story'],
      ['fi', 'Käännä puhelin', 'Tätä peliä pelataan puhelin vaakasuunnassa.', 'Tarina'],
      ['es', 'Gira tu celular', 'Este juego se juega con el celular en horizontal.', 'Historia'],
    ] as const) {
      page(lang);
      const handle = { el: host(), game: { scale: { width: 300, height: 600 } } };
      const m = lib.mobile(handle, { orientation: 'landscape' });
      const seen = heard(restore.document.body);
      expect(seen).toContain(title);
      expect(seen).toContain(hint);
      m.destroy();
      const target = host();
      lib.storyRail({ target, scenes: [{ id: 'a', label: 'One' }], onPick() {} });
      expect(byClass(target, 'ak-rail')[0].attrs['aria-label']).toBe(rail);
      restore.document.body.innerHTML = '';
    }
  });
});
