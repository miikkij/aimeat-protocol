/**
 * @file need.js
 * @description The first field of the front page (#need): the words open the search for data and
 *   content in the browser, and "Share a folder" opens the system's folder dialog and then the page
 *   where the person gives the licence and the audience. Both pages belong to the AIMEAT on this
 *   computer, so a press starts it when it is not running, and the page opens when it is ready. The
 *   state arrives in node-status events; nothing here asks for it on a timer.
 *   Words come from need-strings.js, and the language from the page (frontdoor.js).
 * @version-history 2026-12-24: first version.
 */
(() => {
  'use strict';
  const invoke = window.__TAURI__?.core?.invoke;
  const $ = (id) => document.getElementById(id);
  const lang = () => (NEED_STRINGS[document.documentElement.lang] ? document.documentElement.lang : 'en');
  const t = (key) => NEED_STRINGS[lang()][key];
  const el = (tag, className, text) => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };

  let said = null;      // { key, error }: what the last press led to
  let picking = false;  // the folder dialog is open
  let waiting = null;   // the page to open when the server is ready: { command, args, done, asked }

  function say(key, error = '') { said = key ? { key, error } : null; drawNotice(); }
  function drawNotice() {
    const box = $('needNotice'); box.replaceChildren(); if (!said) return;
    const aside = el('div', 'poster-aside' + (said.error ? ' notice-error' : ''), t(said.key));
    if (said.error) {
      const acts = el('div', 'acts below'), own = el('a', 'poster-action', t('own')); own.href = 'server.html'; acts.append(own);
      const details = el('details', 'technical'); details.append(el('summary', '', t('technical')), el('p', '', said.error));
      aside.append(acts, details);
    }
    box.append(aside);
  }
  function draw() {
    for (const target of document.querySelectorAll('[data-need-text]')) target.textContent = t(target.dataset.needText);
    $('needWords').placeholder = t('example');
    drawNotice(); paint();
  }
  function paint() { $('needFind').disabled = $('shareFolder').disabled = !invoke || picking; }

  // ── Opening a page of the AIMEAT on this computer ───────────────
  /** A newer press replaces an older one that still waits, so one page opens and not two. */
  async function open(command, args, done) {
    const page = waiting = { command, args, done, asked: false };
    try { await follow(await invoke('get_node_status')); } catch (error) { fail(page, error); }
  }
  function fail(page, error) { if (waiting === page) { waiting = null; say('failed', String(error)); } }
  async function follow(status) {
    const page = waiting;
    if (!page || !status) return;
    if (status.ready) {
      waiting = null;
      try { await invoke(page.command, page.args); say(page.done); } catch (error) { say('failed', String(error)); }
    } else if (status.state === 'failed' && (page.asked || status.running)) fail(page, status.last_error || status.state);
    else if (status.state === 'stopping') {
      // Somebody stopped it, from the tray for example, after this press started it: it stays stopped.
      if (page.asked) { waiting = null; say(null); } else say('stopping');
    } else if (status.running) say('starting');
    else if (page.asked) return;
    else {
      page.asked = true; say('starting');
      try { await invoke('start_node'); } catch (error) {
        // Something else started it at the same moment: then its events say when it is ready.
        const now = await invoke('get_node_status').catch(() => null);
        if (now?.running) await follow(now); else fail(page, error);
      }
    }
  }

  function find(event) {
    event.preventDefault();
    if (!invoke) return;
    const query = $('needWords').value.trim();
    if (!query) { say('empty'); $('needWords').focus(); return; }
    open('open_material', { query }, 'opened');
  }
  async function share() {
    if (!invoke || picking) return;
    picking = true; paint(); say(null);
    let folder = null;
    try { folder = await invoke('pick_shared_folder', { lang: lang() }); } catch (error) { say('failedPick', String(error)); }
    picking = false; paint();
    if (folder) open('open_shared_folders', {}, 'picked');
  }

  $('needForm').addEventListener('submit', find);
  $('shareFolder').addEventListener('click', share);
  document.addEventListener('desktop-language-change', draw);
  draw();
  if (invoke) window.__TAURI__.event?.listen('node-status', (event) => { follow(event.payload); }).catch(() => {});
  else say('noBackend');
})();
