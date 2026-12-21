/**
 * @file public/components/TextField.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The typed fields of the Field family (C5 of the component plan): TextField, one line
 *   (the Text field, .og-input: an underline that turns coral on focus), and TextArea, many lines
 *   (the Text area, .og-textarea: a frame). A page passes the value, what happens, and named options;
 *   it never writes a class. Given a `label` (or a `hint` or a `message`), the field stands in a Field
 *   (components/Field.js) with its row label, hint and message.
 *
 *   The behaviour lives here, driven by what the page passes: `onInput(value, event)` on every key,
 *   `onChange(value, event)` when the field is left changed, `onEnter(value, event)` on Enter (the
 *   field's form sends; not while an input method is composing), `onEscape(event)` on Escape (a search
 *   empties itself when the page gives no onEscape), `onPaste(text, event)`, `onBlur(value, event)`,
 *   `autoFocus` (the field takes the focus when it appears), `inputRef` for a page that must reach the
 *   element.
 *
 *   TextField named options: `code` (an identifier, in the typewriter face), `secret` (typed hidden,
 *   with the eye inside the field's right end that shows it; `showLabel` and `hideLabel` name the eye;
 *   password managers are told to keep out of a key, unless the page passes `autoComplete`, such as
 *   'new-password' or 'current-password' for a real password),
 *   `unmanaged` (a key typed hidden WITHOUT the eye, main's look for a key field by the lead's ruling:
 *   type password, autocomplete new-password, password managers told to keep out); a kept-out field
 *   takes no input a person did not make (the browser's autofill, a script's event),
 *   `search` (a search field; `note` is the small count beside it: the Search line), `size` = 'short'
 *   (a number, a time) | 'medium' (a name, a tag) | 'glyph' (one big mark centred in a small square: an
 *   app's icon) | 'mark' (one mark centred, a step larger, the field's whole width), `actions`
 *   (buttons in one row after the field),
 *   `box` (that row inside the thin dashed frame: Jouni's decision "Dashed field box"), `invalid`,
 *   `ownForm` (the control in a form of its own that sends nothing and draws no box, with an empty
 *   hidden text input that gives password managers no sign-in name: a hidden field
 *   on a page with no form of its own, which Chrome otherwise reports as a password field outside a
 *   form; never inside another form, which HTML does not allow).
 *   TextArea named options: `code`, `rows`, `grow` (grows with what is typed; a number caps it in
 *   pixels, true caps it at 60% of the window), `onSend(value, event)` on Ctrl+Enter or Cmd+Enter,
 *   `indent` (a script editor: Tab puts two spaces in at the caret instead of leaving the field),
 *   `onSave(value, event)` on Ctrl+S or Cmd+S (the browser's own save of the page does not open),
 *   `actions` (buttons beside the field, on its line), `prompt` (a request to the person's AI: the
 *   field underlined and bold, its send button beside it), `page` (a page's text written by hand: the
 *   framed typewriter box, 280px high at least), `source` (a whole file's source: the typewriter face
 *   in the heavy ink frame, 400px high at least, 60% of the window at most), `script` (an extension's
 *   file: small typewriter in the thin ink frame, 160px high at least; 'long' 280px).
 * @structure TextField(props) · TextArea(props) · Eye({ open })
 * @usage html`<${TextField} label=${t('x.name')} value=${name} onInput=${setName} onEnter=${save} />`
 *        html`<${TextField} secret label=${a('codeLabel')} value=${code} onInput=${setCode} />`
 *        html`<${TextField} ariaLabel=${x('keyLabel')} secret box value=${key} onInput=${setKey}
 *          actions=${html`<${Action} small onClick=${save}>${x('save')}<//>`} />`
 *        html`<${TextArea} label=${t('x.body')} rows=${4} value=${body} onInput=${setBody} />`
 * @version-history
 *   v1.10.0 — 2026-12-21 — TextField `ownForm`: the control stands in a form of its own (display:
 *     contents, onSubmit sends nothing) with an empty hidden text input (autocomplete off). The admin
 *     Config page's secret fields stood in no form, and Chrome logged "[DOM] Password field is not
 *     contained in a form" for each one; a form with the hidden field alone logged "Password forms
 *     should have (optionally hidden) username fields" instead; additive.
 *   v1.9.0 — 2026-12-14 — A hidden key the managers keep out of (`secret`, `unmanaged`) says
 *     autocomplete="new-password": Chrome filled a saved password into such a field marked "off", and
 *     the sign-in name into the text field before it (the admin Config page's Support group). Every
 *     kept-out field, not only a search, drops an input event no person made (typedByPerson).
 *   v1.8.2 — 2026-10-31 — A `search` field drops an input event no person made (typedByPerson,
 *     Field.js): LastPass ignored the attributes of v1.8.1 and still wrote the sign-in name in.
 *   v1.8.1 — 2026-10-29 — A `search` field is kept out of password managers too (autocomplete off,
 *     data-lpignore, data-1p-ignore, data-bwignore, data-form-type="other"): LastPass wrote the owner's
 *     sign-in name into a find field. The other kept-out fields get data-bwignore and data-form-type.
 *   v1.8.0 — 2026-10-27 — A refused write's message for the field's `name` shows under it (Fields
 *     `errors`, components/Field.js), and aria-describedby names the message too. Without a page's own
 *     maxLength, a TextField stops at INPUT_LIMITS.line and a TextArea at INPUT_LIMITS.text
 *     (js/input-limits.js, the server's numbers); a hidden key, a number, code, a page, a source and a
 *     script take none (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.7.0 — 2026-09-27 — TextArea `source`: a whole file's source in the heavy ink frame (the old app
 *     catalogue's source editor, #source-code), and `script`: an extension's file (the old .cx-code),
 *     appcat parity (dialogs); additive, text-field.css .text-area--source, .text-area--script.
 *   v1.6.0 — 2026-09-27 — TextArea `page`: a page's text in the framed typewriter box (the old app
 *     catalogue's .lg-textarea, a legal page), appcat parity (sections-c); additive, form-fields.css
 *     .og-textarea--page.
 *   v1.6.0 — 2026-09-27 — TextField `size="mark"`: one mark centred in a full-width field (the old
 *     detail's About editor icon field), appcat parity (sections-a); additive, text-field.css.
 *   v1.5.0 — 2026-09-27 — TextArea `actions` and `prompt`: the old app catalogue's Edit with AI row
 *     (#detail-ai-input and its button, .dtl-ai-row), appcat parity (sections-a); additive,
 *     text-field.css .text-area--prompt, .field-line--prompt.
 *   v1.4.0 — 2026-09-27 — TextField `size="glyph"`: one big mark centred in a small square (the app
 *     catalogue's Add dialog icon field, the old page's #app-icon), for appcat; additive,
 *     text-field.css .text-field--glyph.
 *   v1.3.0 — 2026-09-27 — TextArea's `indent` (Tab puts two spaces in) and `onSave` (Ctrl+S or Cmd+S):
 *     the admin Extensions page's action-script editors, as main's hand-written textareas did;
 *     additive, admin page group G7.
 *   v1.2.0 — 2026-09-26 — TextField's `noManager` option: a field shown as typed that password
 *     managers keep out of (autocomplete off, data-1p-ignore, data-lpignore: the Wallet's payout
 *     address, as main drew it); additive, page group G7.
 *   v1.1.0 — 2026-09-26 — TextField's `unmanaged` option: a key with no eye that keeps main's
 *     autocomplete="off" data-1p-ignore data-lpignore (the classic AI settings' API key); additive, page
 *     group G4.
 *   v1.0.0 — 2026-09-26 — Initial: the one-line and many-line fields of the Settings forms as
 *     components; the access code's eye moved in from views/profile/apps/build.js UploadForm
 *     (component plan C5).
 */
