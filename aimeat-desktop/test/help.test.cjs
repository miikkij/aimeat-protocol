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
  const marks = ['index.html', 'server.html'].flatMap((page) => [...source(page).matchAll(/data-help="([^"]+)"/g)].map((m) => m[1]));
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
    // The empty corner of the table is the only text that may be empty.
    assert.equal(all.filter((text) => !text.trim()).length, 1, lang);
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
