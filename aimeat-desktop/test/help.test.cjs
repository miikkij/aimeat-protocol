/** Desktop's guide and question marks: the same content in every language, and no mark without its text. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const help = require('../src/help-strings.js');

const source = (name) => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
/** The structure without the words: every key, list length and figure type. */
const shape = (value, key = '') => {
  if (Array.isArray(value)) return value.map((item) => shape(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, shape(v, k)]));
  return key === 'type' || key === 'id' || typeof value !== 'string' ? value : 'text';
};
const texts = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []);
const PAGES = ['index.html', 'server.html', 'status.html', 'guide.html'];
const FIGURES = ['flow', 'hub', 'rings', 'table'];

test('the guide has the same parts in English, Finnish and Spanish', () => {
  assert.deepEqual(Object.keys(help).sort(), ['en', 'es', 'fi']);
  for (const lang of ['fi', 'es']) {
    // The topics a section shows are ids, so they are compared as they are.
    assert.deepEqual(help[lang].sections.map((s) => s.topics), help.en.sections.map((s) => s.topics), lang);
    assert.deepEqual(shape(help[lang]), shape(help.en), lang);
  }
});

test('every question mark has its text, and every text is in the guide', () => {
  const marks = PAGES.flatMap((page) => [...source(page).matchAll(/data-help="([^"]+)"/g)].map((m) => m[1]));
  const topics = Object.keys(help.en.topics).sort();
  assert.ok(marks.length > 0);
  for (const mark of marks) assert.ok(topics.includes(mark), mark);
  assert.deepEqual(help.en.sections.flatMap((s) => s.topics || []).sort(), topics);
});

test('every figure is one help.js draws, with a caption', () => {
  const figures = [...help.en.sections, ...Object.values(help.en.topics)].map((x) => x.figure).filter(Boolean);
  for (const figure of figures) {
    assert.ok(FIGURES.includes(figure.type), figure.type);
    assert.ok(figure.caption);
    if (figure.type === 'table') for (const row of figure.rows) assert.equal(row.length, figure.head.length, row[0]);
  }
});

test('no text is empty or says what the machine calls itself', () => {
  for (const [lang, words] of Object.entries(help)) {
    const all = texts(words);
    // The empty corner of a table is the only text that may be empty.
    const tables = [...words.sections, ...Object.values(words.topics)].filter((x) => x.figure?.type === 'table');
    assert.equal(all.filter((text) => !text.trim()).length, tables.length, lang);
    for (const text of all) assert.doesNotMatch(text, /\b(nodes?|nodos?)\b|solmu|—/i, lang);
  }
});

test('the buttons and states the guide names are the ones on the page', () => {
  const load = (file, name) => new Function(source(file) + '\nreturn ' + name + ';')();
  const tools = load('desktop-tools-strings.js', 'DESKTOP_TOOLS_STRINGS');
  for (const lang of ['en', 'fi', 'es']) {
    const all = texts(help[lang]).join('\n');
    for (const key of ['check', 'keep', 'preview']) assert.ok(all.includes(tools[lang][key]), lang + ': ' + tools[lang][key]);
    const front = new Function('return (' + source('frontdoor.js').match(/const strings = (\{[\s\S]*?\n  \});/)[1] + ')')()[lang];
    assert.deepEqual(help[lang].topics.permissions.points.map(([name]) => name), [front.remove, front.access], lang);
    const states =[...source('server-strings.js').matchAll(/stReady: '✓ ([^']+)', stStopping: '[^']+', stFailed: '([^']+)'/g)];
    assert.equal(states.length, 3);
    const [, ready, failed] = states[['en', 'fi', 'es'].indexOf(lang)];
    const named = help[lang].topics.state.points.map(([name]) => name);
    assert.ok(named.includes(ready) && named.includes(failed), lang);
  }
});

test('every page has the menu, and the menu names only pages and sections that exist', () => {
  const nav = source('nav.js');
  const places = [...nav.matchAll(/\['(\w+)', w\.\w+\]/g)].map((m) => m[1] + '.html');
  assert.deepEqual([...places].sort(), [...PAGES].sort());
  for (const page of PAGES) {
    const html = source(page);
    assert.match(html, new RegExp('<body data-page="' + page.replace('.html', '') + '">'), page);
    // The menu is in the header that stays in view, and its words load before it.
    assert.match(html, /<header class="head">[\s\S]*<nav id="menu"[^>]*><\/nav>\s*<\/header>/, page);
    assert.ok(html.indexOf('help-strings.js') < html.indexOf('nav.js'), page);
    const sections = (html.match(/data-sections="([^"]+)"/)?.[1] || '').split(' ').filter(Boolean);
    for (const id of sections) {
      assert.ok(html.includes('id="' + id + '"'), page + ': ' + id);
      for (const lang of ['en', 'fi', 'es']) assert.ok(help[lang].nav.sections[id], lang + ': ' + id);
    }
  }
});

test('the menu calls the state of the local AIMEAT what its own page calls it', () => {
  const strings = new Function(source('server-strings.js') + '\nreturn ' + source('server-strings.js').match(/const (\w+) = \{/)[1] + ';')();
  for (const lang of ['en', 'fi', 'es']) {
    const page = strings[lang], states = help[lang].nav.states;
    assert.deepEqual([states.ready, states.starting, states.stopping, states.failed, states.stopped],
      [page.stReady.replace('✓ ', ''), page.stStarting, page.stStopping, page.stFailed, page.stOff], lang);
  }
});

test('the names the guide gives for the online page and for Node.js are the current ones', () => {
  const root = path.join(__dirname, '../../aimeat');
  const engine = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).engines.node.replace('>=', '');
  const front = source('frontdoor.js');
  assert.equal(front.split('cloudCommand: ').slice(1).filter((text) => text.split('\n')[0].includes(engine)).length, 3, engine);
  for (const lang of ['en', 'fi', 'es']) {
    const locale = fs.readFileSync(path.join(root, 'locales', lang + '.json'), 'utf8');
    const copy = texts(help[lang].sections.find((s) => s.id === 'copy')).join('\n');
    for (const key of ['dwpage.exportDoor', 'dwpage.exportJob.start']) {
      const name = JSON.parse('{' + locale.match(new RegExp('"' + key.replace(/\./g, '\\.') + '": "[^"]+"'))[0] + '}')[key];
      assert.ok(copy.includes(name), lang + ': ' + name);
    }
  }
});
