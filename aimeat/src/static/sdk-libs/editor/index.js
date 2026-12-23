/**
 * @file editor/index.js
 * @description The aimeat-editor library (SDK-libs migration Phase 1). Mounts a CodeMirror 6 markdown
 *   editor (one bundle from this node's /lib/, loaded when the first editor mounts) with markdown
 *   highlighting + a one-dark theme in dark mode, falling back to a plain auto-growing <textarea>
 *   when the bundle does not load or times out — so the editor always works. Exposes a uniform adapter (getValue/setValue/wrap/
 *   prefixLine/focus) a toolbar + save flows target regardless of engine; split() adds a live preview
 *   pane through AIMEAT.md.renderRich. Componentized ESM source esbuild bundles to the IIFE served,
 *   unchanged, at /v1/libs/aimeat-editor.js. Ported from lib-editor.ts.
 * @structure imports attach (namespace) + NODE_URL (config); injectCss/loadCM; mount()/toolbar()/split(); attach('editor', …).
 * @usage <script src="/v1/libs/aimeat-markdown.js"></script><script src="/v1/libs/aimeat-editor.js"></script>
 *   const { adapter } = AIMEAT.editor.split(host, { value: md, onChange: t => dirty = true });
 * @version-history
 *   v1.2.1 — 2026-12-23 — The loading note, the placeholder and the link text in the page's language.
 *   v1.2.0 — 2026-12-20 — toolbar(adapter, opts): the words in English, Finnish and Spanish from the
 *     page's language or opts.lang (toolbar-words.js), each button with an aria-label; opts.pickPage
 *     adds a page-link button that writes [[target]] or [[target|label]], and opts.pickKey makes the
 *     live-data button ask the app for a key and write its aimeat-memory block (toolbar-pickers.js).
 *     The adapter has insert(text). Without the options the toolbar is as before
 *     (wish-aimeat-markdown-and-aimeat-editor-serve-their-libraries-from).
 *   v1.1.0 — 2026-12-19 — CodeMirror loads from this node (/lib/codemirror-md@1.min.js, one file of
 *     25 packages at exact versions) instead of three modules from esm.sh. An app with an editor
 *     makes no request to an outside host, and every package in the editor is the one that was built.
 *   v1.0.2 — 2026-12-11 — @codemirror/lang-markdown 6.3.2 -> 6.5.3 and @codemirror/theme-one-dark 6.1.2 -> 6.1.3, still exact versions.
 *   v1.0.1 — 2026-10-27 — The two CodeMirror modules load by exact version, not by the major-6 range (secaudit2026oct26).
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-editor.ts (SDK-libs migration Phase 1).
 */
import { attach } from '../_core/namespace.js';
import { NODE_URL } from '../_core/config.js';
import { toolbarWords, toolbarLang, EDITOR_TEXTS, BUTTON_ORDER } from './toolbar-words.js';
import { pageLinkText, liveDataBlock, runPicker, pickerButton } from './toolbar-pickers.js';

var BT = String.fromCharCode(96); // backtick
var FENCE = BT + BT + BT;

// CodeMirror comes from THIS node: one file that holds codemirror 6.0.2, @codemirror/lang-markdown
// 6.5.3, @codemirror/theme-one-dark 6.1.3 and the 22 packages they need, each at one exact version
// (scripts/vendor-codemirror.mjs builds it; public/lib/VENDORED.md). It is loaded when the first
// editor mounts. Until 2026-12-19 the three modules were imported from esm.sh, which chose the
// version of every other package on the day a visitor opened the editor (secaudit2026oct26).
var CM_URL = NODE_URL + '/lib/codemirror-md@1.min.js';

