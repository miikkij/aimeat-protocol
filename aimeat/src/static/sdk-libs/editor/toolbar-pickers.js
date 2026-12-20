/**
 * @file editor/toolbar-pickers.js
 * @description The two toolbar buttons of aimeat-editor that ask the app before they write. The page
 *   link button is shown when the app passes toolbar(adapter, { pickPage }); on a press it awaits the
 *   app's picker and writes [[target]] or [[target|label]] at the cursor. The live-data button, when
 *   the app passes { pickKey }, awaits the app's key picker and writes the aimeat-memory code fence
 *   for that key (the block aimeat-markdown renders as live data) instead of the template with a
 *   placeholder key. A picker that answers null, answers nothing usable or throws writes nothing.
 *   The text and the insert are separate functions (pageLinkText, liveDataBlock, runPicker), so they
 *   are tested without CodeMirror and without a document.
 * @structure MAX_PICK · pageLinkText(answer) · liveDataBlock(key) · runPicker(pick, toText, insert) ·
 *   pickerButton(word, run)
 * @usage import { pageLinkText, runPicker, pickerButton } from './toolbar-pickers.js';
 *   pickerButton(words.pageLink, function () { return runPicker(opts.pickPage, pageLinkText, A.insert.bind(A)); });
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-markdown-and-aimeat-editor-serve-their-libraries-from).
 */

var BT = String.fromCharCode(96); // backtick
var FENCE = BT + BT + BT;

/** The longest target, label or key a picker may answer, in characters. Same as aimeat-markdown's page-link cap. */
export const MAX_PICK = 200;

/**
 * A picked value as one clean line: trimmed, no line break, no bracket or pipe that would end the
 * page link early, within MAX_PICK. Anything else answers ''.
 * @param {unknown} v
 * @param {boolean} forLink  whether brackets and the pipe are refused (a page link) or allowed (a key)
 * @returns {string}
 */
function cleanPick(v, forLink) {
  if (typeof v !== 'string') return '';
  var s = v.trim();
  if (!s || s.length > MAX_PICK) return '';
  for (var i = 0; i < s.length; i++) {
    var c = s[i];
    if (c === '\n' || c === '\r') return '';
    if (forLink && (c === '[' || c === ']' || c === '|')) return '';
    if (!forLink && c === BT) return '';
  }
  return s;
}

/**
 * @typedef {object} PagePick
 * @property {string} target  the page the link points to
 * @property {string} [label]  the text the reader sees; left out or equal to the target, the link is [[target]]
 */

/**
 * The page link for what the page picker answered: [[target]], or [[target|label]] when the label
 * differs from the target. A bare string counts as the target. null for an answer with no usable target.
 * @param {PagePick|string|null|undefined} answer
 * @returns {string|null}
 */
export function pageLinkText(answer) {
  if (answer == null) return null;
  var target = cleanPick(typeof answer === 'string' ? answer : answer.target, true);
  if (!target) return null;
  var label = typeof answer === 'string' ? '' : cleanPick(answer.label, true);
  return label && label !== target ? '[[' + target + '|' + label + ']]' : '[[' + target + ']]';
}

/**
 * The live-data block for a memory key: a code fence with the info string aimeat-memory and one
 * key line, on lines of its own. null for a key that is not one clean line.
 * @param {string|null|undefined} key
 * @returns {string|null}
 */
export function liveDataBlock(key) {
  var k = cleanPick(key, false);
  if (!k) return null;
  return '\n' + FENCE + 'aimeat-memory\nkey: ' + k + '\n' + FENCE + '\n';
}

/**
 * Ask the app's picker, turn its answer into text and insert it. Nothing is inserted when the picker
 * is missing, throws, rejects, answers null or answers something toText refuses.
 * @template T
 * @param {(() => (T|Promise<T>))|null|undefined} pick  the app's picker
 * @param {(answer: T) => (string|null)} toText
 * @param {(text: string) => void} insert  writes the text at the cursor (adapter.insert)
 * @returns {Promise<boolean>}  whether text was inserted
 */
export async function runPicker(pick, toText, insert) {
  if (typeof pick !== 'function') return false;
  var answer;
  try { answer = await pick(); } catch (e) {
    console.warn('[aimeat-editor] The app\'s picker failed, so nothing was inserted:', e);
    return false;
  }
  if (answer == null) return false;
  var text = toText(answer);
  if (!text) return false;
  insert(text);
  return true;
}

/**
 * A toolbar button that runs a picker: a real button of type button, with the word's label, title
 * and accessible name. It is disabled while the picker is open, so a second press does not open a
 * second picker.
 * @param {{ label: string, title: string }} word
 * @param {() => Promise<boolean>} run
 * @returns {HTMLButtonElement}
 */
export function pickerButton(word, run) {
  var btn = /** @type {HTMLButtonElement} */ (document.createElement('button'));
  btn.type = 'button';
  btn.className = 'aimeat-ed-tb';
  btn.textContent = word.label;
  btn.title = word.title;
  btn.setAttribute('aria-label', word.title);
  btn.addEventListener('click', function (ev) {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    if (btn.disabled) return;
    btn.disabled = true;
    Promise.resolve()
      .then(run)
      .catch(function (e) { console.warn('[aimeat-editor] A toolbar picker failed:', e); return false; })
      .then(function () { btn.disabled = false; });
  });
  return btn;
}