import { h } from 'preact';
import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { useFieldIds, inField, messageOf, useFieldMessage, describedBy, typedByPerson } from '/components/Field.js';
import { INPUT_LIMITS } from '/js/input-limits.js';
import { autoCompleteFor } from '/js/autocomplete-for.js';

const html = htm.bind(h);
const cx = (...parts) => parts.filter(Boolean).join(' ');
// 'glyph' (added by appcat's dialogs): one big mark centred in a small square (an app's icon).
// 'mark' (added by appcat sections-a): one mark centred and a step larger in a field of the whole
// width (the old detail's About editor icon field).
const SIZES = new Set(['short', 'medium', 'glyph', 'mark']);

/** The eye: open shows what is typed; the stroke across it says it is shown now. */
function Eye({ open }) {
  return html`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M2 12c2.5-4.5 6-7 10-7s7.5 2.5 10 7c-2.5 4.5-6 7-10 7S4.5 16.5 2 12z" /><circle cx="12" cy="12" r="3" />
    ${open ? html`<path d="M4 4l16 16" />` : null}
  </svg>`;
}

/** One ref for the component and the page's inputRef (an object ref or a function). */
function useBothRefs(inputRef) {
  const own = useRef(null);
  const set = useCallback((el) => {
    own.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef && typeof inputRef === 'object') inputRef.current = el;
  }, [inputRef]);
  return [own, set];
}

