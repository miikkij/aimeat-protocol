/**
 * @file need.test.cjs
 * @description The first field of the front page: every word in three languages, only commands the app
 *   has with the arguments they take, and what a press does while the AIMEAT on this computer is ready,
 *   stopped, starting, stopping or failing. The app's commands and events are stand-ins.
 * @version-history 2026-12-24: first version.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const words = require('../src/need-strings.js');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const page = read('src', 'index.html');
const script = read('src', 'need.js');
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The page with stand-ins for its elements and for the app. `status` is what get_node_status answers. */
function screen({ status = { state: 'ready', running: true, ready: true }, commands = {}, backend = true } = {}) {
  const make = () => ({
    value: '', textContent: '', className: '', disabled: false, children: [], handlers: {}, dataset: {}, focused: 0,
    addEventListener(name, fn) { this.handlers[name] = fn; }, append(...all) { this.children.push(...all); },
    replaceChildren(...all) { this.children = all; }, focus() { this.focused++; },
  });
  const ids = Object.fromEntries([...page.matchAll(/\bid="([^"]+)"/g)].map((m) => [m[1], make()]));
  const texts = [...page.matchAll(/id="(\w+)"[^>]*data-need-text="(\w+)"/g)].map(([, id, key]) => { ids[id].dataset.needText = key; return ids[id]; });
  const calls = [], listeners = {};
  const s = { ids, calls, status };
  const invoke = async (name, args) => {
    // The script runs in a realm of its own, so its objects are copied into this one before they are compared.
    calls.push([name, args && { ...args }]);
    if (commands[name]) return commands[name](args, s);
    return name === 'get_node_status' ? s.status : null;
  };
  const document = { documentElement: { lang: 'en' }, getElementById: (id) => ids[id], createElement: make,
    querySelectorAll: () => texts, addEventListener(name, fn) { listeners[name] = fn; } };
  const window = { __TAURI__: backend ? { core: { invoke }, event: { listen: async (name, fn) => { listeners[name] = fn; } } } : undefined };
  vm.runInNewContext(read('src', 'need-strings.js') + '\n' + script, { document, window });
  const all = (node) => [node.textContent, ...node.children.flatMap(all)].filter(Boolean);
  return Object.assign(s, {
    names: () => calls.map(([name]) => name).filter((name) => name !== 'get_node_status'),
    notice: () => all(ids.needNotice),
    async find(text) { ids.needWords.value = text; ids.needForm.handlers.submit({ preventDefault() {} }); await settle(); await settle(); },
    async share() { ids.shareFolder.handlers.click(); await settle(); await settle(); },
    async event(next) { s.status = next; listeners['node-status']({ payload: next }); await settle(); },
    language(next) { document.documentElement.lang = next; listeners['desktop-language-change'](); },
  });
}
const STOPPED = { state: 'stopped', running: false, ready: false };
const STARTING = { state: 'starting', running: true, ready: false };
const READY = { state: 'ready', running: true, ready: true };

test('every word is there in English, Finnish and Spanish, and none says what the machine calls itself', () => {
  assert.deepEqual(Object.keys(words).sort(), ['en', 'es', 'fi']);
  for (const [lang, all] of Object.entries(words)) {
    assert.deepEqual(Object.keys(all).sort(), Object.keys(words.en).sort(), lang);
    for (const [key, text] of Object.entries(all)) {
      assert.ok(text.trim(), lang + ': ' + key);
      assert.doesNotMatch(text, /\b(nodes?|nodos?)\b|solmu|—/i, lang + ': ' + key);
    }
  }
  const used = [...page.matchAll(/data-need-text="(\w+)"/g), ...script.matchAll(/\b(?:t|say)\('(\w+)'/g)].map((m) => m[1]);
  for (const key of used) assert.equal(typeof words.en[key], 'string', key);
});

test('every command the field calls is in the app, with the arguments the page gives', () => {
  const main = read('src-tauri', 'src', 'main.rs');
  const rust = read('src-tauri', 'src', 'node_manager.rs') + read('src-tauri', 'src', 'shared_folders.rs');
  for (const [name, args] of [['open_material', ['query']], ['open_shared_folders', []], ['pick_shared_folder', ['lang']], ['start_node', []], ['get_node_status', []]]) {
    assert.ok(script.includes("'" + name + "'"), name);
    assert.match(main, new RegExp('::' + name + ','), name);
    const taken = rust.match(new RegExp('pub (?:async )?fn ' + name + '\\(([^)]*)\\)'))[1];
    assert.deepEqual([...taken.matchAll(/(\w+): /g)].map((m) => m[1]).filter((arg) => arg !== 'app'), args, name);
  }
});

test('the words open the search at once when the local AIMEAT is ready', async () => {
  const s = screen(); await s.find('  city prices ');
  assert.deepEqual(s.calls.at(-1), ['open_material', { query: 'city prices' }]);
  assert.deepEqual(s.names(), ['open_material']);
  assert.deepEqual(s.notice(), [words.en.opened]);
  s.language('fi');
  assert.deepEqual(s.notice(), [words.fi.opened]);
  assert.equal(s.ids.needTitle.textContent, words.fi.title);
  assert.equal(s.ids.needWords.placeholder, words.fi.example);
  assert.equal(s.ids.needWords.value, '  city prices ');
});

test('an empty field opens nothing and says what to do', async () => {
  const s = screen({ status: STOPPED }); await s.find('  ');
  assert.deepEqual(s.names(), []);
  assert.deepEqual(s.notice(), [words.en.empty]);
  assert.equal(s.ids.needWords.focused, 1);
});

test('a press starts a stopped AIMEAT once, and one page opens when it is ready', async () => {
  const s = screen({ status: STOPPED }); await s.find('ferries');
  assert.deepEqual(s.names(), ['start_node']);
  assert.deepEqual(s.notice(), [words.en.starting]);
  await s.event(STARTING);
  await s.find('harbour');
  assert.deepEqual(s.names(), ['start_node']);
  await s.event(READY); await s.event(READY);
  assert.deepEqual(s.names(), ['start_node', 'open_material']);
  assert.deepEqual(s.calls.at(-1), ['open_material', { query: 'harbour' }]);
});

test('one that is stopping starts again after it stopped; one stopped while it started stays stopped', async () => {
  const s = screen({ status: { state: 'stopping', running: true, ready: false } }); await s.find('ferries');
  assert.deepEqual([s.names(), s.notice()], [[], [words.en.stopping]]);
  await s.event(STOPPED);
  assert.deepEqual(s.names(), ['start_node']);
  await s.event({ state: 'stopping', running: true, ready: false });
  await s.event(STOPPED); await s.event(READY);
  assert.deepEqual([s.names(), s.notice()], [['start_node'], []]);
});

test('a start that fails says so, with the reason and the way to the page of the local AIMEAT', async () => {
  const failed = { state: 'failed', running: false, ready: false, last_error: 'Port 41050 is already in use.' };
  const refused = screen({ status: STOPPED, commands: { start_node: (_, s) => { s.status = failed; throw 'Port 41050 is already in use.'; } } });
  await refused.find('ferries');
  const later = screen({ status: STOPPED }); await later.find('ferries'); await later.event(STARTING); await later.event(failed);
  for (const s of [refused, later]) {
    assert.deepEqual(s.notice(), [words.en.failed, words.en.own, words.en.technical, 'Port 41050 is already in use.']);
    await s.event(READY);
    assert.ok(!s.names().includes('open_material'));
  }
  // The next press tries again.
  await later.event(failed); await later.find('ferries');
  assert.deepEqual(later.names(), ['start_node', 'start_node']);
});

test('one that something else started at the same moment is waited for', async () => {
  const s = screen({ status: STOPPED, commands: { start_node: (_, s) => { s.status = STARTING; throw 'The node is already running.'; } } });
  await s.find('ferries');
  assert.deepEqual(s.notice(), [words.en.starting]);
  await s.event(READY);
  assert.equal(s.names().at(-1), 'open_material');
});

test('a chosen folder opens the page of the folders, and says that it is not shared yet', async () => {
  let finish;
  const s = screen({ commands: { pick_shared_folder: () => new Promise((resolve) => { finish = resolve; }) } });
  s.language('fi'); await s.share(); await s.share();
  // One dialog at a time.
  assert.deepEqual(s.calls, [['pick_shared_folder', { lang: 'fi' }]]);
  assert.ok(s.ids.shareFolder.disabled && s.ids.needFind.disabled);
  finish({ id: 'abcdef123456' }); await settle(); await settle();
  assert.deepEqual(s.names(), ['pick_shared_folder', 'open_shared_folders']);
  assert.deepEqual(s.notice(), [words.fi.picked]);
  assert.ok(!s.ids.shareFolder.disabled);
});

test('a cancelled dialog opens and starts nothing, and a failed one says why', async () => {
  const s = screen({ status: STOPPED }); await s.share();
  assert.deepEqual([s.names(), s.notice()], [['pick_shared_folder'], []]);
  const bad = screen({ commands: { pick_shared_folder: () => { throw 'no access'; } } }); await bad.share();
  assert.deepEqual(bad.notice(), [words.en.failedPick, words.en.own, words.en.technical, 'no access']);
  assert.deepEqual(bad.names(), ['pick_shared_folder']);
});

test('in a plain browser the page says that the app is needed', () => {
  const s = screen({ backend: false });
  assert.ok(s.ids.needFind.disabled && s.ids.shareFolder.disabled);
  assert.deepEqual(s.notice(), [words.en.noBackend]);
});
