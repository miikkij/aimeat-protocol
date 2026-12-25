/**
 * @file atelier/composer.js
 * @description Writing a message to records: the subject and the text, the fields that are filled from each
 *   recipient, templates, links, a preview for each recipient, and the buttons that do something with it.
 *
 *   THE PART SENDS NOTHING. It hands the text to the app's own action, copies it, or opens the person's mail
 *   program. Which way a message goes is the app's.
 *
 *   WHAT IS MISSING IS SAID BEFORE IT IS SENT. One line says how many recipients lack a value the text asks
 *   for, and who they are. It follows the writing, at most once in 300 ms. Past 500 recipients it waits for
 *   a press, because reading them all would slow the typing.
 *
 *   A TEMPLATE NEVER REPLACES THE PERSON'S OWN TEXT UNASKED, and the preview is text, never HTML.
 * @parts composer root · write · template · draft · merge · links · preview · summary · subject · text · ending · missing · actions · refusal · said
 * @variants composer stacked · plain
 * @tokens composer --ak-composer-gap · --ak-composer-body
 * @use composer edit · act · copy
 * @fork composer Do not fork it for one more button or field: `actions` and `fields` take them. For another preview, call merged(rec) and draw it beside.
 * @structure composer(spec) → { el, values, setValues, merged, set, destroy }
 * @usage
 *   AIMEAT.atelier.composer({ target: '#write', recipients: model.contact, valuesOf: (c) => ({ first_name: c.first }),
 *     merge: [{ name: 'first_name', label: 'First name' }], templates: model.template,
 *     actions: ['copy', { id: 'send', label: 'Send', tone: 'main', run: (v) => send(v) }] });
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, clear, resolve, whileBusy } from './dom.js';
import { partEl, applyVariant } from './parts-model.js';
import { form } from './form.js';
import { confirm } from './dialog.js';
import { copy } from './copy.js';
import { i18n } from './i18n.js';
import { isCollection, follow } from './model-bind.js';
import { sourceChoice, nameOf } from './source-choice.js';
import { linkRows } from './composer-links.js';
import { draftOf } from './composer-draft.js';
import { mergeText, mergeNames, missingOf } from './merge-text.js';
import { onPersonChange } from '../_core/account-change.js';
import { num } from '../_core/format.js';
import { tm } from './composer-i18n.js';

/** The check and the preview follow the writing at most this often. */
const WAIT_MS = 300;
/** From more recipients than this the check of all of them waits for a press. */
const CHECKED_AT_ONCE = 500;
/** How many of those who lack something are named. */
const NAMED = 50;
/** Some systems cut a mailto address that is longer than this. */
const MAIL_LONG = 2000;
/** The fields that take merge fields. */
const MERGED = ['subject', 'body'];
/** A class for each tone an action may have. @type {Record<string, string>} */
const TONE = { main: ' ak-btn--primary', primary: ' ak-btn--primary', danger: ' ak-btn--danger', quiet: ' ak-btn--ghost', ghost: ' ak-btn--ghost' };