var CSS = '.aimeat-ed-host .cm-editor{border:1px solid var(--color-base-300,#3a3a3a);border-radius:8px;font-size:.95rem;background:transparent;}' +
  '.aimeat-ed-host .cm-editor.cm-focused{outline:none;border-color:var(--color-primary,#4f9eff);}' +
  '.aimeat-ed-host .cm-scroller{min-height:280px;max-height:70vh;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;line-height:1.6;}' +
  '.aimeat-ed-host textarea.aimeat-ed-ta{width:100%;border:1px solid var(--color-base-300,#3a3a3a);border-radius:8px;background:transparent;' +
  'font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92rem;line-height:1.6;color:inherit;min-height:280px;padding:.7rem;outline:none;resize:vertical;}' +
  '.aimeat-ed-loading{color:var(--color-base-content,#888);opacity:.7;font-size:.85rem;padding:.8rem;border:1px dashed var(--color-base-300,#3a3a3a);border-radius:8px;}' +
  '.aimeat-ed-toolbar{display:flex;gap:.15rem;flex-wrap:wrap;align-items:center;padding:.35rem .4rem;margin:0 0 .8rem;' +
  'border:1px solid var(--color-base-300,#3a3a3a);border-radius:8px;}' +
  '.aimeat-ed-tb{border:none;background:transparent;border-radius:5px;cursor:pointer;padding:.25rem .5rem;font-size:.82rem;color:inherit;min-height:28px;}' +
  '.aimeat-ed-tb:hover{background:var(--color-base-200,rgba(128,128,128,.15));}' +
  '.aimeat-ed-sep{width:1px;align-self:stretch;background:var(--color-base-300,#3a3a3a);margin:.15rem .25rem;}' +
  '.aimeat-ed-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:1.2rem;align-items:start;}' +
  '.aimeat-ed-preview{border-left:1px solid var(--color-base-300,#3a3a3a);padding-left:1.2rem;min-height:280px;max-height:70vh;overflow-y:auto;}' +
  '@media (max-width:1099px){.aimeat-ed-split{grid-template-columns:1fr;}' +
  '.aimeat-ed-preview{border-left:none;border-top:1px solid var(--color-base-300,#3a3a3a);padding:1rem 0 0;max-height:none;}}';
function injectCss() {
  if (document.getElementById('aimeat-editor-styles')) return;
  var s = document.createElement('style');
  s.id = 'aimeat-editor-styles';
  s.textContent = CSS;
  (document.head || document.documentElement).appendChild(s);
}

var _cmModsP = null;
/** The bundle's global: { basicSetup, EditorView, markdown, oneDark }, once the script has run. */
function loadCM() {
  var w = /** @type {any} */ (window);
  if (w.CodeMirrorMd) return Promise.resolve(w.CodeMirrorMd);
  if (_cmModsP) return _cmModsP;
  _cmModsP = Promise.race([
    new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = CM_URL;
      s.onload = function () {
        if (w.CodeMirrorMd) resolve(w.CodeMirrorMd);
        else reject(new Error('the editor bundle did not load'));
      };
      s.onerror = function () { reject(new Error('the editor bundle did not load')); };
      document.head.appendChild(s);
    }),
    new Promise(function (_, rej) { setTimeout(function () { rej(new Error('the editor bundle timed out')); }, 10000); }),
  ]).catch(function (e) { _cmModsP = null; throw e; });
  return _cmModsP;
}

function wrapSelTa(ta, before, after, placeholder) {
  var s = ta.selectionStart, e = ta.selectionEnd, val = ta.value;
  var sel = val.slice(s, e) || placeholder || '';
  ta.value = val.slice(0, s) + before + sel + (after || '') + val.slice(e);
  ta.focus(); ta.selectionStart = s + before.length; ta.selectionEnd = s + before.length + sel.length;
  ta.dispatchEvent(new Event('input'));
}
function insertTa(ta, text) {
  var s = ta.selectionStart, e = ta.selectionEnd, val = ta.value;
  ta.value = val.slice(0, s) + text + val.slice(e);
  ta.focus(); ta.selectionStart = ta.selectionEnd = s + text.length;
  ta.dispatchEvent(new Event('input'));
}
function linePrefixTa(ta, prefix) {
  var s = ta.selectionStart, val = ta.value;
  var ls = val.lastIndexOf('\n', s - 1) + 1;
  ta.value = val.slice(0, ls) + prefix + val.slice(ls);
  ta.focus(); ta.selectionStart = ta.selectionEnd = s + prefix.length;
  ta.dispatchEvent(new Event('input'));
}

