/**
 * @file atelier/importer.js
 * @description Records in from a file: CSV, Excel, JSON, contact cards or pasted rows. The person chooses
 *   the file, sees which column goes to which field, checks what will be added and what will not, imports,
 *   and can undo it. The fields, their labels and their rules come from the app's data model.
 *
 *   NOTHING IS STORED BEFORE THE PERSON HAS SEEN IT, and what was stored can be taken back.
 *
 *   THE FLOW KEEPS ITS PLACE while the person visits another page, for as long as the app keeps the element:
 *   nothing here ends when the element leaves the page. destroy() ends it, and stops an import that runs.
 * @parts importer root · step · body · said · acts · field · source · example · warning · settings · counts · note · preview · progress
 * @variants importer dense · plain
 * @tokens importer --ak-import-gap
 * @use importer edit · act
 * @fork importer Do not fork it for one more column or another store: `prepare(rec, row)` changes what is stored and `save(recs, …)` replaces the storing.
 * @structure importer(spec) → { el, step, read, reset, set, destroy }
 * @usage
 *   AIMEAT.atelier.importer({ target: '#in', kinds: [
 *     { from: model.person, key: 'email', make: ['company'], aliases: { email: ['Contact email'] } }, model.company] });
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, clear, resolve, keepFocus, whileBusy, uid } from './dom.js';
import { partEl, applyVariant } from './parts-model.js';
import { dropzone } from './parts.js';
import { table as plainTable } from './table.js';
import { meter } from './record-parts.js';
import { standIn } from './model-bind.js';
import { i18n } from './i18n.js';
import { num } from '../_core/format.js';
import { readTable, MAX_BYTES, MAX_ROWS } from './importer-files.js';
import { kindsOf, labelOf, fieldsOf, takesCards, guessKind, guessMap, settingsFor, readBy, fieldReport, plan, plannedText, neededMakes } from './importer-map.js';
import { newRun, store, tryOut, undo } from './importer-run.js';
import { tm } from './importer-i18n.js';

/** What the picker offers for each source. An old .xls is offered too, so that the refusal can say what to do. */
const ACCEPT = {
  csv: ['.csv', '.tsv', '.txt'], xlsx: ['.xlsx', '.xlsm', '.xls'], json: ['.json'], vcard: ['.vcf', '.vcard'],
};
const SOURCES = ['csv', 'xlsx', 'json', 'vcard', 'paste'];
/** So many rows with a reason, records and names are listed. */
const REASONS_AT_MOST = 200;
const RECORDS_AT_MOST = 25;
const NAMES_AT_MOST = 20;
/** The bar is drawn again at most this often. */
const BAR_MS = 100;

/** How a field is read, in words. @param {any} col @param {any} f */
function readsAs(col, f) {
  if (f.type === 'ref') return tm('as.ref', { what: col.model[f.to].label });
  return tm('as.' + ({ longtext: 'text', markdown: 'text' }[f.type] || f.type));
}

