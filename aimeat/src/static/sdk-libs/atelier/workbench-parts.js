/**
 * @file atelier/workbench-parts.js
 * @description Two more workbench pieces, drawn in the approved mail intake app design and built by
 *   hand in that app before they came here (wish kittiin-kehotepaneeli, 2026-09-29):
 *
 *     promptPanel  the way a person's OWN AI helps without a key on this node: step 1 shows a short
 *                  preview of the prompt with Copy and Show all, step 2 (when an answer is expected)
 *                  is a white box to paste the answer in and one button that hands it back parsed.
 *                  Two columns on a wide card, one on a phone.
 *     queueRow     one work item in a queue list, as the design draws it: who and when on a small
 *                  line, the subject, then chips (the class) and, when it waits, why in its tone.
 *                  It is the CONTENT of a list row: pass it as `parts: { row: ... }` to list or
 *                  listDetail, and the kit keeps the keying, the pick and the selection mark.
 *
 *   THE PROMPT PANEL PARSES, IT DOES NOT DECIDE. With `expect: 'json'` it finds the JSON object in
 *   what was pasted (fenced or not) and hands it to `onResult`; what the object means, and showing
 *   the changes before saving them, stays the app's.
 * @structure promptPanel · queueRow · parseAnswer
 * @usage  AIMEAT.atelier.promptPanel({ target: host, prompt: buildPrompt, expect: 'json', onResult: preview });
 *         AIMEAT.atelier.listDetail({ target: box, items, renderDetail,
 *           parts: { row: function (it) { return AIMEAT.atelier.queueRow({ who: it.from, when: it.at,
 *             title: it.subject, chips: [{ text: it.klass }], note: it.waits ? { text: 'Extraction failed', tone: 'warn' } : null }); } } });
 * @parts promptPanel root · col · step · preview · copy · toggle · answer · apply
 * @fork promptPanel Two columns of your own; copy .ak-promptpanel* out of workbench.css and keep the parse in parseAnswer.
 * @use promptPanel copy · edit
 * @parts queueRow root · top · who · when · title · chips · chip · note
 * @fork queueRow Build your own row content; copy .ak-qrow* out of workbench.css.
 * @use queueRow list · status
 * @version-history
 *   v0.84.0 — 2026-12-26 — promptPanel takes `value`, the answer the box starts with, and empties the box when `onResult` answers true.
 *   v0.1.3 — 2026-12-07 — parseAnswer takes a JSON array too: the prompt panel refused an array of two
 *     or more objects, because it cut the text between the outermost braces.
 *   v0.1.2 — 2026-10-01 — Copy goes through the kit's copy() (the platform's clipboard code, with
 *     its fallback). When the browser refuses, the whole prompt opens, selected, and a toast says
 *     to press Ctrl+C; before, the refusal surfaced as a raw error toast.
 *   v0.1.1 — 2026-09-29 — A one-line prompt's preview says "1 line" (promptLine1), not "1 lines".
 *   v0.1.0 — 2026-09-29 — Initial.
 */
import { el, clear, resolve, whileBusy, uid } from './dom.js';
import { t } from './i18n.js';
import { toast } from './parts-ui.js';
import { copy, selectForHand } from './copy.js';
import { tu } from './copy-upload-i18n.js';

/**
 * JSON.parse that answers undefined for text that is not JSON.
 * @param {string} s
 * @returns {any}
 */
function tryJson(s) {
  // A parse that fails IS the answer: this span is not JSON.
  try { return JSON.parse(s); } catch { return undefined; }
}

/**
 * The JSON in an answer pasted from a chat window, an object or an array: fences stripped, the whole
 * text tried first, then each span from an opening `{` or `[` to the last matching closer, the
 * earliest first. Null when there is none, so the caller says so in words. Until 2026-12-07 only
 * the span between the outermost braces was taken, so an array of two or more objects was refused.
 * @param {string} text
 * @returns {any|null}
 */
export function parseAnswer(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const whole = tryJson(s);
  if (whole !== null && typeof whole === 'object') return whole;
  const spans = [['{', '}'], ['[', ']']]
    .map(([open, close]) => [s.indexOf(open), s.lastIndexOf(close)])
    .filter(([a, b]) => a >= 0 && b > a)
    .sort((x, y) => x[0] - y[0]);
  for (const [a, b] of spans) {
    const value = tryJson(s.slice(a, b + 1));
    if (value !== null && typeof value === 'object') return value;
  }
  return null;
}

/** A kit button that shows it is working while its promise runs. */
function button(label, cls, part, onClick) {
  const b = el('button', { type: 'button', class: 'ak-btn' + (cls ? ' ' + cls : ''), 'data-ak-part': part, 'data-ak-noguard': true }, label);
  b.addEventListener('click', function () {
    whileBusy(b, Promise.resolve().then(onClick)).catch(function (err) {
      toast({ title: String((err && err.message) || err), tone: 'err' });
    });
  });
  return b;
}