/**
 * @param {{
 *   target?: string|Element, subject?: boolean, fields?: any[], values?: { subject?: string, body?: string, links?: { label?: string, url: string }[] },
 *   merge?: { name: string, label: string }[], templates?: any, templateOf?: (rec: any) => any,
 *   recipients?: any, valuesOf?: (rec: any) => Record<string, any>, labelOf?: (rec: any) => string, to?: (rec: any) => string,
 *   blank?: boolean, ending?: (values: any, rec: any) => string,
 *   links?: boolean|'web', onChange?: (values: any) => void, draftKey?: string,
 *   actions?: ('copy'|'mail'|{ id?: string, use?: 'copy'|'mail', label?: string, tone?: string, done?: string, keepDraft?: boolean,
 *     to?: (rec: any) => string, when?: (values: any) => boolean, run?: (values: any) => any })[],
 *   variant?: 'stacked'|'plain', look?: string,
 * }} spec  `subject: false` leaves the subject out. `fields` are further form() fields; their values come in
 *   values() under their names, and one with `first: true` stands before the subject. `templates` and
 *   `recipients` are a collection, a view or a list; the id of the chosen template is `template` in values().
 *   `templateOf` answers what a template fills: subject, body, links and any of the further fields. `blank`
 *   leaves the place of a missing value empty. `ending` is what goes under the text, a signature for one: it
 *   is in the preview, in the copy and in the mail program. `links: 'web'` takes http(s) alone. `labelOf`
 *   names a recipient. `draftKey` keeps the unfinished message in this browser: name what it is about in it
 * @returns {{ el: HTMLElement, values: () => any, setValues: (values: any) => void, merged: (rec: any) => { subject: string, body: string, missing: string[] }, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function composer(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const root = partEl('div', 'ak-root ak-composer', 'root');
  const write = partEl('div', 'ak-composer__write', 'write');
  const templateBox = partEl('div', 'ak-composer__template', 'template');
  const draftLine = partEl('p', 'ak-composer__draft', 'draft', { role: 'status' });
  const editorBox = el('div', { class: 'ak-composer__editor' });
  const mergeBox = partEl('div', 'ak-composer__merge', 'merge', { role: 'group' });
  const linksBox = el('div');
  const check = partEl('section', 'ak-composer__preview', 'preview');
  const foot = el('div', { class: 'ak-composer__foot' });
  const refusal = partEl('p', 'ak-form__error', 'refusal', { role: 'alert' });
  const bar = partEl('div', 'ak-composer__actions', 'actions');
  const said = partEl('p', 'ak-composer__said', 'said', { role: 'status' });
  refusal.hidden = true;
  draftLine.hidden = true;
  write.append(templateBox, draftLine, editorBox, mergeBox, linksBox);
  foot.append(refusal, bar, said);
  root.append(write, check, foot);
  if (conf.target) resolve(conf.target).appendChild(root);

  let gone = false;
  let running = false;
  /** @type {any} */
  let timer = null;
  /** The text the part or the app put there; what differs from it is the person's own. */
  let laid = '';
  let template = '';
  /** Whether the person has changed something that is not in the draft yet. */
  let unsaved = false;
  /** The merge names the summary was last made for, with the records it read. */
  let checkedFor = '';
  let read = 0;
  /** @type {any[]} the recipients as last read */
  let people = [];
  /** The field that was used last, and whether its caret has been anywhere yet. */
  let last = { name: 'body', used: false };
  /** @type {{ node: HTMLButtonElement, action: any }[]} */
  let buttons = [];
  /** @type {(() => void)[]} */
  let offs = [];
  const draft = conf.draftKey ? draftOf(String(conf.draftKey)) : null;

  // ── What is written ─────────────────────────────────────────────────────────────────────────
  const fieldsNow = function () {
    /** @type {any[]} */
    const more = conf.fields || [];
    const out = more.filter(function (/** @type {any} */ f) { return f.first; });
    if (conf.subject !== false) out.push({ name: 'subject', label: tm('subject'), type: 'text' });
    return out.concat([{ name: 'body', label: tm('body'), type: 'textarea' }], more.filter(function (/** @type {any} */ f) { return !f.first; }));
  };
  const editor = form({ target: editorBox, submit: false, fields: fieldsNow() });
  const links = linkRows({ onChange: edited, web: function () { return conf.links === 'web'; } });
  const typed = function () { return /** @type {any} */ (editor.values()); };
  const own = function () { const v = typed(); return JSON.stringify([v.subject || '', v.body || '']); };

  function values() {
    const v = typed();
    return Object.assign({}, v, { subject: v.subject || '', body: v.body || '', links: conf.links ? links.values() : [] }, conf.templates ? { template: template } : null);
  }
  /** Everything the fields hold, half-written links too. */
  const kept = function () { return Object.assign({}, editor.values({ hidden: true }), { links: links.raw() }); };
  const lay = function (/** @type {any} */ v) {
    const next = Object.assign({}, v || {});
    if (next.links) links.set(next.links);
    delete next.links;
    editor.setValues(next);
  };
  lay(conf.values);
  const first = kept();
  laid = own();

  /** The control of a field of the editor. @param {string} name @returns {any} */
  function control(name) {
    const wrap = Array.from(editor.el.children).find(function (n) { return n.getAttribute('data-ak-field') === name; });
    return wrap ? wrap.querySelector('[data-ak-part="input"]') : null;
  }

  function soon() {
    if (timer || gone) return;
    timer = setTimeout(function () { timer = null; keepDraft(); paintCheck(); }, WAIT_MS);
  }
  function edited() {
    unsaved = true;
    said.textContent = '';
    showActions();
    soon();
    if (conf.onChange) conf.onChange(values());
  }
  editor.el.addEventListener('input', edited);
  editor.el.addEventListener('change', edited);
  editor.el.addEventListener('focusin', function (/** @type {Event} */ e) {
    const wrap = /** @type {Element} */ (e.target).closest('[data-ak-field]');
    const name = wrap ? String(wrap.getAttribute('data-ak-field')) : '';
    if (MERGED.indexOf(name) >= 0) last = { name: name, used: true };
  });

  // ── The draft ───────────────────────────────────────────────────────────────────────────────
  function keepDraft() {
    if (!draft || !unsaved) return;
    unsaved = false;
    const now = kept();
    if (JSON.stringify(now) === JSON.stringify(first)) draft.drop(); else draft.write(now);
  }
  function restore() {
    const held = draft && draft.read();
    if (!held || JSON.stringify(held) === JSON.stringify(first)) return;
    lay(held);
    draftLine.hidden = false;
    paintDraft();
  }
  function paintDraft() {
    clear(draftLine);
    draftLine.append(el('span', {}, tm('restored')), el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-act': 'discard', 'data-ak-noguard': true, on: { click: function () {
      if (draft) draft.drop();
      lay(first);
      draftLine.hidden = true;
      laid = own();
      edited();
      unsaved = false;
      const node = control('body');
      if (node) node.focus();
    } } }, tm('discard')));
  }

  // ── Templates and merge fields ──────────────────────────────────────────────────────────────
  const templates = sourceChoice({ target: templateBox, label: function () { return tm('template'); }, first: function () { return tm('templateNone'); }, onPick: function (rec) {
    if (!rec) { template = ''; if (conf.onChange) conf.onChange(values()); return; }
    const mine = typed();
    if (own() === laid || !(String(mine.subject || '') + String(mine.body || '')).trim()) { use(rec); return; }
    confirm({ title: tm('replaceTitle'), text: tm('replaceText'), confirmLabel: tm('replace') }).then(function (yes) {
      if (gone) return;
      if (yes) use(rec); else templates.set(template);
    });
  } });
  function use(/** @type {any} */ rec) {
    template = templates.value();
    const got = (conf.templateOf ? conf.templateOf(rec) : rec) || {};
    /** @type {any} */
    const next = {};
    // A template without a subject of its own leaves the one that is there.
    MERGED.forEach(function (n) { if (got[n] != null) next[n] = String(got[n]); });
    if (conf.templateOf) {
      (conf.fields || []).forEach(function (/** @type {any} */ f) { if (got[f.name] != null) next[f.name] = got[f.name]; });
      if (Array.isArray(got.links)) next.links = got.links;
    }
    lay(next);
    laid = own();
    edited();
  }

  function insert(/** @type {string} */ name) {
    const node = control(last.name) || control('body');
    const at = last.used && typeof node.selectionStart === 'number' ? node.selectionStart : node.value.length;
    const end = last.used && typeof node.selectionEnd === 'number' ? node.selectionEnd : at;
    node.focus();
    node.setRangeText('{{' + name + '}}', at, end, 'end');
    last = { name: last.name, used: true };
    // The browser says nothing of a change made in code, and the form listens to the control's own event.
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function paintMerge() {
    clear(mergeBox);
    const list = conf.merge || [];
    mergeBox.hidden = !list.length;
    mergeBox.setAttribute('aria-label', tm('merge'));
    if (!list.length) return;
    mergeBox.append(el('span', { class: 'ak-form__label' }, tm('merge')), el('div', { class: 'ak-composer__fields' }, list.map(function (/** @type {any} */ m) {
      return el('button', { type: 'button', class: 'ak-btn', 'data-ak-merge': m.name, 'data-ak-noguard': true, on: { click: function () { insert(m.name); } } }, m.label || m.name);
    })));
  }

  // ── What each recipient gets ────────────────────────────────────────────────────────────────
  const whoBox = el('div', { class: 'ak-composer__who' });
  const recipients = sourceChoice({ target: whoBox, label: function () { return tm('previewFor'); }, labelOf: function () { return conf.labelOf; }, onPick: function () { paintPreview(); } });
  const summary = partEl('div', 'ak-composer__summary', 'summary');
  const line = el('p', { class: 'ak-composer__line', role: 'status' });
  const refresh = el('button', { type: 'button', class: 'ak-btn', 'data-ak-act': 'refresh', 'data-ak-noguard': true, on: { click: function () { paintSummary(true); } } });
  const lacking = el('details', { class: 'ak-composer__lacking' });
  const shown = el('div', { class: 'ak-composer__shown' });
  const heading = el('h3', { class: 'ak-composer__title' });
  summary.append(line, refresh, lacking);
  check.append(heading, summary, whoBox, shown);

  const wordOf = function (/** @type {string} */ name) { const m = (conf.merge || []).find(function (/** @type {any} */ x) { return x.name === name; }); return (m && m.label) || name; };
  const personName = function (/** @type {any} */ rec) { return nameOf(conf.recipients, rec, conf.labelOf); };
  const namesNow = function () { const v = typed(); return mergeNames((conf.subject === false ? '' : v.subject || '') + '\n' + (v.body || '')); };

  /** The values of one recipient; a kind of the model gives its fields as a person reads them. @param {any} rec @param {string[]} names @returns {any} */
  function valuesFor(rec, names) {
    if (!rec) return {};
    if (conf.valuesOf) return conf.valuesOf(rec) || {};
    if (!isCollection(conf.recipients)) return rec;
    return Object.fromEntries(names.map(function (n) { return [n, conf.recipients.text(rec, n)]; }));
  }
  function merged(/** @type {any} */ rec) {
    const v = typed();
    const given = valuesFor(rec, namesNow());
    const subject = mergeText(conf.subject === false ? '' : v.subject, given, conf.blank);
    const body = mergeText(v.body, given, conf.blank);
    // A subject is one line in every mail program, whatever a value holds.
    return { subject: subject.text.replace(/[\r\n]+/g, ' '), body: body.text, missing: Array.from(new Set(subject.missing.concat(body.missing))) };
  }

  const ending = function (/** @type {any} */ rec) { return conf.ending ? String(conf.ending(values(), rec) || '') : ''; };

  /** @param {boolean} [asked]  the person pressed Refresh */
  function paintSummary(asked) {
    const names = namesNow();
    const key = read + ' ' + JSON.stringify(names);
    const n = people.length;
    refresh.textContent = tm('refresh');
    if (n > CHECKED_AT_ONCE && !asked && key !== checkedFor) {
      line.textContent = tm('notChecked', { n: num(n) });
      line.removeAttribute('data-ak-tone');
      refresh.hidden = false;
      lacking.hidden = true;
      return;
    }
    // Past the limit the earlier answer still holds while the text asks for the same fields.
    if (n > CHECKED_AT_ONCE && key === checkedFor && !asked) return;
    checkedFor = key;
    /** @type {{ rec: any, missing: string[] }[]} */
    const some = [];
    let many = 0;
    if (names.length) {
      people.forEach(function (rec) {
        const missing = missingOf(names, valuesFor(rec, names));
        if (!missing.length) return;
        many += 1;
        if (some.length < NAMED) some.push({ rec: rec, missing: missing });
      });
    }
    const text = !n ? tm('noRecipients') : many ? tm('incomplete', { m: num(many), n: num(n) }) : tm('complete', { n: num(n) });
    // A screen reader reads the line when it is written, so the same words are not written again.
    if (line.textContent !== text) line.textContent = text;
    if (n) line.setAttribute('data-ak-tone', many ? 'warn' : 'ok'); else line.removeAttribute('data-ak-tone');
    refresh.hidden = true;
    lacking.hidden = !many;
    clear(lacking);
    if (!many) return;
    const rows = some.map(function (s) { return el('li', {}, [el('strong', {}, personName(s.rec)), ' ', el('span', {}, tm('lacks', { what: s.missing.map(wordOf).join(', ') }))]); });
    if (many > some.length) rows.push(el('li', {}, tm('more', { n: num(many - some.length) })));
    lacking.append(el('summary', {}, tm('incompleteWho')), el('ul', { class: 'ak-composer__list' }, rows));
  }

  function paintPreview() {
    clear(shown);
    const rec = recipients.rec();
    if (!rec) return;
    const got = merged(rec);
    if (got.missing.length) shown.appendChild(partEl('p', 'ak-composer__missing', 'missing', { text: tm('lacks', { what: got.missing.map(wordOf).join(', ') }) }));
    if (conf.subject !== false) shown.appendChild(partEl('p', 'ak-composer__subject', 'subject', { text: got.subject }));
    shown.appendChild(partEl('div', 'ak-composer__text', 'text', { text: got.body }));
    const under = ending(rec);
    if (under) shown.appendChild(partEl('div', 'ak-composer__text', 'ending', { text: under }));
    const list = conf.links ? links.values() : [];
    if (list.length) shown.appendChild(el('ul', { class: 'ak-composer__list' }, list.map(function (/** @type {any} */ l) { return el('li', {}, l.label === l.url ? l.url : l.label + ': ' + l.url); })));
  }
  function paintCheck() {
    if (!conf.recipients) return;
    const waits = isCollection(conf.recipients) && conf.recipients.state !== 'ready';
    summary.hidden = waits;
    if (!waits) paintSummary();
    paintPreview();
  }
  function readPeople() {
    check.hidden = !conf.recipients;
    if (!conf.recipients) return;
    heading.textContent = tm('preview');
    check.setAttribute('aria-label', tm('preview'));
    recipients.paint(conf.recipients);
    people = recipients.rows();
    read += 1;
    paintCheck();
  }

  // ── The buttons ─────────────────────────────────────────────────────────────────────────────
  /** The message as plain text for one recipient, or as it is written when there is none. */
  function plain() {
    const rec = conf.recipients ? recipients.rec() : null;
    const v = values();
    const got = rec ? merged(rec) : v;
    const list = v.links.map(function (/** @type {any} */ l) { return l.label === l.url ? l.url : l.label + ': ' + l.url; });
    const under = ending(rec);
    return { rec: rec, subject: conf.subject === false ? '' : got.subject, body: [got.body].concat(under ? [under] : [],list.length ? [list.join('\n')] : []).join('\n\n') };
  }
  /** The ready actions; each answers the sentence that says what happened. @type {Record<string, (a: any) => any>} */
  const READY = {
    copy: async function () {
      const m = plain();
      if (!(await copy((m.subject ? m.subject + '\n\n' : '') + m.body))) throw new Error(tm('copyFailed'));
      return m.rec && namesNow().length ? tm('copiedFor', { name: personName(m.rec) }) : tm('copied');
    },
    mail: function (a) {
      const m = plain();
      if (conf.recipients && !m.rec) throw new Error(tm('mailNobody'));
      const to = a.to || conf.to;
      const address = m.rec ? String((to ? to(m.rec) : m.rec.email) || '').trim() : '';
      if (m.rec && !/^[^\s@]+@[^\s@]+$/.test(address)) throw new Error(tm('mailNoAddress', { name: personName(m.rec) }));
      const href = 'mailto:' + encodeURIComponent(address).replace(/%40/g, '@') + '?' + (m.subject ? 'subject=' + encodeURIComponent(m.subject) + '&' : '')
        + 'body=' + encodeURIComponent(m.body.replace(/\r?\n/g, '\r\n'));
      el('a', { href: href }).click();
      return tm(href.length > MAIL_LONG ? 'mailLong' : 'mailOpened');
    },
  };

  const readyName = function (/** @type {any} */ a) { return typeof a === 'string' ? a : a.use; };
  function paintActions() {
    clear(bar);
    buttons = (conf.actions || []).filter(function (/** @type {any} */ a) {
      const name = readyName(a);
      if (name ? READY[name] : typeof a.run === 'function') return true;
      console.warn('aimeat-atelier: composer has no action "' + (name || a.id) + '"; by name it has: copy, mail, and one of your own needs run(values)');
      return false;
    }).map(function (/** @type {any} */ a) {
      const name = readyName(a);
      const action = Object.assign(name ? { id: name, label: tm(name) } : {}, typeof a === 'string' ? { use: a } : a);
      const node = /** @type {HTMLButtonElement} */ (el('button', { type: 'button', class: 'ak-btn' + (TONE[action.tone] || ''), 'data-ak-act': action.id, 'data-ak-noguard': true, on: { click: function () { press(node, action); } } }, action.label));
      node.disabled = running;
      bar.appendChild(node);
      return { node: node, action: action };
    });
    showActions();
  }
  function showActions() {
    const v = buttons.some(function (b) { return b.action.when; }) ? values() : null;
    buttons.forEach(function (b) { b.node.hidden = !!b.action.when && !b.action.when(v); });
    bar.hidden = !buttons.length;
  }

  function refuse(/** @type {any} */ e) {
    const message = (e && e.message) || (typeof e === 'string' && e) || tm('failed');
    if (e && e.field === 'links' && conf.links && links.refuse(message, e.line)) return;
    const node = e && e.field ? control(e.field) : null;
    if (node && !node.closest('[data-ak-field]').hidden) { editor.setError(e.field, message); node.focus(); return; }
    refusal.textContent = message;
    refusal.hidden = false;
  }
  /** Whether what is written can be handed over: the rules of the further fields, and every link. */
  function right() {
    refusal.hidden = true;
    editor.clearErrors();
    const wrong = editor.check().errors;
    wrong.forEach(function (/** @type {any} */ i) { editor.setError(i.field, i.message); });
    if (wrong.length) { const node = control(wrong[0].field); if (node) node.focus(); return false; }
    return !conf.links || links.check();
  }
  async function press(/** @type {HTMLButtonElement} */ node, /** @type {any} */ action) {
    if (running || !right()) return;
    running = true;
    said.textContent = '';
    const others = buttons.map(function (b) { return b.node; }).filter(function (b) { return b !== node; });
    others.forEach(function (b) { b.disabled = true; });
    const sent = JSON.stringify(kept());
    try {
      const answer = await whileBusy(node, Promise.resolve().then(function () { return action.use ? READY[action.use](action) : action.run(values()); }));
      if (gone || answer === false) return;
      said.textContent = action.done || (action.use ? answer : tm('done'));
      // What was written while it was on its way is a new unfinished message, so that is kept.
      if (!action.use && !action.keepDraft && draft && JSON.stringify(kept()) === sent) { unsaved = false; draft.drop(); draftLine.hidden = true; }
    } catch (e) {
      if (!gone) refuse(e);
    } finally {
      running = false;
      buttons.forEach(function (b) { b.node.disabled = false; });
      // A button that was disabled while it worked has lost the keyboard.
      if (!gone && document.activeElement === document.body && node.isConnected) node.focus({ preventScroll: true });
    }
  }

  // ── The whole ───────────────────────────────────────────────────────────────────────────────
  function readTemplates() {
    templateBox.hidden = !conf.templates;
    if (conf.templates) templates.paint(conf.templates);
  }
  function paint() {
    root.removeAttribute('data-ak-variant');
    applyVariant(root, conf, ['stacked', 'plain']);
    if (conf.look) root.setAttribute('data-ak-look', conf.look); else root.removeAttribute('data-ak-look');
    root.toggleAttribute('data-ak-previews', !!conf.recipients);
    if (conf.links && !links.el.parentNode) linksBox.appendChild(links.el);
    else if (!conf.links) links.el.remove();
    readTemplates();
    paintMerge();
    readPeople();
    paintActions();
  }
  /** The fields again with their labels as they are now; what is written stays. */
  function redraw() {
    const held = kept();
    editor.set({ fields: fieldsNow() });
    last = { name: last.name, used: false };
    links.words();
    lay(held);
    if (!draftLine.hidden) paintDraft();
  }
  function followAll() {
    offs.forEach(function (off) { off(); });
    offs = [i18n.onChange(function () { redraw(); paint(); })];
    if (isCollection(conf.templates)) offs.push(follow(conf.templates, readTemplates, [], root));
    if (isCollection(conf.recipients)) offs.push(follow(conf.recipients, readPeople, [], root));
  }

  restore();
  paint();
  followAll();
  // A session is often restored after the page has drawn, and the draft belongs to the person.
  const offPerson = draft ? onPersonChange(function (/** @type {string} */ next) {
    if (!next) return;
    // Another person's unfinished text leaves the screen; it is kept for them.
    if (draft.moveTo(next)) { lay(first); laid = own(); unsaved = false; draftLine.hidden = true; }
    if (!unsaved && JSON.stringify(kept()) === JSON.stringify(first)) restore();
    showActions();
    paintCheck();
  }) : null;

  return {
    el: root,
    values: values,
    /** Put a text there, such as one an AI wrote; a template may replace it without asking. @param {any} next */
    setValues(next) { lay(next); laid = own(); showActions(); soon(); },
    merged: merged,
    /** Any part of the spec; what is written stays unless the patch has `values`. @param {Record<string, any>} patch */
    set(patch) {
      const p = patch || {};
      Object.assign(conf, p);
      if ('subject' in p || 'fields' in p) redraw();
      if (p.values) { lay(p.values); laid = own(); }
      paint();
      if ('templates' in p || 'recipients' in p) followAll();
    },
    destroy() {
      if (gone) return;
      keepDraft();
      gone = true;
      if (timer) clearTimeout(timer);
      offs.forEach(function (off) { off(); });
      if (offPerson) offPerson();
      templates.destroy();
      recipients.destroy();
      links.destroy();
      editor.destroy();
      root.remove();
    },
  };
}
