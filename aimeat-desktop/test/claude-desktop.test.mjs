/**
 * @file claude-desktop.test.mjs
 * @description The Claude Desktop row of the Your AI tools page: one button connects its ordinary chat to
 *   the AIMEAT on this computer. The page runs here with a small document and a stubbed app.
 * @version-history 2026-12-23: Initial.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const LOCAL = 'http://localhost:41050';
const row = extra => ({ id: 'claude-desktop', name: 'Claude Desktop', installed: true, connected: false, method: 'app', config_error: null, address_is_local: true, entries: [], config_path: 'C:/c.json', ...extra });
const entry = extra => ({ name: 'aimeat-local', url: LOCAL + '/v1/mcp', matches_selected: true, renew: false, ...extra });

/** Runs the page with `tools` as the detected list; `commands` answer in place of the app. */
async function page(tools, commands = {}, saved = {}) {
  const byId = new Map(), listeners = {}, calls = [], store = new Map(Object.entries({ 'aimeat.lang': 'en', ...saved }));
  const element = (tag = 'div') => {
    const el = { tag, children: [], handlers: {}, dataset: {}, value: '', textContent: '', className: '', disabled: false, hidden: false,
      append(...parts) { this.children.push(...parts); }, replaceChildren(...parts) { this.children = parts; },
      addEventListener(name, fn) { this.handlers[name] = fn; }, setAttribute() {}, focus() { el.focused = true; } };
    let id = ''; Object.defineProperty(el, 'id', { get: () => id, set: v => { id = v; } });
    return el;
  };
  for (const [, id] of source('index.html').matchAll(/\bid="([^"]+)"/g)) { const el = element(); el.id = id; byId.set(id, el); }
  const list = byId.get('list');
  const inList = (match, from = list) => from.children.flatMap(c => [...(match(c) ? [c] : []), ...inList(match, c)]);
  const document = { documentElement: {}, createElement: element, addEventListener() {}, dispatchEvent() {},
    getElementById: id => byId.get(id) || inList(e => e.id === id)[0] || null,
    querySelectorAll: selector => selector.includes('#list button') ? inList(e => e.tag === 'button' || e.tag === 'input') : [] };
  const invoke = async (name, args) => {
    calls.push([name, args]);
    if (commands[name]) return commands[name](args);
    if (name === 'detect_connectors') return structuredClone(tools.list);
    if (name === 'check_connector_address') return { base_url: args.nodeUrl };
    return null;
  };
  const context = vm.createContext({ document, console, URL, URLSearchParams, navigator: { language: 'en' }, location: { search: '?local=' + LOCAL }, CustomEvent: class {},
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    window: { __TAURI__: { core: { invoke }, event: { listen: async (name, fn) => { listeners[name] = fn; } } } } });
  context.window.window = context.window;
  vm.runInContext(source('frontdoor-state.js'), context);
  if (!context.window.DesktopFrontdoor) context.window.DesktopFrontdoor = context.DesktopFrontdoor;
  vm.runInContext(source('frontdoor.js'), context);
  await settle();
  const texts = () => inList(() => true).map(e => e.textContent).join('\n');
  return { calls, store, listeners, texts, get: document.getElementById, notice: () => inList(() => true, byId.get('notice')).map(e => e.textContent).join('\n'),
    press: name => { const b = inList(e => e.tag === 'button' && e.textContent === name)[0]; assert.ok(b, 'no button: ' + name + '\n' + texts()); assert.equal(b.disabled, false, name + ' is disabled'); return b.handlers.click(); },
    has: name => inList(e => e.tag === 'button' && e.textContent === name).length > 0 };
}
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };

test('with one account here the username is filled in, and one press connects', async () => {
  const tools = { list: [row()] };
  const s = await page(tools, { claude_desktop_account: () => 'alice', connect_claude_desktop: () => { tools.list = [row({ connected: true, entries: [entry()] })]; return 'alice'; } });
  assert.equal(s.get('claudeUser').value, 'alice');
  await s.press('Connect');
  const [, args] = s.calls.find(([name]) => name === 'connect_claude_desktop');
  assert.deepEqual({ ...args }, { nodeUrl: LOCAL, owner: 'alice', name: 'aimeat-local' });
  assert.match(s.notice(), /Quit it completely/);
  assert.equal(s.has('Connect'), false);
  assert.ok(s.has('Remove this connection'));
});