// Mount an editor into host. Returns an adapter usable before the async CM mount resolves
// (getValue falls back to the initial text until an engine is live).
function mount(host, opts) {
  opts = opts || {};
  injectCss();
  host.classList.add('aimeat-ed-host');
  var A = {
    host: host,
    cm: /** @type {any} */ (null),
    ta: /** @type {any} */ (null),
    _initial: opts.value || '',
    getValue: function () {
      if (this.cm) return this.cm.state.doc.toString();
      if (this.ta) return this.ta.value;
      return this._initial;
    },
    setValue: function (text) {
      text = text == null ? '' : String(text);
      if (this.cm) this.cm.dispatch({ changes: { from: 0, to: this.cm.state.doc.length, insert: text } });
      else if (this.ta) { this.ta.value = text; this.ta.dispatchEvent(new Event('input')); }
      else this._initial = text;
    },
    focus: function () { if (this.cm) this.cm.focus(); else if (this.ta) this.ta.focus(); },
    wrap: function (before, after, ph) {
      if (this.cm) {
        var st = this.cm.state, sel = st.selection.main;
        var chosen = st.sliceDoc(sel.from, sel.to) || ph || '';
        this.cm.dispatch({
          changes: { from: sel.from, to: sel.to, insert: before + chosen + (after || '') },
          selection: { anchor: sel.from + before.length, head: sel.from + before.length + chosen.length },
        });
        this.cm.focus();
      } else if (this.ta) wrapSelTa(this.ta, before, after, ph);
    },
    // Write text at the cursor, in place of the selection when there is one; the cursor ends after it.
    insert: function (text) {
      text = text == null ? '' : String(text);
      if (this.cm) {
        var sel = this.cm.state.selection.main;
        this.cm.dispatch({ changes: { from: sel.from, to: sel.to, insert: text }, selection: { anchor: sel.from + text.length } });
        this.cm.focus();
      } else if (this.ta) insertTa(this.ta, text);
      else this._initial += text;
    },
    prefixLine: function (prefix) {
      if (this.cm) {
        var st = this.cm.state, line = st.doc.lineAt(st.selection.main.head);
        this.cm.dispatch({ changes: { from: line.from, insert: prefix } });
        this.cm.focus();
      } else if (this.ta) linePrefixTa(this.ta, prefix);
    },
    destroy: function () {
      if (this.cm) { this.cm.destroy(); this.cm = null; }
      this.ta = null;
      host.innerHTML = '';
    },
  };
  host.innerHTML = '';
  var loading = document.createElement('div');
  loading.className = 'aimeat-ed-loading';
  loading.textContent = EDITOR_TEXTS[toolbarLang()].loading;
  host.appendChild(loading);
  function emit() { if (opts.onChange) opts.onChange(A.getValue()); }
  function mountTa() {
    if (A.cm || A.ta || !host.isConnected) return;
    var ta = document.createElement('textarea');
    ta.className = 'aimeat-ed-ta';
    ta.placeholder = opts.placeholder || EDITOR_TEXTS[toolbarLang()].placeholder;
    ta.value = A._initial;
    ta.addEventListener('input', emit);
    host.innerHTML = ''; host.appendChild(ta); A.ta = ta;
  }
  loadCM().then(function (cmr) {
    if (A.ta || A.cm || !host.isConnected) return;
    var base = [cmr.basicSetup, cmr.EditorView.lineWrapping,
      cmr.EditorView.updateListener.of(function (u) { if (u.docChanged) emit(); })];
    var exts = base.slice();
    try { if (cmr.markdown) exts.push(cmr.markdown()); } catch { /* markdown ext optional */ }
    if (cmr.oneDark && document.documentElement.getAttribute('data-theme') === 'dark') exts.push(cmr.oneDark);
    var view;
    try { view = new cmr.EditorView({ doc: A._initial, extensions: exts }); }
    catch { view = new cmr.EditorView({ doc: A._initial, extensions: base }); } // an extension that does not fit → the plain setup
    host.innerHTML = ''; host.appendChild(view.dom); A.cm = view;
  }).catch(function () { mountTa(); });
  return A;
}

/**
 * @typedef {object} ToolbarOptions
 * @property {string} [lang]  'en', 'fi' or 'es'; left out, the page's language (toolbar-words.js)
 * @property {() => Promise<{ target: string, label?: string }|null>} [pickPage]  shows the page-link
 *   button; its answer is written as [[target]] or [[target|label]] at the cursor
 * @property {() => Promise<string|null>} [pickKey]  the live-data button asks this for a memory key
 *   and writes the aimeat-memory block for it, instead of the template with a placeholder key
 */

/**
 * The formatting toolbar for an adapter from mount() or split().
 * @param {any} A  the adapter
 * @param {ToolbarOptions} [opts]
 * @returns {HTMLDivElement}
 */
