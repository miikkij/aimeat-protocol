/**
 * @file picture/pick.js
 * @description The picking step of aimeat-picture: the browser's file field, hidden, opened for one
 *   picture. With camera true the field asks for the rear camera, so a phone opens the camera
 *   instead of the gallery. The same file field pattern as aimeat-datafile's pick().
 * @structure pick(opts)
 * @usage
 *   button.onclick = async () => { const file = await AIMEAT.picture.pick({ camera: true }); };
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */

/**
 * @typedef {{ camera?: boolean, accept?: string, multiple?: false }} PickOptions
 *   camera: true sets capture="environment" on the field (the rear camera on a phone; a desktop
 *   browser ignores it and shows its file picker). accept: the field's accept list, default
 *   "image/*". multiple: only false; one picture per call.
 */

/**
 * Open the browser's file picker for one picture and answer the File the person picked. Call it
 * from a click: a browser opens a picker only on the person's own gesture. Answers null when they
 * cancel (in a browser that sends the cancel event; in an older one the promise stays pending).
 * Nothing is read or sent here.
 * @param {PickOptions} [opts]
 * @returns {Promise<File|null>}
 */
export function pick(opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    const input = /** @type {HTMLInputElement} */ (document.createElement('input'));
    input.type = 'file';
    input.accept = typeof o.accept === 'string' && o.accept ? o.accept : 'image/*';
    if (o.camera) input.setAttribute('capture', 'environment');
    input.hidden = true;
    let settled = false;
    const finish = (/** @type {File|null} */ file) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish((input.files && input.files[0]) || null));
    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}
