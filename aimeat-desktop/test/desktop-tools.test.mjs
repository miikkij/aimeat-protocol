/**
 * @file desktop-tools.test.mjs
 * @description Every language covers every diagnostic code and preserves each message's substitutions.
 * @version-history 2026-11-09: the Rust diagnostic contract must be readable on both Desktop screens.
 *   2026-12-21: Spanish joins English and Finnish in both checks.
 *   2026-12-23: a page without the controls still saves the language and reads the preferences.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('../src/desktop-tools-strings.js', import.meta.url), 'utf8'), context);
const words = JSON.parse(vm.runInContext('JSON.stringify(DESKTOP_TOOLS_STRINGS)', context));

const languages = ['en', 'fi', 'es'];

test('Desktop settings and diagnostics have every language with the same substitutions', () => {
  assert.deepEqual(Object.keys(words).sort(), [...languages].sort());
  for (const lang of languages) {
    assert.deepEqual(Object.keys(words.en).sort(), Object.keys(words[lang]).sort(), lang);
    for (const key of Object.keys(words.en)) {
      assert.deepEqual([...words.en[key].matchAll(/\{([^}]+)\}/g)].map(m => m[1]).sort(),
        [...words[lang][key].matchAll(/\{([^}]+)\}/g)].map(m => m[1]).sort(), lang + ': ' + key);
    }
  }
});

test('each backend diagnostic result has a readable message and next action', () => {
  const source = readFileSync(new URL('../src-tauri/src/diagnostics.rs', import.meta.url), 'utf8');
  for (const name of ['Code', 'Subject', 'Action']) {
    const body = source.match(new RegExp('pub enum ' + name + ' \\{([^}]+)\\}'))?.[1];
    assert.ok(body, name);
    for (const entry of body.split(',').map(s => s.trim()).filter(Boolean)) {
      const key = entry.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
      if (key === 'none') continue;
      const renderedKey = name === 'Action' && key === 'retry' ? 'retryAction' : key;
      for (const lang of languages) assert.ok(words[lang][renderedKey], lang + ': ' + name + ': ' + key);
    }
  }
});

test('a page without the controls saves the language and passes on the preferences', async () => {
  const calls = [], events = {}, seen = [];
  const document = { documentElement: { lang: 'fi' }, getElementById: () => null, addEventListener(name, fn) { events[name] = fn; }, dispatchEvent(event) { seen.push(event.type); } };
  const invoke = async (name, args) => { calls.push([name, args?.language]); return name === 'get_desktop_preferences' ? { preferences: { backup_reminder_days: 30 } } : null; };
  const window = { __TAURI__: { core: { invoke } } };
  vm.runInNewContext(readFileSync(new URL('../src/desktop-tools.js', import.meta.url), 'utf8'), { document, window, CustomEvent: class { constructor(type) { this.type = type; } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(window.DesktopTools.preferences().backup_reminder_days, 30);
  assert.deepEqual(seen, ['desktop-preferences-change']);
  document.documentElement.lang = 'es';
  events['desktop-language-change']();
  assert.deepEqual(calls.filter(([name]) => name === 'set_desktop_language').map(([, language]) => language), ['fi', 'es']);
});
