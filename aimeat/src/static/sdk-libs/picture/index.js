/**
 * @file picture/index.js
 * @description The aimeat-picture library: AIMEAT.picture. A person picks a picture or takes one
 *   with the phone camera, the library makes it smaller, removes the location data in the file, and
 *   stores it on the node through aimeat-storage, answering its address.
 *
 *   WHY IT EXISTS. Measured on 283 public apps on 2026-12-19: 40 drew a picture to a canvas and
 *   encoded it again (to resize or compress it) in their own code, and 15 of them then stored it on
 *   the node. aimeat-storage stores a file as it is, location data included. This is that code once.
 *
 *   THE LOCATION DATA. Every picture this library answers or stores was encoded again through a
 *   canvas, which writes only pixels: the GPS position and every other metadata block of the
 *   original file are not in it. The original bytes are never passed through.
 *
 *   NO UI. The only element it makes is the hidden file field of pick().
 * @structure pick · shrink · store · take · preview · revoke · attach('picture', …)
 * @usage
 *   <script src="/v1/libs/aimeat-auth.js"></script>
 *   <script src="/v1/libs/aimeat-storage.js"></script>
 *   <script src="/v1/libs/aimeat-picture.js"></script>
 *   button.onclick = async () => {
 *     const p = await AIMEAT.picture.take({ camera: true, maxSide: 1200 });
 *     if (p) img.src = await AIMEAT.storage.viewUrl(p.url);
 *   };
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { attach } from '../_core/namespace.js';
import { pick } from './pick.js';
import { shrink } from './shrink.js';
import { store } from './store.js';
import { take } from './take.js';
import { preview, revoke } from './preview.js';

const picture = {
  version: '1.0.0',
  pick,
  shrink,
  store,
  take,
  preview,
  revoke,
};

attach('picture', picture);
