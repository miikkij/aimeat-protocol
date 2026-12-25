/**
 * @file atelier/model-host.js
 * @description A component that takes `data`, drawn from the records of a data model instead: it waits
 *   for the records, says what is wrong when there are none to draw, and gets new data after every
 *   change. The chart, the figures, the board, the week and the diagram stand on this.
 * @structure drawn(conf, cols, opts) → { el, set, destroy }
 * @usage return drawn(conf, [conf.from], { read: () => ({ data }), make: (own) => plainChart({ ...conf, ...own }) });
 * @version-history
 *   v0.81.0 — 2026-12-25 — Says when the records it draws are not new.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, resolve } from './dom.js';
import { follow, standIn } from './model-bind.js';

/**
 * @param {any} conf  the component's own spec; `target`, `with`, `empty` and `look` are read here
 * @param {any[]} cols  the collections it draws; all must have been read
 * @param {{
 *   read: () => any,
 *   make: (own: any, host: HTMLElement) => { set: (patch: any) => void, destroy: () => void },
 *   patched?: (patch: any) => void,
 * }} opts  `read` answers what the component is given now, or null when there is nothing to draw
 * @returns {{ el: HTMLElement, inner: () => any, set: (patch: Record<string, any>) => void, destroy: () => void }}
 */
export function drawn(conf, cols, opts) {
  // The box holds no space of its own: the component stands in the page's layout as if it were there.
  const host = el('div', { class: 'ak-bound' });
  if (conf.look) host.setAttribute('data-ak-look', conf.look);
  if (conf.target) resolve(conf.target).appendChild(host);
  /** @type {any} */
  let inner = null;
  /** @type {any} */
  let waits = null;

  function paint() {
    const late = cols.find(function (c) { return c.state !== 'ready'; });
    const own = late ? null : opts.read();
    if (waits) { waits.destroy(); waits = null; }
    if (own === null) {
      if (inner) { inner.destroy(); inner = null; }
      waits = standIn(late || cols[0], host, conf.empty);
      return;
    }
    if (inner) inner.set(own);
    else inner = opts.make(own, host);
  }

  const off = follow(cols[0], paint, cols.slice(1).concat(conf.with || []), host);
  paint();
  return {
    el: host,
    /** The component itself, or null while there is nothing to draw. */
    inner: function () { return inner; },
    /** Any part of the spec. */
    set: function (patch) {
      Object.assign(conf, patch || {});
      if (opts.patched) opts.patched(patch || {});
      // What the component read when it was made is part of the spec too, so it is made again.
      if (inner) { inner.destroy(); inner = null; }
      off.lift();
      paint();
    },
    destroy: function () {
      off();
      if (waits) waits.destroy();
      if (inner) inner.destroy();
      host.remove();
    },
  };
}