/**
 * @param {{
 *   target?: string|Element, kinds: any, sources?: ('csv'|'xlsx'|'json'|'vcard'|'paste')[], currency?: string,
 *   onDone?: (result: { kind: any, created: number, updated: number, skipped: number, invalid: number, failed: { line: number, message: string }[], stopped: string|null }) => void,
 *   variant?: 'dense'|'plain', look?: string,
 * }} spec  `kinds` is a collection of the data model, or a list of collections and of
 *   `{ from, label, fields, aliases, key, make, otherwise, prepare, save, check, size, vcard }` (ImportKind in importer-map.js).
 *   `sources` leaves out what the app does not take, and `currency` is of an amount that names none.
 *   `onDone` is called when an import ends; one that stopped and goes on calls it again with the sums so far
 * @returns {{ el: HTMLElement, step: () => string, read: (input: File|Blob|string) => Promise<void>, reset: () => void, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function importer(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  let kinds = kindsOf(conf.kinds);
  const root = partEl('section', 'ak-root ak-import', 'root', { 'aria-label': tm('title') });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  applyVariant(root, conf, ['dense', 'plain']);
  const head = partEl('h3', 'ak-import__step', 'step', { tabindex: '-1' });
  const body = partEl('div', 'ak-import__body', 'body');
  const said = partEl('p', 'ak-import__said', 'said', { role: 'alert', hidden: true });
  const live = el('p', { class: 'ak-import__live', role: 'status' });
  const acts = partEl('div', 'ak-import__acts', 'acts');
  root.append(head, body, live, said, acts);
  if (conf.target) resolve(conf.target).appendChild(root);

  const start = function () {
    return /** @type {any} */ ({ step: 'choose', table: null, kind: 0, map: {}, chosen: {}, plan: null, unnamed: 0, run: null, total: 0, done: 0, halt: false, pasted: '', undone: null });
  };
  let at = start();
  /** A newer file, or the end of the part, makes the answer of an older read worth nothing. */
  let turn = 0;
  let gone = false;
  /** @type {{ destroy: () => void }[]} */
  let drawn = [];
  /** @type {any} */
  let bar = null;
  /** What each column holds as each field, until a setting changes. @type {Map<string, any>} */
  let reports = new Map();

  const kindNow = function () { return kinds[at.kind]; };
  const say = function (/** @type {string} */ text) { said.textContent = text; said.hidden = !text; };
  const keep = function (/** @type {any} */ part) { drawn.push(part); return part; };

  /** @param {string} name @param {string} label @param {() => any} run @param {string} [look] */
  function button(name, label, run, look) {
    const b = el('button', { type: 'button', class: 'ak-btn' + (look ? ' ak-btn--' + look : ''), 'data-ak-act': name, 'data-ak-key': 'act-' + name, 'data-ak-noguard': true });
    b.textContent = label;
    b.addEventListener('click', function () {
      const work = run();
      if (work && typeof work.then === 'function') whileBusy(b, work).catch(function (e) { console.error('[atelier] importer:', e); say((e && e.message) || String(e)); });
    });
    return b;
  }

  /** @param {string} step */
  function go(step) {
    at.step = step;
    say('');
    live.textContent = '';
    paint();
    // The button that was pressed is gone, so the keyboard goes to where the new step begins.
    if (root.isConnected) head.focus({ preventScroll: true });
  }

  function reset() {
    turn++;
    at.halt = true;
    at = start();
    reports = new Map();
    go('choose');
  }

  /* ── 1. The file ─────────────────────────────────────────────────────────────────────── */

  const sources = function () {
    const cards = kinds.some(function (k) { return takesCards(k, kinds); });
    return (conf.sources || SOURCES).filter(function (/** @type {string} */ s) { return s !== 'vcard' || cards; });
  };

  /** @param {File|Blob|string} input */
  async function read(input) {
    const mine = ++turn;
    at.halt = true;
    const text = typeof input === 'string';
    say('');
    live.textContent = tm('reading');
    try {
      const table = await readTable(text ? { text: /** @type {string} */ (input) } : { file: /** @type {File} */ (input) }, sources());
      if (mine !== turn) return;
      at = Object.assign(start(), { table: table, pasted: text ? input : '' });
      at.kind = guessKind(table, kinds);
      remap();
      go('map');
    } catch (e) {
      if (mine !== turn) return;
      live.textContent = '';
      const code = /** @type {any} */ (e).code;
      const own = code && tm('refused.' + code, /** @type {any} */ (e).vars);
      if (!own) console.error('[atelier] importer: the file could not be read', e);
      if (at.step !== 'choose') { at = start(); paint(); }
      say(own || tm('refused.other', { message: /** @type {Error} */ (e).message }));
    }
  }

  function paintChoose() {
    const from = sources();
    const files = from.filter(function (/** @type {string} */ s) { return s !== 'paste'; });
    if (files.length) {
      const named = { csv: 'CSV', xlsx: 'Excel (.xlsx)', json: 'JSON', vcard: tm('cards') };
      keep(dropzone({
        target: body, label: tm('drop'), accept: files.flatMap(function (/** @type {string} */ s) { return /** @type {any} */ (ACCEPT)[s]; }), maxBytes: MAX_BYTES,
        hint: tm('limits', { kinds: files.map(function (/** @type {string} */ s) { return /** @type {any} */ (named)[s]; }).join(', '), rows: num(MAX_ROWS) }),
        onFiles: function (list) { read(list[0]); },
      }));
    }
    if (from.indexOf('paste') < 0) return;
    const id = uid('ak-import');
    const area = /** @type {HTMLTextAreaElement} */ (el('textarea', { id: id, class: 'ak-input ak-input--area', rows: '4', 'data-ak-part': 'paste', 'data-ak-key': 'paste', spellcheck: 'false' }));
    area.value = at.pasted;
    area.addEventListener('input', function () { at.pasted = area.value; });
    body.appendChild(el('div', { class: 'ak-import__paste' }, [
      el('label', { for: id, class: 'ak-form__label' }, tm('pasteLabel')), area,
      button('paste', tm('pasteGo'), function () { return area.value.trim() ? read(area.value) : say(tm('pasteEmpty')); }),
    ]));
  }

  /* ── 2. The columns ──────────────────────────────────────────────────────────────────── */

  function remap() { at.map = guessMap(at.table, kindNow()); at.chosen = {}; reports = new Map(); }

  /** The settings in force: what the person chose, else what the file shows. @param {ReturnType<typeof settingsFor>} ask */
  const inForce = function (ask) {
    return Object.assign({ decimal: ask.decimal.value, dates: ask.dates.value, currency: ask.currency.value, twice: ask.twice.value }, at.chosen);
  };

  /** @param {number} i */
  const columnName = function (i) {
    const c = at.table.columns[i];
    return c.means ? tm('card.' + c.means) + (c.nth > 1 ? ' ' + c.nth : '') : c.name;
  };

  /** A choice with its label. @param {string} key @param {string} label @param {{ value: string, label: string }[]} options @param {string} value @param {(v: string) => void} onPick @param {string} [part] */
  function choice(key, label, options, value, onPick, part) {
    const id = uid('ak-import');
    const s = /** @type {HTMLSelectElement} */ (el('select', { id: id, class: 'ak-input', 'data-ak-key': key, 'data-ak-part': part || null }));
    options.forEach(function (o) { s.appendChild(el('option', { value: o.value }, o.label)); });
    s.value = value;
    s.addEventListener('change', function () { say(''); onPick(s.value); keepFocus(root, paint); });
    return { label: el('label', { for: id, class: 'ak-form__label' }, label), select: s };
  }

  function paintMap() {
    const kind = kindNow();
    const col = kind.from;
    const ask = settingsFor(at.table, kind, at.map, conf.currency);
    const settings = inForce(ask);
    const by = readBy(kind, settings);
    body.appendChild(partEl('p', 'ak-import__found', 'note')).textContent = tm('found', { n: num(at.table.rows.length), name: at.table.name || tm('pasted') });
    if (kinds.length > 1) {
      const what = choice('kind', tm('what'), kinds.map(function (k, i) { return { value: String(i), label: labelOf(k) }; }), String(at.kind), function (v) { at.kind = Number(v); remap(); });
      body.appendChild(el('div', { class: 'ak-import__setting' }, [what.label, what.select]));
    }

    const list = el('ul', { class: 'ak-import__fields' });
    const columns = [{ value: '-1', label: tm('unused') }].concat(at.table.columns.map(function (/** @type {any} */ _c, /** @type {number} */ i) { return { value: String(i), label: columnName(i) }; }));
    fieldsOf(kind).forEach(function (n) {
      const f = col.fields[n];
      const column = at.map[n] === undefined ? -1 : at.map[n];
      const key = [n, column, settings.decimal, settings.dates, settings.currency, i18n.lang()].join('\n');
      if (!reports.has(key)) reports.set(key, fieldReport(at.table, kind, n, column, by));
      const seen = reports.get(key);
      const one = choice('field-' + n, f.label, columns, String(column), function (v) { at.map[n] = Number(v); }, 'source');
      one.select.setAttribute('aria-label', tm('source', { field: f.label }));
      if (f.required) one.label.appendChild(el('span', { class: 'ak-import__must' }, ' (' + tm('required') + ')'));
      const about = [];
      if (column >= 0) {
        const example = !seen.filled ? tm('empty') : !seen.example ? '' : seen.shown === seen.example ? tm('example', { value: seen.example }) : tm('exampleRead', { value: seen.example, shown: seen.shown });
        about.push(partEl('span', 'ak-import__example', 'example', { text: example.length > 160 ? example.slice(0, 160) + '…' : example }));
        if (seen.bad) about.push(partEl('span', 'ak-import__warning', 'warning', { text: tm('someBad', { bad: num(seen.bad), n: num(seen.filled), says: seen.says }) }));
      }
      const line = partEl('li', 'ak-import__field', 'field', { 'data-ak-field': n, 'data-ak-warns': seen.bad ? true : null });
      line.append(el('div', { class: 'ak-import__name' }, [one.label, el('span', { class: 'ak-import__as' }, readsAs(col, f))]), one.select, el('div', { class: 'ak-import__about' }, about));
      list.appendChild(line);
    });
    body.appendChild(list);

    const used = new Set(Object.values(at.map));
    const left = at.table.columns.map(function (/** @type {any} */ _c, /** @type {number} */ i) { return i; }).filter(function (/** @type {number} */ i) { return !used.has(i); }).map(columnName);
    if (left.length) body.appendChild(partEl('p', 'ak-import__found', 'note')).textContent = tm('leftOut', { names: shortened(left) });

    const box = partEl('fieldset', 'ak-import__settings', 'settings');
    box.appendChild(el('legend', { class: 'ak-form__label' }, tm('settings')));
    const add = function (/** @type {string} */ name, /** @type {{ value: string, label: string }[]} */ options) {
      const s = choice('set-' + name, tm(name), options, settings[name], function (v) { at.chosen[name] = v; });
      box.appendChild(el('div', { class: 'ak-import__setting' }, [s.label, s.select]));
    };
    if (ask.decimal.asks) add('decimal', [{ value: '.', label: tm('decimal.dot') }, { value: ',', label: tm('decimal.comma') }]);
    if (ask.dates.asks) add('dates', [{ value: 'dmy', label: tm('dates.dmy') }, { value: 'mdy', label: tm('dates.mdy') }]);
    if (ask.currency.asks) {
      const codes = Array.from(new Set([ask.currency.own, conf.currency, 'EUR', 'USD', 'GBP', 'SEK', 'NOK', 'DKK'].filter(Boolean)));
      add('currency', (ask.currency.column ? [{ value: 'column', label: tm('currency.column') }] : []).concat(codes.map(function (c) { return { value: c, label: c }; })));
    }
    if (ask.twice.asks) add('twice', ['skip', 'update', 'new'].map(function (v) { return { value: v, label: tm('twice.' + v) }; }));
    if (box.children.length > 1) body.appendChild(box);

    acts.append(button('next', tm('next'), function () { return toPreview(settings); }, 'primary'), button('cancel', tm('cancel'), reset));
  }

  /** The first names of a long list, and how many more there are. @param {string[]} names */
  function shortened(names) {
    const more = names.length - NAMES_AT_MOST;
    return names.slice(0, NAMES_AT_MOST).join(', ') + (more > 0 ? ' ' + tm('andMore', { n: num(more) }) : '');
  }

  /* ── 3. The check ────────────────────────────────────────────────────────────────────── */

  /** The collections a kind reads: its own and those its fields point at. @param {any} kind @returns {any[]} */
  function reads(kind) {
    const col = kind.from;
    return [col].concat(fieldsOf(kind).filter(function (n) { return col.fields[n].type === 'ref'; }).map(function (n) { return col.model[col.fields[n].to]; }));
  }

  /** @param {any} settings */
  async function toPreview(settings) {
    const kind = kindNow();
    const col = kind.from;
    const mapped = Object.keys(at.map).filter(function (n) { return at.map[n] >= 0; });
    // What the app's own code fills in is not known before it runs, so it is not asked for here.
    const needs = kind.prepare ? [] : fieldsOf(kind).filter(function (n) { const f = col.fields[n]; return f.required && !f.when && f.default === undefined && at.map[n] < 0; });
    if (!mapped.length) { say(tm('needsAny')); return; }
    if (needs.length) { say(tm('needs', { names: needs.map(function (n) { return col.fields[n].label; }).join(', ') })); return; }
    const mine = turn;
    at.settings = settings;
    say('');
    live.textContent = tm('checking');
    await Promise.all(reads(kind).map(function (c) { return c.state === 'ready' ? c : c.load(); }));
    if (mine !== turn || gone) return;
    at.plan = null;
    at.unnamed = 0;
    at.tried = null;
    if (reads(kind).every(function (c) { return c.state === 'ready'; })) {
      at.plan = plan({ table: at.table, kind: kind, map: at.map, settings: settings });
      if (kind.save && kind.check) {
        try {
          const tried = await tryOut(kind, at.plan.rows, settings.twice);
          if (mine !== turn || gone) return;
          takeTrial(tried);
        } catch (e) {
          if (mine !== turn || gone) return;
          live.textContent = '';
          say(tm('tryFailed', { why: /** @type {Error} */ (e).message || String(e) }));
          return;
        }
      }
    }
    go('preview');
  }

  /** The app's own save refuses rows the model takes, and counts what it would do. @param {import('./importer-run.js').Trial} tried */
  function takeTrial(tried) {
    const p = at.plan;
    const says = new Map();
    tried.skips.forEach(function (s) { says.set(s.line, ['skip', s.message || tm('isThere')]); });
    tried.failed.forEach(function (f) { says.set(f.line, ['invalid', f.message]); });
    let left = 0;
    p.rows.forEach(function (/** @type {any} */ r) {
      const said = says.get(r.line);
      if (!said || (r.state !== 'new' && r.state !== 'update')) return;
      r.state = said[0];
      r.reason = said[1];
      if (said[0] === 'skip') left++; else p.counts.invalid++;
    });
    p.makes = neededMakes(kindNow().from, p.rows, p.makes);
    // Skipped rows the save only counted still go to it, and the import counts them then.
    at.unnamed = Math.max(0, tried.skipped - left);
    Object.assign(p.counts, { new: tried.created, update: tried.updated, skip: p.counts.skip + left + at.unnamed });
  }

  /** @param {[string, number][]} list */
  function counts(list) {
    const box = partEl('dl', 'ak-import__counts', 'counts');
    list.forEach(function (c) { box.appendChild(el('div', { class: 'ak-import__count', 'data-ak-count': c[0] }, [el('dt', {}, tm('count.' + c[0])), el('dd', {}, num(c[1]))])); });
    body.appendChild(box);
  }

  /** Rows with their reasons, the first of them. @param {string} title @param {{ line: number, reason: string }[]} rows @param {string} name */
  function reasons(title, rows, name) {
    if (!rows.length) return;
    const box = el('section', { class: 'ak-import__part', 'data-ak-list': name }, [el('h4', { class: 'ak-import__title' }, title)]);
    body.appendChild(box);
    keep(plainTable({
      target: box, caption: title, key: function (_r, i) { return String(i); },
      columns: [{ key: 'line', label: tm('line'), align: 'right' }, { key: 'reason', label: tm('reason') }],
      rows: rows.slice(0, REASONS_AT_MOST).map(function (r) { return { line: num(r.line), reason: r.reason }; }),
    })).el.setAttribute('data-ak-wraps', '');
    cut(box, REASONS_AT_MOST, rows.length);
  }

  /** @param {HTMLElement} box @param {number} shown @param {number} total */
  function cut(box, shown, total) {
    if (total > shown) box.appendChild(el('p', { class: 'ak-import__found' }, tm('firstOf', { n: num(shown), total: num(total) })));
  }

  /** @param {string} title @param {string[]} lines @param {string} name */
  function named(title, lines, name) {
    if (!lines.length) return;
    const more = lines.length - NAMES_AT_MOST;
    body.appendChild(el('section', { class: 'ak-import__part', 'data-ak-list': name }, [
      el('h4', { class: 'ak-import__title' }, title),
      el('ul', { class: 'ak-import__names' }, lines.slice(0, NAMES_AT_MOST).concat(more > 0 ? [tm('andMore', { n: num(more) })] : []).map(function (l) { return el('li', {}, l); })),
    ]));
  }

  function paintPreview() {
    const kind = kindNow();
    const col = kind.from;
    const back = button('back', tm('back'), function () { go('map'); });
    const cancel = button('cancel', tm('cancel'), reset);
    if (!at.plan) {
      const late = reads(kind).find(function (c) { return c.state !== 'ready'; }) || col;
      keep(standIn(late, body));
      const off = late.on(function () { if (late.state === 'ready') toPreview(at.settings); });
      keep({ destroy: off });
      acts.append(back, cancel);
      return;
    }
    const p = at.plan;
    counts([['new', p.counts.new], ['update', p.counts.update], ['skip', p.counts.skip], ['invalid', p.counts.invalid]]);
    const goesIn = p.rows.filter(function (/** @type {any} */ r) { return r.state === 'new' || r.state === 'update'; });
    reasons(tm('invalidTitle'), p.rows.filter(function (/** @type {any} */ r) { return r.state === 'invalid'; }), 'invalid');
    named(tm('missingTitle'), p.missing.map(function (/** @type {any} */ m) { return tm('missing', { label: m.label, name: m.name, n: num(m.rows) }); }), 'missing');
    named(tm('makesTitle'), p.makes.map(function (/** @type {any} */ m) { return tm('makes', m); }), 'makes');
    if (goesIn.length) {
      const names = fieldsOf(kind).filter(function (n) { return goesIn.slice(0, RECORDS_AT_MOST).some(function (/** @type {any} */ r) { return plannedText(kind, r, n) !== ''; }); });
      const title = tm('previewTitle');
      const box = partEl('section', 'ak-import__part', 'preview');
      box.appendChild(el('h4', { class: 'ak-import__title' }, title));
      body.appendChild(box);
      const drawnTable = keep(plainTable({
        target: box, caption: title, key: function (row) { return row.key; },
        columns: /** @type {import('./table.js').TableColumn[]} */ ([{ key: 'line', label: tm('line'), align: 'right' }, { key: 'does', label: tm('does') }]).concat(names.map(function (n) {
          return { key: 'field-' + n, label: col.fields[n].label, align: col.fields[n].type === 'number' || col.fields[n].type === 'money' ? 'right' : 'left' };
        })),
        rows: goesIn.slice(0, RECORDS_AT_MOST).map(function (/** @type {any} */ r) {
          /** @type {any} */
          const row = { key: String(r.line), line: num(r.line), does: tm('count.' + r.state) };
          names.forEach(function (n) { const text = plannedText(kind, r, n); row['field-' + n] = text.length > 80 ? text.slice(0, 80) + '…' : text; });
          return row;
        }),
      }));
      // A table wider than its box is scrolled with the keyboard too.
      Object.entries({ tabindex: '0', role: 'region', 'aria-label': title }).forEach(function (a) { drawnTable.el.setAttribute(a[0], a[1]); });
      cut(box, RECORDS_AT_MOST, goesIn.length);
      acts.appendChild(button('go', tm('go', { n: num(goesIn.length) }), function () { start_(goesIn, newRun()); }, 'primary'));
    } else body.appendChild(el('p', { class: 'ak-import__found' }, tm('nothing')));
    reasons(tm('skippedTitle'), p.rows.filter(function (/** @type {any} */ r) { return r.state === 'skip'; }), 'skipped');
    acts.append(back, cancel);
  }

  /* ── 4. The import ───────────────────────────────────────────────────────────────────── */

  /** @param {any[]} rows @param {import('./importer-run.js').ImportRun} run */
  async function start_(rows, run) {
    const mine = at;
    const before = run.created + run.updated + run.failed.length;
    at.run = run;
    at.halt = false;
    at.done = before;
    if (!before) at.total = rows.length;
    let last = 0;
    go('run');
    await store(run, {
      kind: kindNow(), rows: rows, twice: at.settings.twice,
      halted: function () { return mine.halt || gone; },
      onProgress: function (done, total) {
        mine.done = before + done;
        if (mine !== at || !bar || (Date.now() - last < BAR_MS && done < total)) return;
        last = Date.now();
        bar.set({ value: mine.done });
      },
    });
    if (conf.onDone) {
      try {
        conf.onDone({ kind: kindNow().from, created: run.created, updated: run.updated, skipped: run.skipped + mine.plan.counts.skip - mine.unnamed, invalid: mine.plan.counts.invalid, failed: run.failed.slice(), stopped: run.stopped });
      } catch (e) { console.error('[atelier] importer: onDone threw', e); }
    }
    if (mine === at && !gone) go('result');
  }

  function paintRun() {
    bar = keep(meter({ target: body, label: tm('progress'), value: at.done, of: at.total }));
    acts.appendChild(button('stop', tm('stop'), function () { at.halt = true; }));
  }

  function paintResult() {
    const run = at.run;
    const into = num(run.created + run.updated);
    const note = partEl('p', 'ak-import__note', 'note');
    note.textContent = at.undone ? (at.undone.kept ? tm('undoneKept', { n: num(at.undone.kept) }) : tm('undone'))
      : run.stopped ? tm('stopped.' + run.stopped, { n: into, total: num(at.total), why: run.why }) : tm('done');
    note.toggleAttribute('data-ak-warns', !!run.stopped && !at.undone);
    body.appendChild(note);
    if (!at.undone) {
      counts([['created', run.created], ['updated', run.updated], ['skip', run.skipped + at.plan.counts.skip - at.unnamed], ['invalid', at.plan.counts.invalid], ['failed', run.failed.length]]);
      reasons(tm('failedTitle'), run.failed.map(function (/** @type {any} */ f) { return { line: f.line, reason: f.message }; }), 'failed');
      if (run.rest.length) acts.appendChild(button('rest', tm('rest', { n: num(run.rest.length) }), function () { start_(run.rest, run); }, 'primary'));
    }
    if (run.canUndo) acts.appendChild(button('undo', tm('undo'), async function () {
      const mine = at;
      live.textContent = tm('undoing');
      const out = await undo(run);
      if (mine !== at || gone) return;
      if (!run.canUndo) at.undone = out;
      go('result');
      if (out.failed.length) say(tm('undoFailed', { why: out.failed[0] }));
    }));
    acts.appendChild(button('another', tm('another'), reset));
  }

  /* ── The part ────────────────────────────────────────────────────────────────────────── */

  const PAINT = { choose: paintChoose, map: paintMap, preview: paintPreview, run: paintRun, result: paintResult };
  const NUMBER = { choose: 1, map: 2, preview: 3, run: 4, result: 4 };

  function paint() {
    bar = null;
    drawn.forEach(function (d) { d.destroy(); });
    drawn = [];
    clear(body);
    clear(acts);
    root.setAttribute('data-ak-step', at.step);
    root.setAttribute('aria-label', tm('title'));
    head.textContent = tm('step', { n: /** @type {any} */ (NUMBER)[at.step], name: tm('step.' + at.step) });
    /** @type {any} */ (PAINT)[at.step]();
    acts.hidden = !acts.firstChild;
  }

  const offWords = i18n.onChange(function () { keepFocus(root, paint); });
  paint();
  return {
    el: root,
    /** Where the person is: choose, map, preview, run or result. */
    step: function () { return at.step; },
    /** Read a file or a text the app already has, such as one shared to it. */
    read: read,
    /** Begin again, with nothing chosen. */
    reset: reset,
    /** Other kinds, sources or currency. A file that is being matched stays; its columns are guessed again when the kinds change. */
    set: function (patch) {
      Object.assign(conf, patch || {});
      if (patch && patch.kinds) {
        kinds = kindsOf(patch.kinds);
        if (at.table && (at.step === 'map' || at.step === 'preview')) { at.kind = guessKind(at.table, kinds); at.step = 'map'; remap(); }
      }
      // An import that runs was started with what the person saw.
      if (at.step !== 'run') keepFocus(root, paint);
    },
    destroy: function () {
      gone = true;
      turn++;
      at.halt = true;
      offWords();
      drawn.forEach(function (d) { d.destroy(); });
      drawn = [];
      root.remove();
    },
  };
}
