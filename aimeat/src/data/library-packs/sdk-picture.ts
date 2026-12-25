/**
 * @file sdk-picture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-picture.js: a person picks a picture or takes one with
 *   the phone camera, the library makes it smaller, drops the location data in the file and stores
 *   it through aimeat-storage, answering its address. Its own file because library-packs/sdk.ts is
 *   near the line ceiling.
 * @structure PICTURE_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.0.3 - 2026-12-25 — store() refuses a public photo this browser cannot read (security review
 *     portion 57, decisions).
 *   v1.0.2 - 2026-12-25 - store() encodes a picture shrink() did not make; keepOriginal and encoded
 *     (security review portion 57).
 *   v1.0.1 - 2026-12-23 - The description says "server".
 *   v1.0.0 - 2026-12-20 - Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import type { LibraryPack } from './types.js';

export const PICTURE_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-picture',
    kind: 'sdk',
    category: 'media',
    title: 'Pictures: take, shrink, store',
    description: 'Let a person pick a picture or take one with the phone camera, make it smaller (the long side and the file size held to a limit, a phone photo stood the right way up), drop the location data and every other metadata in the file, and store it on the server through aimeat-storage, answering its address.',
    url: '/v1/libs/aimeat-picture.js',
    include: [
      '<script src="{{BASE_URL}}/v1/libs/aimeat-storage.js"></script>',
      '<script src="{{BASE_URL}}/v1/libs/aimeat-picture.js"></script>',
    ],
    requires: ['aimeat-auth', 'aimeat-storage'],
    license: 'MIT',
    apiSurface: 'AIMEAT.picture',
    status: 'preview',
    modelTier: 'needs-doc',
    interviewTriggers: ['photo', 'picture', 'image upload', 'camera', 'resize', 'kuva', 'valokuva', 'kamera', 'foto', 'imagen'],
    sizeEstimate: '~20KB',
    promptGroup: 'media',
    promptLine: '- aimeat-picture.js: a person picks or takes a picture, it is made smaller with its location data dropped, and stored, answering the address (`AIMEAT.picture.take()`). Load aimeat-storage.js before it.',
    aiDoc: 'AIMEAT.picture turns a picture a person picks or takes into a small file on the node with no location data in it. It stores through AIMEAT.storage (aimeat-storage.js, loaded before this file, after aimeat-auth.js).\n'
      + 'THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS (in the browser): take({ camera?, accept?, maxSide?, maxBytes?, type?, quality?, key?, visibility?, name?, store? }) → Promise of { key, url, bytes, width, height, type, original } or null when the person cancels: pick, then shrink, then store, in one call, the usual one (call it from a click: a browser opens a picker or the camera only on the person\'s own gesture); with store: false it stores nothing and answers the shrink result with preview, an object URL. pick({ camera?: true opens the phone camera (capture=environment), accept? default "image/*" }) → Promise of a File or null. shrink(file, { maxSide? default 1600, maxBytes? default 1000000, type? "image/jpeg" | "image/webp" | "image/png", quality? default 0.85 }) → Promise of { blob, width, height, type, bytes, scaled, original: { width, height, bytes, type } }. store(blob or the shrink result, { key?, visibility? "private" (default) | "public", name?, keepOriginal? }) → Promise of { key, url, bytes, encoded, width?, height? }. preview(blob) → an object URL to show before storing; revoke(url) frees it.\n'
      + 'HOW IT SHRINKS: a phone photo is stood the right way up (createImageBitmap with imageOrientation from the image), the long side is held to maxSide with the aspect kept (a picture is never made larger), and then the quality steps down (0.85, 0.75, 0.65, 0.55) and the side by 0.8 until the file is under maxBytes or the side would be under 320 px. A png with transparent pixels stays png; anything else becomes jpeg on a white background unless type says otherwise.\n'
      + 'THE LOCATION DATA: take() and shrink() always encode the picture again through a canvas, which writes only pixels, so the GPS position and every other metadata block of the original file are gone. store() does the same to a photo that shrink() did not make, such as the File of pick(): at its own pixel size (at most 4096 px on the long side) and as the same type (AVIF becomes webp, HEIC, TIFF and BMP become jpeg). store() keeps the bytes given for an SVG, a GIF, a moving picture, a file that is no picture and a picture this browser cannot read (a HEIC photo outside Safari), and with keepOriginal: true, which is for an app that needs the original file. The answer\'s encoded is false for each of these, and the file may then carry a location: tell the person before you make such a picture public. A photo this browser cannot read is not stored as public: store() with visibility "public" throws DECODE_FAILED and stores nothing, and the two ways on are visibility "private" or keepOriginal: true. shrink() refuses what the browser cannot read, so an app that must never store a location calls take(), or shrink() and then store().\n'
      + 'STORING: the default key is pictures/<yyyy-mm-dd>/<AIMEAT.id()>.<jpg|png|webp>, private. url is the stored file\'s address; a PRIVATE file shows in an <img> only through await AIMEAT.storage.viewUrl(url), and a public one by its address. name in place of the id writes over the same name on the same day.\n'
      + 'ERRORS carry err.code: NOT_AN_IMAGE (the file is not a picture), DECODE_FAILED (the browser cannot read it), ENCODE_FAILED, STORAGE_NOT_LOADED (load /v1/libs/aimeat-storage.js). Say each to the person in words.\n'
      + 'THE FLOW: button.onclick = async () => { const p = await AIMEAT.picture.take({ camera: true, maxSide: 1200 }); if (!p) return; img.src = await AIMEAT.storage.viewUrl(p.url); save({ photo: p.key }); }. Keep the key in the record the picture belongs to; never put a data: URI of the picture in a record.\n'
      + 'NOT THIS LIBRARY: a file that is not a picture, or a picture kept exactly as it is: aimeat-storage. A game\'s sprites and sounds: aimeat-assets. On the Atelier kit, AIMEAT.atelier.dropzone takes files dropped on a box and uploads them; pass each picture through AIMEAT.picture.shrink first when it should be smaller.',
    changelog: [{ version: '1.0.0', date: '2026-12-20', summary: 'Pick or take a picture, make it smaller with the location data dropped, and store it, answering its address.' }],
  },
];