test('a username the app does not know is asked once and kept for that address', async () => {
  const s = await page({ list: [row()] }, { connect_claude_desktop: a => a.owner });
  await s.press('Connect');
  assert.equal(s.calls.some(([name]) => name === 'connect_claude_desktop'), false);
  assert.match(s.notice(), /Enter your username first/);
  s.get('claudeUser').value = ' bob ';
  await s.press('Connect');
  assert.deepEqual(JSON.parse(s.store.get('aimeat.usernames')), { [LOCAL]: 'bob' });
  const again = await page({ list: [row()] }, {}, { 'aimeat.usernames': s.store.get('aimeat.usernames') });
  assert.equal(again.get('claudeUser').value, 'bob');
  assert.equal(again.calls.some(([name]) => name === 'claude_desktop_account'), false);
});

test('while the browser page waits, the row says what to do there and only Cancel can be pressed', async () => {
  let end; const s = await page({ list: [row()] }, { claude_desktop_account: () => 'alice', connect_claude_desktop: () => new Promise((_, no) => { end = no; }) });
  const waiting = s.press('Connect'); await settle();
  s.listeners['claude-connect']({ payload: 'allow' });
  assert.match(s.texts(), /choose Approve for the agent claude-desktop/);
  assert.equal(s.get('claudeUser'), null);
  s.press('Cancel');
  assert.ok(s.calls.some(([name]) => name === 'cancel_claude_desktop'));
  end('CANCELLED'); await waiting;
  assert.match(s.notice(), /You cancelled/);
  assert.ok(s.has('Connect'));
});

test('a page opened again during the wait shows it, and reads the tools when it ends', async () => {
  const tools = { list: [row()] };
  const s = await page(tools, { claude_desktop_running: () => true }); await settle();
  assert.ok(s.has('Cancel'));
  tools.list = [row({ connected: true, entries: [entry()] })];
  s.listeners['claude-connect']({ payload: 'ended' }); await settle();
  assert.equal(s.has('Cancel'), false);
  assert.ok(s.has('Remove this connection'));
});

test('a refusal says what to check and keeps the field', async () => {
  const s = await page({ list: [row()] }, { claude_desktop_account: () => 'alice', connect_claude_desktop: () => { throw 'CLAUDE_REFUSED: No such account'; } });
  await s.press('Connect');
  assert.match(s.notice(), /Check the username/);
  assert.match(s.notice(), /No such account/);
  assert.equal(s.get('claudeUser').value, 'alice');
});

test('a connection whose files moved offers a repair, and another AIMEAT here is removed at its own address', async () => {
  const other = entry({ name: 'aimeat-two', url: 'http://localhost:42000/v1/mcp', matches_selected: false });
  const s = await page({ list: [row({ connected: true, entries: [entry({ renew: true }), other] })] }, { claude_desktop_account: () => 'alice' });
  assert.match(s.texts(), /no longer where they were/);
  assert.match(s.texts(), /needs repair/);
  assert.doesNotMatch(s.texts(), /✓ connected/);
  await s.press('Repair the connection');
  assert.ok(s.calls.some(([name]) => name === 'connect_claude_desktop'));
  const last = await page({ list: [row({ entries: [other] })] });
  assert.ok(last.has('Connect'), 'this AIMEAT is not connected yet');
  await last.press('Remove this connection');
  assert.deepEqual({ ...last.calls.find(([name]) => name === 'disconnect_connector')[1] }, { id: 'claude-desktop', nodeUrl: other.url, name: 'aimeat-two' });
});

test('when the app cannot connect it, and for an address on the internet, the row is the one from before', async () => {
  const local = await page({ list: [row({ method: 'cloud' })] });
  assert.ok(local.has('Copy the commands'));
  assert.equal(local.has('Connect'), false);
  const online = await page({ list: [row({ method: 'cloud', address_is_local: false })] });
  assert.ok(online.has('Copy the address'));
});

test('Add to all tools leaves Claude Desktop out, because it needs the person in the browser', async () => {
  const file = id => ({ ...row({ method: 'file' }), id, name: id });
  const s = await page({ list: [row(), file('cursor'), file('vscode')] });
  await s.get('connectAll').handlers.click();
  assert.deepEqual(s.calls.filter(([name]) => name === 'connect_connector').map(([, a]) => a.id), ['cursor', 'vscode']);
  assert.equal(s.calls.some(([name]) => name === 'connect_claude_desktop'), false);
});
