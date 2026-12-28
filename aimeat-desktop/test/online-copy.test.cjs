/**
 * @file online-copy.test.cjs
 * @description The page that copies the online AIMEAT: every word in three languages, a sentence for
 *   every error the app answers with, and only commands and arguments the app has.
 * @version-history 2026-12-23: first version.
 *   2026-12-28: the page says everything an import reports.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const words = require('../src/online-copy-strings.js');
const help = require('../src/help-strings.js');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const rust = (name) => read('src-tauri', 'src', 'online_copy', name + '.rs');
const page = read('src', 'copy.html');
const script = read('src', 'online-copy.js');
/** Every text with its place: 'errors.BUSY' → 'Desktop is …'. */
const flat = (value, at = '') => (typeof value === 'string' ? [[at, value]] : Object.entries(value).flatMap(([key, inner]) => flat(inner, at ? at + '.' + key : key)));
const holes = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test('every word is there in English, Finnish and Spanish, with the same places to fill', () => {
  assert.deepEqual(Object.keys(words).sort(), ['en', 'es', 'fi']);
  const english = flat(words.en);
  for (const lang of ['fi', 'es']) {
    const other = new Map(flat(words[lang]));
    assert.deepEqual([...other.keys()].sort(), english.map(([at]) => at).sort(), lang);
    for (const [at, text] of english) assert.deepEqual(holes(other.get(at)), holes(text), lang + ': ' + at);
  }
});

test('no text is empty or says what the machine calls itself', () => {
  for (const [lang, all] of Object.entries(words)) {
    for (const [at, text] of flat(all)) {
      assert.ok(text.trim(), lang + ': ' + at);
      assert.doesNotMatch(text, /\b(nodes?|nodos?)\b|solmu|—/i, lang + ': ' + at);
    }
  }
});

test('every error the app answers with has its own sentence', () => {
  // Not shown to a person: a link the app renews itself, days the page does not offer, an answer of
  // the server the app turns into something else, and the warning, which has a text of its own.
  const silent = ['LINK_EXPIRED', 'SCHEDULE_DAYS', 'RANDOM_UNAVAILABLE', 'NO_EXPORT', 'SERVER_FILES_REMAIN', 'COMPUTERNAME', 'HOSTNAME'];
  const codes = new Set(['mod', 'approve', 'fetch', 'import', 'commands'].flatMap((name) => [...rust(name).matchAll(/"([A-Z][A-Z]+(?:_[A-Z]+)*)(?::[^"]*)?"/g)].map((m) => m[1]))
    .filter((code) => !['GET', 'POST', 'DELETE', 'PUT', 'HTTP'].includes(code)));
  assert.ok(codes.size > 20, [...codes].join());
  for (const code of codes) if (!silent.includes(code)) assert.ok(words.en.errors[code], code);
});

test('the script uses only words and elements that exist', () => {
  const keys = new Set([...page.matchAll(/data-copy-text="(\w+)"/g), ...script.matchAll(/\bt\('(\w+)'/g), ...script.matchAll(/toast\('(\w+)'/g)].map((m) => m[1]));
  for (const key of keys) assert.equal(typeof words.en[key], 'string', key);
  for (const [, id] of script.matchAll(/\$\('(\w+)'\)/g)) if (id !== 'copyLine') assert.ok(page.includes('id="' + id + '"'), id);
  for (const file of ['index.html', 'status.html']) assert.match(read('src', file), /id="copyLine"[\s\S]*online-copy-strings\.js[\s\S]*online-copy\.js/, file);
});

test('the page says everything the import reports', () => {
  const fields = [...rust('import').match(/pub struct ImportReport \{([\s\S]*?)\n\}/)[1].matchAll(/pub (\w+):/g)].map((m) => m[1]);
  assert.ok(fields.length > 10, fields.join());
  for (const field of fields) assert.ok(script.includes('report.' + field), field);
});

test('every command the page calls is in the app, and takes the arguments the page gives', () => {
  const registered = read('src-tauri', 'src', 'main.rs');
  const commands = rust('commands');
  const calls = [...script.matchAll(/(?:invoke|work)\('(online_\w+)'(?:, \{([^}]*)\})?/g)];
  assert.ok(calls.length >= 9);
  for (const [, name, given = ''] of calls) {
    assert.ok(registered.includes('commands::' + name) || registered.includes(name), name);
    const taken = commands.match(new RegExp('fn ' + name + '\\(([^)]*)\\)'))[1];
    const wanted = [...taken.matchAll(/(\w+): /g)].map((m) => m[1]).filter((arg) => arg !== 'app').sort();
    const sent = given.split(',').map((arg) => arg.trim().match(/^\w+/)?.[0]).filter(Boolean).sort();
    assert.deepEqual(sent, wanted, name);
  }
});

test('the page names the buttons and pages of the online AIMEAT as they are there', () => {
  for (const lang of ['en', 'fi', 'es']) {
    const locale = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'aimeat', 'locales', lang + '.json'), 'utf8'));
    for (const key of ['connectLead', 'connecting']) assert.ok(words[lang][key].includes(locale.backupComputer.allow), lang + ': ' + key);
    // The guide calls this page what the menu calls it.
    assert.ok(help[lang].sections.find((s) => s.id === 'copy').text[0].includes(help[lang].nav.copy), lang);
  }
});