/**
 * THE PROMPT PANEL.
 * @param {{
 *   target?: string|Element,
 *   prompt: string | (() => string),
 *   expect?: 'json'|'text'|null,
 *   onResult?: (value: any, raw: string) => any,
 *   copyLabel?: string, applyLabel?: string, value?: string,
 * }} spec  `value` is what the answer box starts with; the box is emptied when `onResult` answers true
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function promptPanel(spec) {
  const promptText = function () { return typeof spec.prompt === 'function' ? spec.prompt() : String(spec.prompt || ''); };
  const answers = !!(spec.onResult && spec.expect !== null);
  const root = el('div', { class: 'ak-root ak-promptpanel' + (answers ? '' : ' ak-promptpanel--one'), 'data-ak-part': 'root' });

  const shortText = function () {
    const lines = promptText().split('\n');
    return lines[0].slice(0, 120) + '… (' + (lines.length === 1 ? t('promptLine1') : t('promptLines', { n: lines.length })) + ')';
  };
  const one = el('div', { class: 'ak-promptpanel__col', 'data-ak-part': 'col' });
  one.appendChild(el('div', { class: 'ak-promptpanel__step', 'data-ak-part': 'step', text: answers ? t('promptStepCopy') : t('promptStepCopyOnly') }));
  const preview = el('div', { class: 'ak-promptpanel__preview', 'data-ak-part': 'preview', text: shortText() });
  one.appendChild(preview);
  const row = el('div', { class: 'ak-promptpanel__row' });
  let full = false;
  function showFull(on) {
    full = on;
    preview.textContent = full ? promptText() : shortText();
    preview.classList.toggle('ak-promptpanel__preview--full', full);
    toggle.textContent = full ? t('promptHide') : t('promptShowAll');
  }
  row.appendChild(button(spec.copyLabel || t('promptCopy'), 'ak-btn--primary', 'copy', function () {
    return copy(promptText()).then(function (ok) {
      if (ok) { toast({ title: t('promptCopied'), tone: 'ok' }); return; }
      // The browser refused: the whole prompt goes on the screen, selected, for Ctrl+C.
      showFull(true);
      selectForHand(preview);
      toast({ title: tu('copy.promptByHand'), tone: 'warn', ttl: 8000 });
    });
  }));
  const toggle = button(t('promptShowAll'), '', 'toggle', function () { showFull(!full); });
  row.appendChild(toggle);
  one.appendChild(row);
  root.appendChild(one);

  if (answers) {
    const two = el('div', { class: 'ak-promptpanel__col', 'data-ak-part': 'col' });
    const id = uid('ak-pp');
    two.appendChild(el('label', { class: 'ak-promptpanel__step', 'data-ak-part': 'step', for: id, text: t('promptStepPaste') }));
    const area = el('textarea', { id: id, class: 'ak-input ak-input--area ak-promptpanel__answer', 'data-ak-part': 'answer', rows: 4, placeholder: t('promptPastePh') });
    if (spec.value) /** @type {HTMLTextAreaElement} */ (area).value = spec.value;
    const done = function (/** @type {any} */ took) { if (took === true) /** @type {HTMLTextAreaElement} */ (area).value = ''; };
    two.appendChild(area);
    const row2 = el('div', { class: 'ak-promptpanel__row' });
    row2.appendChild(button(spec.applyLabel || t('promptApply'), 'ak-promptpanel__apply', 'apply', function () {
      const raw = /** @type {HTMLTextAreaElement} */ (area).value;
      if (spec.expect === 'json') {
        const value = parseAnswer(raw);
        if (value == null) throw new Error(t('promptNoJson'));
        return Promise.resolve(spec.onResult && spec.onResult(value, raw)).then(done);
      }
      return Promise.resolve(spec.onResult && spec.onResult(raw, raw)).then(done);
    }));
    two.appendChild(row2);
    root.appendChild(two);
  }

  if (spec.target) resolve(spec.target).appendChild(root);
  return {
    el: root,
    destroy() { clear(root); if (root.parentNode) root.parentNode.removeChild(root); },
  };
}

/**
 * THE QUEUE ROW — the content of one work item in a queue list.
 * @param {{
 *   who?: string, when?: string|number|Date, title: string,
 *   chips?: Array<{ text: string }>, note?: { text: string, tone?: 'warn'|'err'|'ok'|'info' }|null,
 * }} spec
 * @returns {HTMLElement}
 */
export function queueRow(spec) {
  const s = spec || { title: '' };
  const root = el('span', { class: 'ak-qrow', 'data-ak-part': 'root' });
  const top = el('span', { class: 'ak-qrow__top', 'data-ak-part': 'top' });
  top.appendChild(el('span', { class: 'ak-qrow__who', 'data-ak-part': 'who', text: s.who || '' }));
  top.appendChild(el('span', { class: 'ak-qrow__when', 'data-ak-part': 'when', text: whenText(s.when) }));
  root.appendChild(top);
  root.appendChild(el('span', { class: 'ak-qrow__title', 'data-ak-part': 'title', text: s.title || '—' }));
  const chips = el('span', { class: 'ak-qrow__chips', 'data-ak-part': 'chips' });
  (s.chips || []).forEach(function (c) {
    if (c && c.text) chips.appendChild(el('span', { class: 'ak-qrow__chip', 'data-ak-part': 'chip', text: c.text }));
  });
  if (s.note && s.note.text) {
    const tone = ['warn', 'err', 'ok', 'info'].indexOf(s.note.tone || '') >= 0 ? s.note.tone : 'warn';
    chips.appendChild(el('span', { class: 'ak-qrow__note ak-tone-text--' + tone, 'data-ak-part': 'note', text: s.note.text }));
  }
  if (chips.firstChild) root.appendChild(chips);
  return root;
}

/** "27.9. 17.32" for a date this year, the day and month and time; a string passes as it is. */
function whenText(when) {
  if (when == null || when === '') return '';
  if (typeof when === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(when)) return when;
  const d = when instanceof Date ? when : new Date(when);
  if (isNaN(d.getTime())) return String(when);
  const pad = function (n) { return String(n).padStart(2, '0'); };
  return d.getDate() + '.' + (d.getMonth() + 1) + '. ' + pad(d.getHours()) + '.' + pad(d.getMinutes());
}