function toolbar(A, opts) {
  opts = opts || {};
  injectCss();
  var w = toolbarWords(opts.lang);
  function b(key, fn) {
    var btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'aimeat-ed-tb'; btn.textContent = w[key].label; btn.title = w[key].title;
    btn.setAttribute('aria-label', w[key].title);
    btn.addEventListener('click', function (ev) { ev.preventDefault(); fn(); });
    return btn;
  }
  function sep() { var s = document.createElement('span'); s.className = 'aimeat-ed-sep'; return s; }
  function insert(text) { A.insert(text); }
  /** @type {Record<string, () => (HTMLElement|null)>} */
  var make = {
    bold: function () { return b('bold', function () { A.wrap('**', '**', 'bold'); }); },
    italic: function () { return b('italic', function () { A.wrap('*', '*', 'italic'); }); },
    strike: function () { return b('strike', function () { A.wrap('~~', '~~', 'text'); }); },
    h1: function () { return b('h1', function () { A.prefixLine('# '); }); },
    h2: function () { return b('h2', function () { A.prefixLine('## '); }); },
    h3: function () { return b('h3', function () { A.prefixLine('### '); }); },
    bullet: function () { return b('bullet', function () { A.prefixLine('- '); }); },
    numbered: function () { return b('numbered', function () { A.prefixLine('1. '); }); },
    todo: function () { return b('todo', function () { A.prefixLine('- [ ] '); }); },
    quote: function () { return b('quote', function () { A.prefixLine('> '); }); },
    code: function () { return b('code', function () { A.wrap('\n' + FENCE + '\n', '\n' + FENCE + '\n', 'code'); }); },
    mermaid: function () { return b('mermaid', function () { A.wrap('\n' + FENCE + 'mermaid\n', '\n' + FENCE + '\n', 'graph TD\n  A[Start] --> B[End]'); }); },
    liveData: function () {
      // With the app's key picker the button asks for the key; without it, the template as before.
      if (typeof opts.pickKey === 'function') {
        return pickerButton(w.liveDataPick, function () { return runPicker(opts.pickKey, liveDataBlock, insert); });
      }
      return b('liveData', function () { A.wrap('\n' + FENCE + 'aimeat-memory\nkey: ', '\n' + FENCE + '\n', 'livedata.my-table'); });
    },
    pageLink: function () {
      if (typeof opts.pickPage !== 'function') return null;
      return pickerButton(w.pageLink, function () { return runPicker(opts.pickPage, pageLinkText, insert); });
    },
    link: function () { return b('link', function () { A.wrap('[', '](https://)', EDITOR_TEXTS[toolbarLang(opts.lang)].linkText); }); },
    divider: function () { return b('divider', function () { A.prefixLine('\n---\n'); }); },
  };
  var bar = document.createElement('div');
  bar.className = 'aimeat-ed-toolbar';
  BUTTON_ORDER.forEach(function (key) {
    var n = key === '|' ? sep() : make[key]();
    if (n) bar.appendChild(n);
  });
  return bar;
}

// Editor + live preview side by side (stacked below 1100px). The preview renders through
// AIMEAT.md.renderRich when aimeat-markdown.js is loaded, else AIMEAT.md.render, else plain text.
function renderPreview(target, text) {
  var md = window.AIMEAT && window.AIMEAT.md;
  if (md && typeof md.renderRich === 'function') { md.renderRich(text, target); return; }
  if (md && typeof md.render === 'function') { md.render(text, target); return; }
  target.innerHTML = '';
  var pre = document.createElement('pre');
  pre.style.whiteSpace = 'pre-wrap';
  pre.textContent = text;
  target.appendChild(pre);
}
function split(host, opts) {
  opts = opts || {};
  injectCss();
  host.innerHTML = '';
  var wrap = document.createElement('div');
  wrap.className = 'aimeat-ed-split';
  var edPane = document.createElement('div');
  var pvPane = document.createElement('div');
  pvPane.className = 'aimeat-ed-preview';
  wrap.appendChild(edPane); wrap.appendChild(pvPane);
  host.appendChild(wrap);
  var timer = null;
  var debounce = opts.previewDebounceMs || 350;
  var A = mount(edPane, {
    value: opts.value, placeholder: opts.placeholder,
    onChange: function (t) {
      if (opts.onChange) opts.onChange(t);
      clearTimeout(timer);
      timer = setTimeout(function () { if (pvPane.isConnected) renderPreview(pvPane, t); }, debounce);
    },
  });
  renderPreview(pvPane, opts.value || '');
  return { adapter: A, editorEl: edPane, previewEl: pvPane };
}

attach('editor', { mount: mount, toolbar: toolbar, split: split });
