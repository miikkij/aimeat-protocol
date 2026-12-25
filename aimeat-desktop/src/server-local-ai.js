/**
 * @file server-local-ai.js
 * @description The local AI on the server page: the switch that starts and stops it, and, where Desktop
 *   cannot switch it, the choice "No AI on this computer". Loaded before server.js, whose functions and
 *   state (invoke, t, jwt, busy, detectAI) it uses when it is called.
 * @version-history 2026-12-25: the switch; the choice moved here from server.js.
 */
'use strict';

// The local AI switch (local_ai_server.rs): whether Desktop can switch it here, and whether it is on.
let power = { available: false, on: false };
// The state the switch is going to while it works; null when it rests.
let powerTo = null;

// The choice "No AI on this computer". Signed out, or with settings that could not be read, the page
// does not know the state, so it shows the button and no state.
function showNoLocal() {
  const known = !!(jwt && currentAi);
  const inUse = known && (currentAi.local_ai || localCarried);
  const operators = known && !!currentAi.local_ai_operator;
  const done = known && !inUse && !currentAi.local_ai_node;
  $('noLocalHint').textContent = t(operators ? 'noLocalOperator' : done ? 'noLocalOnHint' : 'noLocalHint');
  $('noLocalState').hidden = !known || inUse || operators;
  $('noLocalState').textContent = t(known && currentAi.local_ai_node ? 'noLocalRestart' : 'noLocalOn');
  $('noLocalState').className = 'poster-chip' + (known && currentAi.local_ai_node ? ' poster-chip--dim' : ' poster-chip--on');
  $('stopLocal').hidden = known && !inUse;
}

// Where Desktop can switch the AI itself, the switch takes the place of the choice below the list and
// of the advice to install one.
function showPower() {
  const on = powerTo === null ? power.on : powerTo;
  $('power').hidden = !power.available;
  for (const id of ['noLocal', 't-ollama', 'getOllamaRow']) $(id).hidden = power.available;
  // While it is off there is nothing to choose from.
  for (const id of ['services', 'scanRow']) $(id).hidden = power.available && !(power.on && powerTo === null);
  $('powerSwitch').setAttribute('aria-checked', String(on));
  $('powerSwitch').disabled = powerTo !== null || busy.ai;
  $('powerWord').textContent = t(on ? 'powerOn' : 'powerOff');
  $('powerHint').textContent = t(powerTo === null ? (on ? 'powerOnHint' : 'powerOffHint') : (on ? 'powerStarting' : 'powerStopping'));
}

async function readPower() {
  if (powerTo !== null) return;
  try { power = (await invoke('local_ai_power')) || power; } catch (e) { toastKey('failed', { why: String(e) }, 'error'); }
  showPower();
}

async function switchPower() {
  if (powerTo !== null || busy.ai) return;
  powerTo = !power.on; showPower();
  try {
    power = await invoke('set_local_ai_power', { on: powerTo });
  } catch (e) {
    toastKey('failed', { why: String(e) }, 'error');
  }
  powerTo = null; showPower();
  await detectAI();
}

// Another program can start or stop the same AI, so a window that comes back reads the state again.
async function followPower() {
  const before = power.on;
  await readPower();
  if (power.on !== before) await detectAI();
}

async function stopLocalAi() {
  if (busy.ai) return;
  if (!jwt) { toastKey('needSignIn', {}, 'error'); $('aiUser').focus(); return; }
  busy.ai = true; syncControls(); renderServices(true);
  try {
    const done = await invoke('stop_local_ai', { port, token: jwt });
    // An address that is not on this computer clears the choice the node would start with.
    await invoke('remember_local_ai', { baseUrl: '', model: '' });
    toastKey(done.restart ? 'localStoppedRestart' : 'localStopped');
  } catch (e) {
    toastKey('failed', { why: String(e) }, 'error');
  } finally {
    await refreshCurrentAi();
    busy.ai = false; syncControls(); renderServices(true);
  }
}
