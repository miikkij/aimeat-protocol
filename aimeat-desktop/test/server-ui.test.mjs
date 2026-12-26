/**
 * @file server-ui.test.mjs
 * @description UI behavior regressions with Tauri command/event boundaries replaced by a stub.
 * @version-history 2026-11-09: pending settings, readiness, failed AI saves and hidden logs.
 *   2026-12-21: Spanish renders the same results and keeps every key and substitution.
 *   2026-12-23: when the identifier can be changed, and the way to the federation page.
 *   2026-12-25: "No AI on this computer" and what each state of it shows; the local AI switch.
 *   2026-12-26: what a restore left out, and the address of each AI service.
 *   2026-12-27: who reaches the server when other devices are allowed.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
function screen(overrides = {}, options = {}) {
  const elements = new Map();
  function element(id = '') {
    const node = { value: '', textContent: '', className: '', hidden: false, disabled: false, checked: false,
      children: [], handlers: {}, appendChild(child) { this.children.push(child); },
      addEventListener(name, fn) { this.handlers[name] = fn; }, focus() {},
      setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; },
      showModal() { this.open = true; }, close() { this.open = false; }, reportValidity() { return true; },
    };
    Object.defineProperty(node, 'id', { get: () => id, set: value => { id = value; elements.set(value, node); } });
    return node;
  }
  for (const match of source('server.html').matchAll(/\bid="([^"]+)"/g)) elements.set(match[1], element(match[1]));
  const calls = []; const intervals = new Set(); const listeners = {};
  const config = { node_id: 'aimeat-test', port: 41050, federation_role: 'standalone', bind_host: '127.0.0.1', data_dir: 'test-data', storage: 'sqlite' };
  const status = { state: 'stopped', running: false, ready: false, port: 41050, configured_port: 41050 };
  let rejectSave = false;
  const invoke = async (name, args) => {
    calls.push({ name, args });
    if (overrides[name]) return overrides[name](args);
    if (name === 'read_config') return config;
    if (name === 'get_node_status') return status;
    if (name === 'get_ai_settings') return { provider: 'custom', base_url: 'http://localhost:1234/v1', model: 'm', health: 'ok', text_default: false };
    if (name === 'save_ai_endpoint' && rejectSave) throw new Error('AI_TEST_FAILED: model did not answer');
    if (name === 'detect_ai_services' || name === 'read_node_logs') return [];
    if (name === 'backup_status') return { last_backup: null };
    return null;
  };
  const document = { hidden: false, documentElement: { lang: 'en' },
    getElementById: id => elements.get(id), createElement: () => element(),
    querySelectorAll: selector => selector === '[id^="t-"]' ? [...elements.values()].filter(e => e.id.startsWith('t-')) : selector === 'main button, main input, main select' ? ['toggle', 'saveSettings', 'signIn', 'createBackup', 'inspectBackup'].map(id => elements.get(id)) : [],
    addEventListener(name, fn) { listeners[name] = fn; }, dispatchEvent() {},
  };
  const context = vm.createContext({ document, navigator: { language: 'en' }, console, URL, TextEncoder,
    localStorage: { getItem: () => null, setItem() {} },
    window: { __TAURI__: options.noBackend ? null : { core: { invoke }, event: { listen: async (name, fn) => { listeners[name] = fn; return () => {}; } } }, addEventListener() {} },
    CustomEvent: class { constructor(name, props) { this.type = name; this.detail = props?.detail; } },
    setTimeout: () => 1, clearTimeout() {},
    setInterval(fn) { intervals.add(fn); return fn; }, clearInterval(fn) { intervals.delete(fn); },
  });
  vm.runInContext(source('server-strings.js'), context);
  vm.runInContext(source('server-local-ai.js'), context);
  vm.runInContext(source('server.js'), context);
  return { elements, calls, intervals, listeners, document, context, config,
    run: code => vm.runInContext(code, context), rejectSave() { rejectSave = true; } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('language changes preserve edited settings and model text', async () => {
  const s = screen(); await settle();
  s.elements.get('setPort').value = '42000';
  s.elements.get('setId').value = 'alices-computer';
  s.elements.get('customModel').value = 'my-model';
  s.run("lang = 'fi'; applyLanguage();");
  assert.equal(s.elements.get('setPort').value, '42000');
  assert.equal(s.elements.get('setId').value, 'alices-computer');
  assert.equal(s.elements.get('customModel').value, 'my-model');
});

test('the identifier can be edited only while no account uses it, and the page says why', async () => {
  for (const [state, editable, hint] of [
    ['free', true, /until the first account/], ['running', false, /Stop your AIMEAT/],
    ['accounts', false, /account here already uses it/], ['unknown', false, /could not check/],
  ]) {
    const s = screen({ node_id_state: () => state }); await settle(); await settle();
    assert.equal(s.elements.get('setId').readOnly, !editable, state);
    assert.match(s.elements.get('setIdHint').textContent, hint, state);
  }
});

test('starting and stopping the server asks again whether the identifier can change', async () => {
  let state = 'free';
  const s = screen({ node_id_state: () => state }); await settle(); await settle();
  s.elements.get('setId').value = 'typed-but-not-saved';
  state = 'running';
  s.run("showState({state:'starting', running:true, ready:false, port:41050, configured_port:41050});");
  await settle();
  assert.equal(s.elements.get('setId').readOnly, true);
  assert.equal(s.elements.get('setId').value, 'aimeat-test');
  state = 'accounts';
  s.run("showState({state:'stopped', running:false, ready:false, port:41050, configured_port:41050});");
  await settle();
  assert.match(s.elements.get('setIdHint').textContent, /account here already uses it/);
});

test('a changed identifier is checked on the page and then saved', async () => {
  const s = screen({ node_id_state: () => 'free' }); await settle(); await settle(); s.calls.length = 0;
  for (const bad of ['', 'ab', 'Alice Computer', '-alice', 'alice_1', 'a'.repeat(65)]) {
    s.elements.get('setId').value = bad;
    await s.run('saveSettings()');
    assert.equal(s.calls.some(c => c.name === 'write_config'), false, bad);
    assert.match(s.elements.get('toast').textContent, /3 to 64/);
  }
  s.elements.get('setId').value = ' alices-computer ';
  await s.run('saveSettings()');
  assert.equal(s.calls.find(c => c.name === 'write_config').args.config.node_id, 'alices-computer');
});

test('an identifier from before the rule does not stop the other settings from being saved', async () => {
  const s = screen({ node_id_state: () => 'accounts', read_config: () => ({ node_id: 'My_Old.Id', port: 41050 }) });
  await settle(); await settle(); s.calls.length = 0;
  await s.run('saveSettings()');
  assert.equal(s.calls.find(c => c.name === 'write_config').args.config.node_id, 'My_Old.Id');
});

test('the settings offer no federation role, and the federation page opens only when the server is ready', async () => {
  const s = screen(); await settle();
  assert.equal(s.elements.has('setRole'), false);
  assert.equal(s.elements.has('setGenesis'), false);
  assert.equal(s.elements.get('openFederation').disabled, true);
  assert.equal(s.elements.get('joinOnline').disabled, true);
  s.run("showState({state:'ready', running:true, ready:true, port:41777, configured_port:41777});");
  assert.equal(s.elements.get('openFederation').disabled, false);
  assert.equal(s.elements.get('joinOnline').disabled, false);
  assert.match(s.elements.get('fedAddress').textContent, /http:\/\/localhost:41777/);
  s.calls.length = 0;
  await s.elements.get('openFederation').handlers.click();
  await s.elements.get('joinOnline').handlers.click();
  assert.deepEqual(s.calls.map(c => [c.name, c.args?.join]), [['open_federation', false], ['open_federation', true]]);
  await s.run('saveSettings()');
  const saved = s.calls.find(c => c.name === 'write_config').args.config;
  assert.equal('federation_role' in saved || 'genesis_url' in saved, false);
});

test('a starting process never enables the browser and a saved port does not change the live address', async () => {
  const s = screen(); await settle();
  s.run("showState({state:'starting', running:true, ready:false, port:41050, configured_port:42000, restart_required:true});");
  assert.equal(s.elements.get('openBrowser').disabled, true);
  assert.equal(s.elements.get('infoAddress').textContent, 'http://localhost:41050');
});

test('a live process that fails readiness is not described as stopped', async () => {
  const s = screen(); await settle();
  s.run("showState({state:'failed', running:true, ready:false, port:41050, configured_port:41050, last_error:'Readiness failed'});");
  assert.match(s.elements.get('stateText').textContent, /running but is not ready/);
  assert.equal(s.elements.get('toggle').textContent, 'Stop');
  assert.equal(s.elements.get('openBrowser').disabled, true);
});

test('a plain-browser preview keeps unavailable machine controls disabled and explains why', async () => {
  const s = screen({}, { noBackend: true }); await settle();
  assert.equal(s.elements.get('saveSettings').disabled, true);
  assert.equal(s.elements.get('createBackup').disabled, true);
  assert.equal(s.elements.get('stateError').hidden, false);
  assert.match(s.elements.get('stateError').textContent, /plain browser/);
  s.run("lang='fi'; applyLanguage();");
  assert.equal(s.elements.get('saveSettings').disabled, true);
  assert.match(s.elements.get('stateError').textContent, /tavallisessa selaimessa/);
});

test('a failed AI test cannot write a remembered choice or display success', async () => {
  const s = screen(); await settle(); s.calls.length = 0; s.rejectSave();
  s.run("jwt = 'stub'; owner = 'alice';");
  await s.run("saveAi('http://localhost:1234/v1', 'm')");
  assert.equal(s.calls.some(c => c.name === 'remember_local_ai'), false);
  assert.match(s.elements.get('toast').textContent, /AI_TEST_FAILED/);
});

test('hiding the window suspends log refresh', async () => {
  const s = screen(); await settle();
  s.elements.get('logRefresh').checked = true;
  s.document.hidden = true;
  s.run('pollLog()');
  assert.equal(s.intervals.size, 0);
});

test('a chosen model survives language change even when another model was saved earlier', async () => {
  const s = screen(); await settle();
  s.run("services = [{service_type:'ollama',url:'http://localhost:11434',status:'available',models:['first','second']}]; currentAi = {base_url:'http://localhost:11434/v1',model:'second'}; renderServices();");
  s.elements.get('model-0').value = 'first';
  s.run("lang='fi'; applyLanguage();");
  assert.equal(s.elements.get('model-0').value, 'first');
});

test('repeated AI clicks start one test, and only a validated restart refusal remembers a pending choice', async () => {
  let release;
  const s = screen({ save_ai_endpoint: () => new Promise(resolve => { release = resolve; }) });
  await settle(); s.calls.length = 0; s.run("jwt='stub';");
  const first = s.run("saveAi('http://localhost:1234/v1','m')");
  await s.run("saveAi('http://localhost:1234/v1','other')");
  assert.equal(s.calls.filter(c => c.name === 'save_ai_endpoint').length, 1);
  release(); await first;

  const pending = screen({ save_ai_endpoint: () => { throw new Error('[LOCAL_AI_RESTART_REQUIRED]'); }, remember_local_ai: () => true });
  await settle(); pending.calls.length = 0; pending.run("jwt='stub';");
  await pending.run("saveAi('http://localhost:1234/v1','m')");
  assert.deepEqual(pending.calls.slice(0, 2).map(c => c.name), ['save_ai_endpoint', 'remember_local_ai']);
  assert.match(pending.elements.get('toast').textContent, /has not passed a test/);
});

test('no AI on this computer: the row follows who uses a local AI, and one press stops it', async () => {
  let settings = { provider: 'custom', base_url: 'http://localhost:11434/v1', model: 'm', health: 'ok', text_default: true, local_ai: true };
  const s = screen({
    get_ai_settings: () => settings,
    stop_local_ai: () => { settings = { provider: '', base_url: '', model: '', health: 'untested', local_ai: false }; return { stopped: 1, restart: false }; },
  });
  await settle();
  const [button, state] = [s.elements.get('stopLocal'), s.elements.get('noLocalState')];
  // Signed out, the page does not know: the button asks for a sign-in and nothing is sent.
  assert.equal(button.hidden, false); assert.equal(state.hidden, true);
  s.calls.length = 0; await s.run('stopLocalAi()');
  assert.equal(s.calls.length, 0);
  assert.match(s.elements.get('toast').textContent, /[Ss]ign in/);

  s.run("jwt='stub'; owner='alice';"); await s.run('refreshCurrentAi()'); s.run('renderServices()');
  assert.equal(button.hidden, false); assert.equal(state.hidden, true);
  s.calls.length = 0; await s.run('stopLocalAi()');
  assert.deepEqual(s.calls.slice(0, 2).map(c => c.name), ['stop_local_ai', 'remember_local_ai']);
  assert.deepEqual({ ...s.calls[1].args }, { baseUrl: '', model: '' });
  assert.equal(button.hidden, true); assert.equal(state.hidden, false);
  assert.equal(state.textContent, 'selected');
  assert.match(s.elements.get('noLocalHint').textContent, /does not use the AI on this computer/);
  assert.equal(s.elements.get('currentAi').hidden, true);
  assert.match(s.elements.get('toast').textContent, /no longer uses/);
});

test('no AI on this computer: a refusal keeps the button, and a carried choice waits for a restart', async () => {
  const local = { provider: 'custom', base_url: 'http://localhost:1234/v1', model: 'm', health: 'ok', local_ai: true };
  const refused = screen({ get_ai_settings: () => local, stop_local_ai: () => { throw new Error('[FORBIDDEN] no'); } });
  await settle(); refused.run("jwt='stub';"); refused.calls.length = 0;
  await refused.run('stopLocalAi()');
  assert.equal(refused.calls.some(c => c.name === 'remember_local_ai'), false);
  assert.equal(refused.elements.get('stopLocal').hidden, false);
  assert.match(refused.elements.get('toast').textContent, /FORBIDDEN/);

  let carried = true;
  const node = { provider: 'desktop-local-ai', base_url: 'http://localhost:1234/v1', model: 'm', health: 'ok', local_ai: false, local_ai_node: true };
  const s = screen({ get_ai_settings: () => node, local_ai_carried: () => carried,
    stop_local_ai: () => ({ stopped: 0, restart: true }), remember_local_ai: () => { carried = false; return false; } });
  await settle(); s.run("jwt='stub';"); await s.run('refreshCurrentAi()'); s.run('renderServices()');
  assert.equal(s.elements.get('stopLocal').hidden, false);
  await s.run('stopLocalAi()');
  assert.equal(s.elements.get('stopLocal').hidden, true);
  assert.match(s.elements.get('noLocalState').textContent, /after a restart/);
  assert.match(s.elements.get('toast').textContent, /restart your AIMEAT/);

  const operators = screen({ get_ai_settings: () => ({ provider: '', local_ai: false, local_ai_operator: true }) });
  await settle(); operators.run("jwt='stub';"); await operators.run('refreshCurrentAi()'); operators.run('renderServices()');
  assert.equal(operators.elements.get('noLocalState').hidden, true, 'it does not claim that no AI is used here');
  assert.match(operators.elements.get('noLocalHint').textContent, /\.env/);
});

test('the local AI switch: nothing starts by itself, one press starts or stops, a failure keeps the real state', async () => {
  let on = false; let fail = false; let release;
  const s = screen({ local_ai_power: () => ({ available: true, on }),
    set_local_ai_power: async args => { await new Promise(resolve => { release = resolve; });
      if (fail) throw new Error('[LOCAL_AI_NOT_STOPPED] still running'); on = args.on; return { available: true, on }; } });
  await settle(); await s.run('detectAI()');
  const [row, button, hint] = ['power', 'powerSwitch', 'powerHint'].map(id => s.elements.get(id));
  assert.equal(row.hidden, false); assert.equal(s.elements.get('noLocal').hidden, true);
  assert.equal(button['aria-checked'], 'false'); assert.match(hint.textContent, /only when you turn it on/);
  assert.equal(s.calls.some(c => c.name === 'set_local_ai_power'), false, 'opening the page starts nothing');

  const first = s.run('switchPower()'); s.run('switchPower()');
  assert.equal(button.disabled, true); assert.equal(hint.textContent, 'Starting…');
  release(); await first;
  assert.deepEqual(s.calls.filter(c => c.name === 'set_local_ai_power').map(c => c.args.on), [true]);
  assert.equal(button['aria-checked'], 'true'); assert.equal(button.disabled, false);

  fail = true; const off = s.run('switchPower()'); release(); await off;
  assert.equal(button['aria-checked'], 'true'); assert.match(s.elements.get('toast').textContent, /NOT_STOPPED/);
  fail = false; const again = s.run('switchPower()'); release(); await again;
  assert.equal(button['aria-checked'], 'false');
  assert.equal(s.elements.get('services').hidden, true, 'nothing to choose from while it is off');

  on = true; s.listeners.visibilitychange(); for (let i = 0; i < 5; i++) await settle();
  assert.equal(button['aria-checked'], 'true', 'a start by another program shows when the window comes back');
  assert.equal(s.elements.get('services').hidden, false);
});

test('without a local AI that Desktop can switch, the switch is not shown', async () => {
  const s = screen({ local_ai_power: () => ({ available: false, on: false }) });
  await settle(); await s.run('detectAI()');
  assert.equal(s.elements.get('power').hidden, true); assert.equal(s.elements.get('noLocal').hidden, false);
});

test('inspecting a backup never restores it until the separate confirmation', async () => {
  const s = screen({
    inspect_backup: () => ({ ticket: 'opaque-ticket', path: 'backup.zip', created_at: '2026-11-09T12:00:00Z', desktop_version: '0.8.0', files: 8, total_bytes: 1024 }),
    restore_backup: args => { assert.equal(args.ticket, 'opaque-ticket'); assert.equal(args.confirmed, true); return { recovery_path: 'recovery' }; },
  });
  await settle(); s.calls.length = 0;
  await s.run('inspectBackup()');
  assert.equal(s.elements.get('restoreDialog').open, true);
  assert.equal(s.calls.some(c => c.name === 'restore_backup'), false);
  assert.match(s.elements.get('t-restoreReplaces').textContent, /encryption keys/);
  await s.run('confirmRestore()');
  assert.equal(s.calls.filter(c => c.name === 'restore_backup').length, 1);
  assert.equal(s.elements.get('restoreDialog').open, false);
});

test('a restore names what it left out, one sentence each, in the language on the screen', async () => {
  const restoring = async report => {
    const s = screen({
      inspect_backup: () => ({ ticket: 'ticket', path: 'backup.zip', created_at: '2026-11-09T12:00:00Z', desktop_version: '0.8.0', files: 8, total_bytes: 1024 }),
      restore_backup: () => ({ recovery_path: 'recovery', ...report }),
    });
    await settle(); await s.run('inspectBackup()'); await s.run('confirmRestore()');
    return s;
  };
  const s = await restoring({ settings_left_out: ['AIMEAT_PORT', 'NODE_OPTIONS'], folders_left_out: ['C:/bob/letters'] });
  const words = () => s.elements.get('backupResult').textContent.split('\n');
  const [restored, previous, settings, folders, ...rest] = words();
  assert.match(restored, /^Backup restored/); assert.match(previous, /recovery$/); assert.deepEqual(rest, []);
  assert.match(settings, /this computer.*: AIMEAT_PORT, NODE_OPTIONS$/);
  assert.match(folders, /shared.*: C:\/bob\/letters$/);
  s.run("lang = 'fi'; applyLanguage();");
  assert.match(words()[2], /tämä kone.*: AIMEAT_PORT, NODE_OPTIONS$/); assert.match(words()[3], /jaeta.*: C:\/bob\/letters$/);
  s.run("lang = 'es'; applyLanguage();");
  assert.match(words()[2], /computadora.*: AIMEAT_PORT, NODE_OPTIONS$/); assert.match(words()[3], /carpetas.*: C:\/bob\/letters$/);

  // A backup of this computer leaves nothing out, and then nothing is said.
  const own = await restoring({});
  assert.equal(own.elements.get('backupResult').textContent.split('\n').length, 2);
});

test('each AI service shows the address that answered beside its name', async () => {
  const s = screen(); await settle();
  s.run("services = [{service_type:'ollama',url:'http://127.0.0.1:11434',status:'available',models:['m']},{service_type:'lm-studio',url:'http://[::1]:1234',status:'unavailable',models:[]}]; renderServices();");
  const texts = s.elements.get('services').children.map(row => row.children.slice(0, 2).map(c => c.textContent));
  assert.equal(texts[0][0], 'Ollama'); assert.match(texts[0][1], /^http:\/\/127\.0\.0\.1:11434 /);
  assert.deepEqual(texts[1], ['LM Studio', 'http://[::1]:1234']);
});

test('a connection saved under localhost is shown as in use at the address that answers', async () => {
  const s = screen(); await settle();
  const chip = (saved, url) => {
    s.run(`services = [{service_type:'ollama',url:'${url}',status:'available',models:['first','second']}]; currentAi = {base_url:'${saved}',model:'second'}; renderServices();`);
    return s.elements.get('services').children.at(-1).children.some(c => /poster-chip--on/.test(c.className || ''));
  };
  assert.equal(chip('http://localhost:11434/v1', 'http://127.0.0.1:11434'), true);
  assert.equal(chip('http://localhost:11434/v1', 'http://[::1]:11434'), true);
  assert.equal(chip('http://127.0.0.1:11434/v1', 'http://127.0.0.1:11434'), true);
  assert.equal(chip('http://127.0.0.1:11434/v1', 'http://[::1]:11434'), false);
  assert.equal(chip('http://localhost:1234/v1', 'http://127.0.0.1:11434'), false);
  assert.equal(chip('http://192.168.1.8:11434/v1', 'http://127.0.0.1:11434'), false);
});

test('creating a backup first asks for its password without opening a save dialog', async () => {
  const s = screen(); await settle(); s.calls.length = 0;
  await s.run('createBackup()');
  assert.equal(s.calls.some(c => c.name === 'create_backup'), false);
  assert.equal(s.elements.get('backupPasswordDialog').open, true);
});

test('backup passwords must match and are cleared even when saving fails', async () => {
  const s = screen({ create_backup: () => { throw new Error('Disk full'); } }); await settle(); s.calls.length = 0;
  await s.run('createBackup()');
  s.elements.get('backupPassword').value = 'long test passphrase';
  s.elements.get('backupPasswordRepeat').value = 'different passphrase';
  await s.run('submitBackupPassword()');
  assert.equal(s.calls.some(c => c.name === 'create_backup'), false);
  assert.match(s.elements.get('backupPasswordError').textContent, /do not match/);
  s.elements.get('backupPasswordRepeat').value = 'long test passphrase';
  await s.run('submitBackupPassword()');
  assert.equal(s.calls.filter(c => c.name === 'create_backup').length, 1);
  assert.equal(s.elements.get('backupPassword').value, '');
  assert.equal(s.elements.get('backupPasswordRepeat').value, '');
  assert.equal(s.run('restorePassword'), '');
  assert.match(s.elements.get('toast').textContent, /Disk full/);
});

test('an encrypted restore needs a password check and then a separate confirmation', async () => {
  const selected = { ticket: 'selected', encrypted: true, password_required: true, path: 'copy.zip.age' };
  const opened = { ...selected, password_required: false, files: 2, total_bytes: 1024, created_at: '2026-11-09', desktop_version: '0.9.0' };
  const s = screen({ inspect_backup: args => args.ticket ? opened : selected }); await settle(); s.calls.length = 0;
  await s.run('inspectBackup()');
  assert.equal(s.elements.get('backupPasswordDialog').open, true);
  assert.notEqual(s.elements.get('restoreDialog').open, true);
  s.elements.get('backupPassword').value = 'restoring passphrase';
  await s.run('submitBackupPassword()');
  assert.equal(s.calls.some(c => c.name === 'restore_backup'), false);
  assert.equal(s.elements.get('restoreDialog').open, true);
  assert.equal(s.elements.get('backupPassword').value, '');
  assert.equal(s.run('restorePassword'), 'restoring passphrase');
  s.run('cancelRestore()');
  assert.equal(s.run('restorePassword'), '');
  assert.equal(s.run('restoreChoice'), null);
});

test('a wrong restore password keeps the unlock dialog and never enables restore', async () => {
  const s = screen({ inspect_backup: args => {
    if (args.ticket) throw new Error('BACKUP_PASSWORD_INVALID');
    return { ticket: 'selected', encrypted: true, password_required: true, path: 'copy.zip.age' };
  } }); await settle(); s.calls.length = 0;
  await s.run('inspectBackup()'); s.elements.get('backupPassword').value = 'wrong password';
  await s.run('submitBackupPassword()');
  assert.equal(s.elements.get('backupPasswordDialog').open, true);
  assert.notEqual(s.elements.get('restoreDialog').open, true);
  assert.equal(s.elements.get('backupPassword').value, '');
  assert.equal(s.run('restorePassword'), '');
  assert.equal(s.calls.some(c => c.name === 'restore_backup'), false);
  assert.equal(s.elements.get('backupPasswordError').hidden, false);
});

test('backup reminders respect off, the selected age and future timestamps', async () => {
  const s = screen(); await settle();
  assert.equal(s.run('backupReminderKey(null, 0)'), null);
  assert.equal(s.run('backupReminderKey(null, 7)'), 'backupReminderFirst');
  assert.equal(s.run("backupReminderKey({created_at:'2026-11-01'},7,Date.parse('2026-11-09'))"), 'backupReminderDue');
  assert.equal(s.run("backupReminderKey({created_at:'2026-11-01'},30,Date.parse('2026-11-09'))"), null);
  assert.equal(s.run("backupReminderKey({created_at:'2026-11-10'},7,Date.parse('2026-11-09'))"), null);
});

test('the setting for other devices says who reaches the server, and that is what the server does', async () => {
  const s = screen(); await settle();
  // The same network; what is public without a sign-in; an account of one's own; what is private with the owner's sign-in.
  const says = {
    en: /same network.* public .*without signing in.*account of their own.*private content.*your account/,
    fi: /samassa verkossa.*julkis.*kirjautumatta.*oman tilin.*yksityi.*sinun tilillesi/,
    es: /misma red.* público sin iniciar sesión.*cuenta propia.*privado.*tu cuenta/,
  };
  const { default: help } = await import('../src/help-strings.js');
  for (const [lang, words] of Object.entries(says)) {
    s.run(`lang='${lang}'; applyLanguage();`);
    const sentences = s.elements.get('t-setBindHint').textContent.split('. ').filter(line => words.test(line));
    assert.equal(sentences.length, 1, lang + ': one sentence says it');
    // The explanation behind the question mark does not say that nothing is seen without an account.
    assert.doesNotMatch(help[lang].topics.access.what, /everyone still needs|jokainen tarvitsee|cada persona necesita/, lang);
  }
  // The server answers every network with that choice, and anyone may make an account until the owner changes it.
  const manager = readFileSync(new URL('../src-tauri/src/node_manager.rs', import.meta.url), 'utf8');
  assert.match(manager, /const BIND_HOSTS: \[&str; 2\] = \["127\.0\.0\.1", "0\.0\.0\.0"\];/);
  assert.doesNotMatch(manager, /AIMEAT_REGISTRATION_MODE|AIMEAT_CONTENT_ACCESS/, 'an install that closes these changes the sentence too');
  const config = readFileSync(new URL('../../aimeat/src/config.ts', import.meta.url), 'utf8');
  assert.match(config, /AIMEAT_REGISTRATION_MODE\) \?\? 'open'/);
});

test('visible results and all labels have every language version', async () => {
  const s = screen(); await settle();
  s.run("backupResult('backupSaved', {path:'copy.zip',files:2,size:'1.0'}); toastKey('saved'); lang='fi'; applyLanguage();");
  assert.match(s.elements.get('backupResult').textContent, /Varmuuskopio luotu/);
  assert.equal(s.elements.get('toast').textContent, 'Tallennettu.');
  assert.equal(s.run('JSON.stringify(Object.keys(STRINGS.en).sort())'), s.run('JSON.stringify(Object.keys(STRINGS.fi).sort())'));
  s.run("lang='es'; applyLanguage();");
  assert.match(s.elements.get('backupResult').textContent, /Copia de seguridad creada/);
  assert.equal(s.elements.get('toast').textContent, 'Guardado.');
  assert.equal(s.run('JSON.stringify(Object.keys(STRINGS).sort())'), JSON.stringify(['en', 'es', 'fi']));
  assert.equal(s.run('JSON.stringify(Object.keys(STRINGS.en).sort())'), s.run('JSON.stringify(Object.keys(STRINGS.es).sort())'));
  const vars = text => JSON.stringify([...text.matchAll(/\{([^}]+)\}/g)].map(m => m[1]).sort());
  const strings = JSON.parse(s.run('JSON.stringify(STRINGS)'));
  for (const lang of ['fi', 'es']) {
    for (const key of Object.keys(strings.en)) assert.equal(vars(strings[lang][key]), vars(strings.en[key]), lang + ': ' + key);
  }
});
