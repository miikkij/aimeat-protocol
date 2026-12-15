/**
 * @file embed/index.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.embed: the host side of the host bridge `msc-host/1`. A page frames an
 *   application that runs on its own origin and gives it, only with the signed-in person's
 *   permission, three things: the person's display name, an identifier that is the same every time
 *   for this application and different for every other one, and a small storage area of the
 *   application's own in the person's own memory (one private record per application, key
 *   `embed.<app host>`). The application never gets a token, a key or any other data. The person
 *   is asked once per application and may revoke it. Served as /v1/libs/aimeat-embed.js;
 *   aimeat-auth.js loads first.
 * @structure mount(element, opts) · grants() · revoke(origin, { forget }) · version ·
 *   the 'logout' event of AIMEAT.auth → { event: 'signed-out' } to every open frame
 * @usage
 *   <script src="https://aimeat.io/v1/libs/aimeat-auth.js"></script>
 *   <script src="https://aimeat.io/v1/libs/aimeat-embed.js"></script>
 *   const frame = AIMEAT.embed.mount(el, { src: 'https://powersticks.aimeat.app/', title: 'Powersticks', height: 560 });
 *   await AIMEAT.embed.grants();      // [{ app, granted, grantedAt, items, bytes }]
 *   await AIMEAT.embed.revoke('https://powersticks.aimeat.app', { forget: false });
 *   frame.destroy();
 * @version-history
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import { attach } from '../_core/namespace.js';
import { EMBED_VERSION, checkSrc, jsonBytes } from './rules.js';
import { listRecords, changeRecord, deleteRecord } from './record.js';
import { mount as mountFrame, broadcast } from './frame.js';

/** Whether the sign-out event is wired to the open frames. */
let signOutWired = false;

/** Tell every open frame when the person signs out of the host. */
function wireSignOut() {
  if (signOutWired) return;
  const a = window.AIMEAT && window.AIMEAT.auth;
  if (!a || typeof a.on !== 'function') return;
  a.on('logout', () => broadcast(null, { event: 'signed-out' }));
  signOutWired = true;
}

const embed = {
  /** The library's version. */
  version: EMBED_VERSION,

  /**
   * Frame an application in `element`. `src` must be https (http only for localhost and
   * *.localhost). `title` and `maker` are shown in the permission dialog as what the application
   * says. Throws when the src is refused or aimeat-auth.js is not loaded.
   * @param {HTMLElement|string} element
   * @param {{ src: string, title?: string, maker?: string, height?: number|string }} opts
   * @returns {{ iframe: HTMLIFrameElement, origin: string, destroy: () => void }}
   */
  mount(element, opts) {
    const frame = mountFrame(element, opts);
    wireSignOut();
    return frame;
  },

  /**
   * The applications the signed-in person has a record for: what each is allowed, how many items
   * it keeps and their size in bytes.
   * @returns {Promise<Array<{ app: string, granted: string[], grantedAt: string, items: number, bytes: number }>>}
   */
  async grants() {
    const records = await listRecords();
    return records.map(({ record }) => {
      const names = Object.keys(record.items);
      let bytes = 0;
      for (const n of names) bytes += jsonBytes(record.items[n] && record.items[n].value);
      return { app: record.app, granted: record.granted.slice(), grantedAt: record.grantedAt || '', items: names.length, bytes };
    });
  },

  /**
   * Take back what the person allowed an application. With `{ forget: true }` its record goes too,
   * the stored items and its identifier with it. An open frame of it gets `{ event: 'revoked' }`.
   * @param {string} origin  the application's origin, e.g. 'https://powersticks.aimeat.app'
   * @param {{ forget?: boolean }} [opts]
   * @returns {Promise<{ revoked: boolean, forgotten: boolean }>}
   */
  async revoke(origin, opts) {
    const { origin: app, key } = checkSrc(origin);
    let revoked;
    let forgotten = false;
    if (opts && opts.forget) {
      forgotten = await deleteRecord(key);
      revoked = forgotten;
    } else {
      revoked = await changeRecord(key, (current) => {
        if (!current || current.app !== app || !current.granted.length) return { record: null, result: false };
        current.granted = [];
        return { record: current, result: true };
      });
    }
    broadcast(app, { event: 'revoked' });
    return { revoked, forgotten };
  },
};

attach('embed', embed);

export { embed };
