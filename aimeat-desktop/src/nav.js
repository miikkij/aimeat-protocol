/**
 * @file nav.js
 * @description The menu that stays at the top of every page (#menu): the app's places, the state of
 *   the local AIMEAT beside its name, the sections of a long page, and the Experience Center. It also
 *   opens every link with data-external in the person's own browser, because a web page must not
 *   replace the app in its window.
 *   Words come from help-strings.js; help.js sets the language on the pages that do not do it.
 * @version-history 2026-12-23: first version.
 */
(() => {
  'use strict';
  const menu = document.getElementById('menu');
  const invoke = window.__TAURI__?.core?.invoke;
  const words = () => (DESKTOP_HELP[document.documentElement.lang] || DESKTOP_HELP.en).nav;
  const here = document.body.dataset.page;
  let state = null;

  function item(href, text, current) {
    const a = document.createElement('a'); a.href = href; a.textContent = text;
    if (current) a.setAttribute('aria-current', 'page');
    return a;
  }
  function row(className, label, items) {
    const list = document.createElement('ul'); list.className = className; list.setAttribute('aria-label', label);
    list.append(...items.map((a) => { const li = document.createElement('li'); li.append(a); return li; }));
    return list;
  }
  function draw() {
    const w = words(), places = [['index', w.tools], ['server', w.own], ['status', w.status], ['guide', w.guide]].map(([page, text]) => item(page + '.html', text, page === here));
    if (state) {
      const chip = document.createElement('span'); chip.className = 'menu-state' + (state === 'ready' ? ' menu-state--on' : state === 'failed' ? ' menu-state--bad' : '');
      chip.textContent = w.states[state] || w.states.stopped; places[1].append(' ', chip);
    }
    const centre = item(w.centreUrl, w.centre + ' ↗'); centre.dataset.external = ''; places.push(centre);
    const rows = [row('menu-places', w.label, places)];
    // The sections of the page, for the page that names them.
    const sections = (menu.dataset.sections || '').split(' ').filter(Boolean);
    if (sections.length) rows.push(row('menu-sections', w.sectionsLabel, sections.map((id) => item('#' + id, w.sections[id]))));
    menu.replaceChildren(...rows); menu.setAttribute('aria-label', w.label);
    menu.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function show(status) { if (status?.state && status.state !== state) { state = status.state; draw(); } }

  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[data-external]');
    if (!link) return;
    event.preventDefault();
    if (invoke) invoke('open_external', { url: link.href }).catch(() => {}); else window.open(link.href, '_blank', 'noopener');
  });
  document.addEventListener('desktop-language-change', draw);
  draw();
  if (invoke) {
    invoke('get_node_status').then(show).catch(() => {});
    window.__TAURI__.event?.listen('node-status', (event) => show(event.payload)).catch(() => {});
  }
})();