/**
 * The keys every typed field answers: the page's own handler first, then Enter and Escape.
 * @param {{ onKeyDown?: (e: any) => void, onEnter?: (value: string, e: any) => void, onEscape?: (e: any) => void,
 *   onSend?: (value: string, e: any) => void, search?: boolean, onInput?: (value: string, e: any) => void,
 *   multiline?: boolean }} opts
 */
function keyHandler({ onKeyDown, onEnter, onEscape, onSend, search, onInput, multiline }) {
  return (e) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.isComposing) return;
    const value = e.currentTarget.value;
    if (e.key === 'Enter') {
      if (multiline) {
        if (onSend && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSend(value, e); }
      } else if (onEnter) { e.preventDefault(); onEnter(value, e); }
    } else if (e.key === 'Escape') {
      if (onEscape) { onEscape(e); } else if (search && value && onInput) { e.preventDefault(); onInput('', e); }
    }
  };
}

export function TextField(given) {
  // A refused write's message for this field's `name`, when the page's Fields carries `errors`.
  const props = useFieldMessage(given);
  const {
    id, value, placeholder, type, code, secret, search, size, note, actions, box, invalid, error,
    min, max, step, maxLength, inputMode, autoComplete, spellCheck, name, required, disabled, readOnly,
    autoFocus, ariaLabel, title, list, inputRef, showLabel, hideLabel, unmanaged, noManager, ownForm,
    onInput, onChange, onEnter, onEscape, onBlur, onFocus, onKeyDown, onPaste, onClick,
  } = props;
  // `unmanaged`: a key typed hidden with no eye (main's look for a key); password managers keep out.
  // `noManager` (added by page group G7, Wallet): a field shown as typed that password managers keep
  // out of too (a payout address: main's autocomplete="off" data-1p-ignore data-lpignore).
  // A `search` field is kept out as well: a password manager reads a lone text field as the
  // sign-in name and fills the owner's name into it.
  const keepOut = (secret || unmanaged || noManager || search) && !autoComplete;
  const ids = useFieldIds(id);
  const [own, setRef] = useBothRefs(inputRef);
  const [shown, setShown] = useState(false);
  // A secret that the page empties (it was saved) is hidden again for the next one.
  useEffect(() => { if (secret && !value) setShown(false); }, [secret, value]);
  useEffect(() => { if (autoFocus) own.current?.focus(); }, [autoFocus, own]);

  const bad = !!invalid || !!messageOf(props.message, error)?.error;
  const kind = secret ? (shown ? 'text' : 'password') : unmanaged ? 'password' : search ? 'search' : (type || 'text');
  // What the browser is told: a hidden key the managers keep out of says "new-password", which
  // Chrome does not fill a saved password into (js/autocomplete-for.js).
  const complete = autoCompleteFor({ autoComplete, keepOut, hidden: !!(secret || unmanaged) });
  // A line of text stops at the server's one-line limit unless the page names its own; a key or a
  // token is pasted whole, so a hidden field takes no default.
  const limit = maxLength ?? (secret || unmanaged || kind === 'number' ? undefined : INPUT_LIMITS.line);
  const input = html`<input id=${ids.id} ref=${setRef} name=${name}
    class=${cx('og-input', code && 'og-input--code', SIZES.has(size) && `text-field--${size}`, bad && 'og-input--invalid')}
    type=${kind} value=${value ?? ''} placeholder=${placeholder} title=${title}
    min=${min} max=${max} step=${step} maxLength=${limit} inputMode=${inputMode} list=${list}
    autoComplete=${complete} spellCheck=${secret || unmanaged || code ? false : spellCheck}
    data-1p-ignore=${keepOut ? '' : undefined} data-lpignore=${keepOut ? 'true' : undefined}
    data-bwignore=${keepOut ? 'true' : undefined} data-form-type=${keepOut ? 'other' : undefined}
    required=${required} disabled=${disabled} readOnly=${readOnly}
    aria-label=${ariaLabel} aria-invalid=${bad ? 'true' : undefined}
    aria-describedby=${describedBy(props, ids)}
    onInput=${onInput ? (e) => { if (!keepOut || typedByPerson(e, value ?? '')) onInput(e.currentTarget.value, e); } : undefined}
    onChange=${onChange ? (e) => onChange(e.currentTarget.value, e) : undefined}
    onBlur=${onBlur ? (e) => onBlur(e.currentTarget.value, e) : undefined}
    onFocus=${onFocus} onClick=${onClick}
    onPaste=${onPaste ? (e) => onPaste(e.clipboardData?.getData('text') ?? '', e) : undefined}
    onKeyDown=${keyHandler({ onKeyDown, onEnter, onEscape, search, onInput })} />`;

  const what = shown ? (hideLabel || t('field.secretHide')) : (showLabel || t('field.secretShow'));
  let control = secret
    ? html`<span class="text-field-secret">${input}<button type="button" class="text-field-eye"
        aria-pressed=${shown ? 'true' : 'false'} aria-label=${what} title=${what} disabled=${disabled}
        onClick=${() => setShown((s) => !s)}><${Eye} open=${shown} /></button></span>`
    : input;
  if (search && note !== undefined && note !== null) control = html`<div class="search-line">${control}<small>${note}</small></div>`;
  if (actions || box) control = html`<div class=${box ? 'field-row' : 'field-line'}>${control}${actions}</div>`;
  // `ownForm`: the control stands in a form of its own that sends nothing. The form draws no box
  // (text-field.css), so the field looks as it did without it. The empty hidden text input answers
  // Chrome's second notice for a lone hidden field ("Password forms should have (optionally hidden)
  // username fields"); it says autocomplete off, so a password manager gets no sign-in name from it.
  if (ownForm) {
    control = html`<form class="text-field-form" onSubmit=${(e) => e.preventDefault()}>
      <input type="text" hidden autoComplete="off" tabIndex="-1" aria-hidden="true" />${control}</form>`;
  }
  return inField(props, ids, control, false);
}

