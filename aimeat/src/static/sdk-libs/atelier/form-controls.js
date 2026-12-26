/**
 * @file atelier/form-controls.js
 * @description Two of the form's controls that are more than one input: a person, picked from the
 *   people the caller knows (person-picker.js), and a picture, stored as it is chosen.
 *
 *   A PICTURE IS SAVED BEFORE THE FORM IS. The file goes up when it is chosen, the field shows it at
 *   once, and a form that is sent meanwhile waits for it (`settled`), so what the form hands over is
 *   the stored picture's address and never a file.
 * @structure personControl(field, id, describedBy) · pictureControl(field, id, describedBy)
 * @usage const c = pictureControl(field, id, describedBy); c.read(); await c.settled();
 * @version-history
 *   v0.84.0 — 2026-12-26 — A control may have destroy().
 *   2026-12-25 — The preview of a chosen file is made as a picture, whatever the file is (code scanning 1952).
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { el } from './dom.js';
import { personPicker } from './person-picker.js';
import { tb } from './model-i18n.js';

/**
 * What the form needs of a control that is not one plain input.
 * @typedef {{ input: HTMLElement, body: HTMLElement, read?: () => any, write?: (v: any) => void,
 *   settled?: () => Promise<any>, sync?: () => void, destroy?: () => void }} Control  `sync` runs after any other field changed
 */

/** @param {any} field @param {string} id @param {string} describedBy @returns {Control} */
export function personControl(field, id, describedBy) {
  const pick = personPicker({ value: field.value == null ? '' : String(field.value), org: field.org, people: field.people, label: field.label, placeholder: tb('personHint') });
  pick.input.id = id;
  // The form's own label names the field, so the picker's stand-in name goes.
  pick.input.removeAttribute('aria-label');
  pick.input.setAttribute('aria-describedby', describedBy);
  return { input: pick.input, body: pick.el, read: pick.value, write: function (v) { pick.set(v == null ? '' : String(v)); } };
}

/** @param {any} field  `upload(file)` answers the value to store, `load(value)` its address @param {string} id @param {string} describedBy @returns {Control} */
export function pictureControl(field, id, describedBy) {
  let value = field.value == null ? '' : String(field.value);
  /** @type {Promise<any>|null} */
  let going = null;
  let turn = 0;
  const input = /** @type {HTMLInputElement} */ (el('input', {
    id: id, type: 'file', accept: 'image/*', class: 'ak-form__file', 'data-ak-part': 'input', 'aria-describedby': describedBy,
  }));
  const view = el('img', { class: 'ak-form__picture-view', alt: '', hidden: true });
  const status = el('span', { class: 'ak-form__hint', role: 'status' });
  const choose = el('label', { class: 'ak-btn', for: id });
  const drop = el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', 'data-ak-noguard': true, on: { click: function () { write(''); tell(); } } });
  const body = el('div', { class: 'ak-form__picture', 'data-ak-part': 'picture' }, [view, el('div', { class: 'ak-form__picture-acts' }, [input, choose, drop, status])]);

  /** The form listens to the control's own events, so a change made here is said the same way. */
  function tell() { input.dispatchEvent(new Event('change')); }

  /** @param {string} url */
  function show(url) { /** @type {HTMLImageElement} */ (view).src = url; view.hidden = false; }

  function draw() {
    choose.textContent = tb(value ? 'pictureChange' : 'picture');
    drop.textContent = tb('pictureRemove');
    drop.hidden = !value;
    if (!value) { view.hidden = true; view.removeAttribute('src'); }
  }

  /** @param {any} v */
  function write(v) {
    value = v == null ? '' : String(v);
    going = null;
    const mine = ++turn;
    status.textContent = '';
    input.value = '';
    draw();
    if (value) {
      Promise.resolve(field.load ? field.load(value) : value).then(function (url) { if (url && mine === turn) show(url); })
        .catch(function (e) { console.warn('[atelier] form: the picture could not be shown', e); });
    }
  }

  input.addEventListener('change', function () {
    const file = input.files && input.files[0];
    if (!file) return;
    const mine = ++turn;
    const before = value;
    // `accept` is a hint the browser may ignore, so any file can come here, and a blob address opened in
    // a tab of its own runs on the app's origin. So a blob address is made for a picture with no script in
    // it and nothing else, and an SVG, which may hold a script, gets a data address, which has no origin.
    if (/^image\/svg\+xml$/i.test(file.type)) {
      file.text().then(function (svg) { if (mine === turn) show('data:image/svg+xml,' + encodeURIComponent(svg)); })
        .catch(function (e) { console.warn('[atelier] form: the picture could not be shown', e); });
    } else {
      const type = /^image\/[a-z0-9.-]+$/i.test(file.type) ? file.type : 'application/octet-stream';
      show(URL.createObjectURL(new Blob([file], { type: type })));
    }
    status.textContent = tb('pictureBusy');
    // A form sent meanwhile waits for this; a failure is said at the field and keeps the earlier picture.
    going = Promise.resolve().then(function () { return field.upload(file); }).then(function (stored) {
      if (mine !== turn) return;
      value = String(stored);
      status.textContent = '';
      draw();
      tell();
    }, function (e) {
      const why = tb('pictureFailed', { why: (e && e.message) || String(e) });
      if (mine === turn) { write(before); status.textContent = why; }
      throw Object.assign(new Error(why), { field: field.name });
    });
    going.catch(function (e) { console.warn('[atelier] form: ' + e.message); });
    input.value = '';
  });
  write(value);
  return {
    input: input, body: body, write: write,
    read: function () { return value; },
    settled: function () { return going || Promise.resolve(); },
  };
}
