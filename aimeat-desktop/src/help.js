/**
 * @file help.js
 * @description Draws the words of help-strings.js: the start of the front page (#helpStart), the
 *   guide (#guide), the way to learn more (#learn), and a question mark after every element with data-help="<topic>", which opens
 *   the topic in a dialog. Figures are ordinary elements, so they wrap, translate and are read
 *   aloud. Text enters through textContent only.
 * @version-history 2026-12-23: first version.
 */
(() => {
  'use strict';
  const HIDDEN_KEY = 'aimeat.desktop.introHidden';
  const guide = document.getElementById('guide');
  const start = document.getElementById('helpStart');
  const learn = document.getElementById('learn');
  const words = () => DESKTOP_HELP[document.documentElement.lang] || DESKTOP_HELP.en;
  const el = (tag, className = '', text = '') => { const e = document.createElement(tag); if (className) e.className = className; if (text) e.textContent = text; return e; };
  const saved = (key) => { try { return localStorage.getItem(key); } catch (_) { return null; } };
  const save = (key, value) => { try { localStorage.setItem(key, value); } catch (_) { /* The page works without storage. */ } };
  const link = (href, text, className = 'poster-action') => { const a = el('a', className, text); a.href = href; return a; };

  /** A link that leaves the app: nav.js opens it in the person's browser. */
  function outside([href, text]) { const p = el('p', 'below'), a = link(href, text + ' ↗'); a.dataset.external = ''; p.append(a); return p; }

  function box(tag, [name, text], className = '') {
    const item = el(tag, 'figure-box ' + className); item.append(el('strong', '', name));
    if (text) item.append(el('span', '', text));
    return item;
  }
  const FIGURES = {
    flow(f) { const list = el('ol', 'figure-flow'); list.append(...f.items.map((item) => box('li', item))); return list; },
    hub(f) {
      const hub = el('div', 'figure-hub'), around = el('ul', 'figure-around');
      around.append(...f.around.map((name) => box('li', [name]))); hub.append(around, el('span', 'figure-both', '↕'), box('div', f.centre, 'figure-main'), el('span', 'figure-both', '↕'), box('div', f.below));
      hub.querySelectorAll('.figure-both').forEach((arrow) => arrow.setAttribute('aria-hidden', 'true'));
      return hub;
    },
    // The first item is the outermost ring.
    rings(f) {
      return f.items.reduceRight((inner, item) => { const ring = box('div', item, 'figure-ring'); if (inner) ring.append(inner); return ring; }, null);
    },
    table(f) {
      const table = el('table', 'figure-table'), head = el('tr'), body = el('tbody'), top = el('thead');
      f.head.forEach((name) => { const cell = el(name ? 'th' : 'td', '', name); if (name) cell.scope = 'col'; head.append(cell); });
      for (const row of f.rows) {
        const line = el('tr'), name = el('th', '', row[0]); name.scope = 'row'; line.append(name);
        // The column's name goes with the cell, for the narrow layout that stacks them.
        row.slice(1).forEach((text, i) => { const cell = el('td', '', text); cell.dataset.column = f.head[i + 1]; line.append(cell); });
        body.append(line);
      }
      top.append(head); table.append(top, body); return table;
    },
  };
  function figure(f) {
    const wrap = el('figure', 'figure'); wrap.append(FIGURES[f.type](f), el('figcaption', '', f.caption)); return wrap;
  }
  function pairs(items) {
    const list = el('dl', 'help-pairs');
    for (const [name, text] of items) list.append(el('dt', '', name), el('dd', '', text));
    return list;
  }
  function topicBody(topic) {
    const parts = [el('p', '', topic.what)];
    if (topic.figure) parts.push(figure(topic.figure));
    if (topic.points) parts.push(pairs(topic.points));
    if (topic.example) { const p = el('p', 'help-example'); p.append(el('strong', '', words().ui.example + ': '), topic.example); parts.push(p); }
    if (topic.tip) parts.push(el('p', 'help-tip', topic.tip));
    return parts;
  }

  // ── The question marks ──────────────────────────────────────────
  let dialog = null;
  function open(id) {
    const w = words(), topic = w.topics[id];
    if (!dialog) { dialog = el('dialog', 'help-dialog'); dialog.setAttribute('aria-labelledby', 'helpDialogTitle'); document.body.append(dialog); dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); }
    const title = el('h2', 'help-title', topic.title); title.id = 'helpDialogTitle';
    const acts = el('div', 'acts below'), close = el('button', 'poster-slab', w.ui.close); close.type = 'button'; close.addEventListener('click', () => dialog.close());
    acts.append(close, link('guide.html#topic-' + id, w.ui.more));
    dialog.replaceChildren(title, ...topicBody(topic), acts);
    dialog.showModal(); dialog.scrollTop = 0;
  }
  function marks() {
    for (const target of document.querySelectorAll('[data-help]')) {
      const id = target.dataset.help, topic = words().topics[id];
      let mark = target.nextElementSibling?.classList.contains('help-mark') ? target.nextElementSibling : null;
      if (!mark) { mark = el('button', 'help-mark', '?'); mark.type = 'button'; mark.addEventListener('click', () => open(id)); target.after(mark); }
      mark.setAttribute('aria-label', words().ui.explain.replace('{title}', topic.title));
    }
  }

  // ── The start of the front page ─────────────────────────────────
  /** The title and its first paragraph, with the picture beside them. */
  function intro(tag, className, title, lead) {
    const wrap = el('div', 'help-intro'), text = el('div'), side = el('div', 'help-picture'), img = el('img');
    img.src = 'img/pallerot.webp'; img.alt = ''; img.width = 640; img.height = 640;
    text.append(el(tag, className, title), el('p', 'lead', lead)); side.append(img, el('p', 'hint', words().ui.pictureNote));
    wrap.append(text, side); return wrap;
  }
  function drawStart() {
    const w = words(), hidden = saved(HIDDEN_KEY) === '1';
    const toggle = el('button', 'poster-action', hidden ? w.ui.show : w.ui.hide); toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(!hidden));
    toggle.addEventListener('click', () => { save(HIDDEN_KEY, hidden ? '0' : '1'); drawStart(); start.querySelector('button').focus(); });
    const acts = el('div', 'acts below');
    if (hidden) { acts.append(toggle, link('guide.html', w.ui.openGuide)); start.replaceChildren(acts); return; }
    const cards = el('div', 'help-cards');
    for (const [name, text] of w.start.cards) { const card = el('div', 'help-card'); card.append(el('p', 'help-title', name), el('p', '', text)); cards.append(card); }
    acts.append(link('#connect', w.start.connect, 'poster-slab'), link('server.html', w.start.own), link('guide.html', w.ui.openGuide), toggle);
    start.replaceChildren(intro('p', 'help-hero', w.start.title, w.start.lead), cards, figure(w.sections[0].figure), acts);
  }

  // ── The guide ───────────────────────────────────────────────────
  function promptBlock([name, text]) {
    const part = el('div', 'help-prompt'), copy = el('button', 'poster-action', words().ui.copy), said = el('span', 'hint'); copy.type = 'button'; said.setAttribute('role', 'status');
    copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(text); said.textContent = words().ui.copied; } catch (_) { said.textContent = words().ui.copyFailed; } });
    const acts = el('div', 'acts'); acts.append(copy, said);
    part.append(el('h3', '', name), el('pre', 'snippet', text), acts); return part;
  }
  function drawGuide() {
    const w = words(), contents = el('nav', 'help-contents'), list = el('ol'); contents.setAttribute('aria-label', w.ui.contents);
    contents.append(el('p', 'poster-label', w.ui.contents), list);
    const sections = w.sections.map((s) => {
      const line = el('li'); line.append(link('#' + s.id, s.title, '')); list.append(line);
      const section = el('section', 'poster-section'); section.id = s.id; section.append(el('h2', 'poster-section-title', s.title));
      for (const text of s.text || []) section.append(el('p', '', text));
      if (s.figure) section.append(figure(s.figure));
      if (s.list) section.append(pairs(s.list));
      for (const prompt of s.prompts || []) section.append(promptBlock(prompt));
      if (s.link) section.append(outside(s.link));
      for (const id of s.topics || []) {
        const part = el('div', 'help-topic'); part.id = 'topic-' + id;
        if (s.topics.length > 1) part.append(el('h3', 'help-title', w.topics[id].title));
        part.append(...topicBody(w.topics[id])); section.append(part);
      }
      if (s.terms) section.append(pairs(w.terms));
      return section;
    });
    guide.replaceChildren(intro('h1', 'help-hero', w.guideTitle, w.guideLead), contents, ...sections);
    document.title = 'AIMEAT · ' + w.guideTitle;
  }

  function drawLearn() { const s = words().sections.find((x) => x.id === 'learn'); learn.replaceChildren(el('h2', 'poster-section-title', s.title), el('p', 'lead', s.text[0]), outside(s.link)); }
  function draw() {
    if (guide) drawGuide(); if (start) drawStart(); if (learn) drawLearn(); marks();
    for (const target of document.querySelectorAll('[data-help-ui]')) target.textContent = words().ui[target.dataset.helpUi];
  }
  const select = document.querySelector('[data-help-language]');
  if (select) {
    // The front page and the server page set the language themselves; here it is this script's.
    const known = Object.keys(DESKTOP_HELP);
    const wanted = saved('aimeat.lang') || (navigator.language || 'en').slice(0, 2);
    const use = (lang) => { document.documentElement.lang = select.value = known.includes(lang) ? lang : 'en'; select.setAttribute('aria-label', words().ui.language); draw(); document.dispatchEvent(new CustomEvent('desktop-language-change')); };
    select.addEventListener('change', () => { save('aimeat.lang', select.value); use(select.value); });
    use(wanted);
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  } else {
    draw();
    document.addEventListener('desktop-language-change', draw);
  }
})();