export function TextArea(given) {
  const props = useFieldMessage(given);
  const {
    id, value, placeholder, rows, code, grow, invalid, error, maxLength, spellCheck, name, required,
    disabled, readOnly, autoFocus, ariaLabel, title, inputRef, indent, prompt, actions, page, source, script,
    onInput, onChange, onSend, onSave, onEscape, onBlur, onFocus, onKeyDown, onPaste,
  } = props;
  // source (added by appcat's dialogs, parity): a whole file's source to read and edit, in the
  // typewriter face inside the heavy ink frame, 400px high at least (the old source editor, #source-code).
  // script (added by appcat's dialogs, parity): an extension's file in the thin ink frame, small
  // typewriter, 160px high at least, 'long' 280px (the old extension editor's .cx-code).
  // page (added by appcat sections-c, parity): a page's text written by hand (a legal page): the
  // typewriter face in a framed box on the grey ground, 280px high at least (the old .lg-textarea).
  // prompt and actions (added by appcat sections-a, parity): the field a person writes a request to
  // their AI in, underlined and bold, with the button that sends it beside it (the old app catalogue's
  // Edit with AI row, #detail-ai-input in .dtl-ai-row).
  // indent and onSave (added by admin page group G7): a script editor keeps Tab for two spaces at the
  // caret and saves on Ctrl+S / Cmd+S, as main's action-script editors did by hand.
  const keys = keyHandler({ onKeyDown, onSend, onEscape, multiline: true });
  const onKey = (e) => {
    keys(e);
    if (e.defaultPrevented) return;
    if (indent && e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      ta.value = ta.value.substring(0, start) + '  ' + ta.value.substring(ta.selectionEnd);
      ta.selectionStart = ta.selectionEnd = start + 2;
      onInput?.(ta.value, e);
    } else if (onSave && e.key === 's' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSave(e.currentTarget.value, e);
    }
  };
  const ids = useFieldIds(id);
  const [own, setRef] = useBothRefs(inputRef);
  useEffect(() => { if (autoFocus) own.current?.focus(); }, [autoFocus, own]);
  // Growing: the box fits what is typed (a seeded draft too), up to its cap.
  const fit = useCallback((el) => {
    if (!el || !grow) return;
    const cap = typeof grow === 'number' ? grow : Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.6);
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
  }, [grow]);
  useLayoutEffect(() => { fit(own.current); }, [value, fit, own]);

  const bad = !!invalid || !!messageOf(props.message, error)?.error;
  // Free text stops at the server's free-text limit unless the page names its own. A document (code,
  // a page, a whole file's source, a script) is bounded by the request size, so it takes no default.
  const limit = maxLength ?? (code || page || source || script || indent ? undefined : INPUT_LIMITS.text);
  const area = html`<textarea id=${ids.id} ref=${setRef} name=${name}
    class=${cx('og-textarea', code && 'og-textarea--code', grow && 'text-area--grow', prompt && 'text-area--prompt', page && 'og-textarea--page', source && 'text-area--source', script && 'text-area--script', script === 'long' && 'text-area--script-long', bad && 'og-textarea--invalid')}
    rows=${rows} value=${value ?? ''} placeholder=${placeholder} title=${title} maxLength=${limit}
    spellCheck=${code ? false : spellCheck} required=${required} disabled=${disabled} readOnly=${readOnly}
    aria-label=${ariaLabel} aria-invalid=${bad ? 'true' : undefined}
    aria-describedby=${describedBy(props, ids)}
    onInput=${(e) => { fit(e.currentTarget); onInput?.(e.currentTarget.value, e); }}
    onChange=${onChange ? (e) => onChange(e.currentTarget.value, e) : undefined}
    onBlur=${onBlur ? (e) => onBlur(e.currentTarget.value, e) : undefined}
    onFocus=${onFocus}
    onPaste=${onPaste ? (e) => onPaste(e.clipboardData?.getData('text') ?? '', e) : undefined}
    onKeyDown=${onKey}></textarea>`;
  const control = actions ? html`<div class=${cx('field-line', prompt && 'field-line--prompt')}>${area}${actions}</div>` : area;
  return inField(props, ids, control, false);
}

export default TextField;
