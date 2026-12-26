/**
 * @file src/utils/file-download-headers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The response headers a STORED file is served with, in one place: the content type,
 *   whether a browser may render it, and what it is allowed to do if it does.
 *
 *   THE HOLE THIS CLOSES (August 2026 audit, H-26). A stored file's `Content-Type` comes from
 *   whoever uploaded it, and `GET /v1/pub/:gaii/{*key}` serves a public file to anyone, from the
 *   apex origin, with no auth. Upload `text/html`, mark it public, and the node hands your page to
 *   any visitor on the same origin as the portal, its cookies and its session storage. `image/svg+xml`
 *   is the same hole with a friendlier name: an SVG is a document that may carry `<script>`.
 *
 *   THE ANSWER, IN THREE HEADERS.
 *   - `Content-Disposition: attachment` for anything outside the inline allowlist below, so the
 *     browser saves the file instead of making a document out of it. This is the header that
 *     actually stops it; the other two are what happens when something ignores this one.
 *   - `X-Content-Type-Options: nosniff`, so a file declared `text/plain` is never re-read as HTML
 *     because its first bytes look like markup. The node already sets this on every response from
 *     server-bootstrap/static-files.ts; it is repeated here so the guarantee belongs to the download
 *     path rather than to the order two middlewares happen to be mounted in.
 *   - A `Content-Security-Policy` that overrides the node-wide one for this response. The node-wide
 *     policy allows `script-src 'self'`, and an uploaded file IS 'self': a stored HTML page could
 *     load a stored .js file from the same origin and be a fully scripted page. These two policies
 *     allow neither.
 *
 *   WHY THE ALLOWLIST IS SHAPED THE WAY IT IS. Content-Disposition only affects a top-level
 *   navigation; `<img>`, `<video>`, a scripted request and every non-browser client ignore it. So
 *   the cost of
 *   marking a type as an attachment is paid by exactly one surface, "open this file in a new tab",
 *   and the types on the list are the ones a person expects to see when they do that. Everything on
 *   the list is also inert: a browser builds an image, media or text document out of it, and none of
 *   those can run script or read the origin's storage. HTML, SVG and XML can, and unknown types
 *   (`application/octet-stream`, the default when an upload declares no type) could be anything.
 * @structure
 *   - isInlineSafeFileType() -- the allowlist, as a predicate
 *   - setStoredFileHeaders() -- sets Content-Type, nosniff, Content-Disposition and the CSP
 *   - setStoredImageHeaders() -- the same for a door that serves only a picture, typed by its bytes
 *   - attachmentDisposition() -- the Content-Disposition of a download a route renders itself
 *   - inlineDisposition() -- the same for a document a browser may show in place
 *   - nameWithTypeExtension() -- a name from a key gets the extension its type implies
 * @usage
 *   import { setStoredFileHeaders } from '../utils/file-download-headers.js';
 *   setStoredFileHeaders(res, file);       // then Content-Length / Content-Range / Cache-Control
 *   res.end(file.data);
 * @version-history
 *   v1.7.0 -- 2026-12-26 -- A name with half of a surrogate pair no longer throws. The object stores'
 *     signed read addresses use attachmentDisposition() too, in place of a copy (security review portion 76).
 *   v1.6.0 -- 2026-12-21 -- A file named from its key is saved with the extension its stored type
 *     implies when the key's last segment has none (wish-get-v1-pub-a-file-whose-key-has-no-extension-
 *     saves-with-the-). A name the caller gives, and a key that ends in an extension, are kept as they are.
 *   v1.5.0 -- 2026-12-14 -- setStoredFileHeaders() takes `contentSecurityPolicy` from a route whose
 *     policy is stricter than the default (the app space's sandbox).
 *   v1.4.0 -- 2026-12-06 -- inlineDisposition(). Every route that names a download goes through these
 *     two: a name built into a header by hand put a letter outside Latin-1 (Š, an emoji) raw into it,
 *     and Node refused the header with a 500.
 *   v1.3.0 -- 2026-12-05 -- attachmentDisposition(): a PDF a route renders (an invoice, a quote)
 *     is saved under the name its service gives it (utils/document-file-name.ts), Finnish letters whole.
 *   v1.2.2 -- 2026-10-25 -- secaudit2026oct22: a stored type that is not one MIME type (a
 *     comma-separated list, no subtype) is served as an application/octet-stream attachment;
 *     isSingleMimeType() added. A clean single type is served as before.
 *   v1.2.1 -- 2026-09-24 -- setStoredImageHeaders() serves GIF and AVIF too, the pictures a screenshot
 *     could be stored as before A7-2; SVG stays out.
 *   v1.2.0 -- 2026-09-24 -- setStoredImageHeaders(): the app icon and screenshot doors serve a PNG,
 *     JPEG or WebP typed by its bytes, and nothing else. They sent the stored label as it was, so a
 *     page stored under an app's icon key was served as a page (A7-2).
 *   v1.1.0 -- 2026-09-08 -- `downloadName`: the name a file is SAVED as, when the caller knows it
 *     and the key does not. A direct-message attachment is stored at dm/<thread>/<message>/<id>, so
 *     the key's last segment is an id: pressing download saved `23ea6d2c`, with no extension and no
 *     trace of the name the sender gave it. Content-Disposition beats an anchor's `download`
 *     attribute, so this had to be fixed on the response rather than in the page.
 *   v1.0.0 -- 2026-08-11 -- August 2026 audit H-26: extracted from routes/storage-files.ts, which
 *     had seven download responses each setting the uploader's Content-Type and nothing else.
 */
import type { Response } from 'express';
import { sniffedContentType, verifiedContentType } from './app-content-type.js';
import { rasterImageType, type RasterImageType } from './raster-image.js';

/**
 * Everything a stored file may be rendered as when someone navigates to it. Read the reasoning in
 * the file header before adding to it: a type belongs here only when a browser CANNOT run script
 * from it, whatever the bytes say.
 *
 * SVG is checked first and on purpose. It is an image by name and a scriptable document in fact,
 * and `startsWith('image/')` would otherwise wave it through.
 */
export function isInlineSafeFileType(mimeType: string | undefined | null): boolean {
    if (!isSingleMimeType(mimeType)) return false;
    const type = (mimeType ?? '').split(';')[0].trim().toLowerCase();
    if (type.startsWith('image/svg')) return false;
    if (type.startsWith('image/')) return true;
    // A media document is as inert as an image document, and this is the difference between a public
    // .mp4 playing in a tab and a public .mp4 landing in the downloads folder.
    if (type.startsWith('audio/') || type.startsWith('video/')) return true;
    // A PDF's own scripting runs in the viewer, with no access to the page's origin, cookies or
    // storage. It is the one entry here that is not literally inert, and it is on the list because
    // the viewer is the boundary.
    if (type === 'application/pdf') return true;
    // text/plain only. text/html is the attack, and the rest of text/* (xml, xsl, and whatever a
    // browser decides to handle next) is not worth guessing about.
    if (type === 'text/plain') return true;
    return false;
}

/** RFC 9110 token characters, the only ones a type or subtype may hold. */
const MIME_ESSENCE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

/**
 * Whether a stored type is ONE MIME type: `type/subtype`, optionally followed by `;` parameters,
 * and no comma anywhere. A browser that receives a comma-separated list acts on the last valid
 * member, while the inline decision reads the first, so a list is never treated as either.
 */
export function isSingleMimeType(mimeType: string | undefined | null): boolean {
    const raw = (mimeType ?? '').trim();
    if (!raw || raw.includes(',')) return false;
    return MIME_ESSENCE.test(raw.split(';')[0].trim());
}

/**
 * For a file that will never be rendered. `sandbox` with no tokens gives the document an opaque
 * origin and no script, no forms and no top-level navigation, so a browser that ignores the
 * attachment disposition still gets a page that can reach nothing. It costs nothing here: an
 * attachment produces no document, and a download is not subject to the response's own CSP.
 */
const CSP_ATTACHMENT = "default-src 'none'; sandbox; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/**
 * For a file that IS meant to be shown. Same "reach nothing" policy, minus `sandbox`, plus the
 * three sources a browser-generated document needs to display the very bytes it navigated to:
 * `img-src` for an image document, `media-src` for audio and video, `object-src` for the PDF viewer,
 * which embeds the document it is showing. A bare `default-src 'none'` has broken image and PDF
 * documents in shipped browsers, and a blank tab where a picture used to be is not a security win.
 *
 * `frame-ancestors 'self'` states what the node already enforces with `X-Frame-Options: SAMEORIGIN`
 * on every response, so nothing that frames a file today stops working.
 */
const CSP_INLINE = "default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/**
 * `Content-Disposition` value with a filename a person recognises.
 *
 * Two forms, because one of them cannot carry a Finnish filename and the other is not understood
 * everywhere: `filename=` is the ASCII fallback, `filename*=` is the RFC 5987 UTF-8 form that every
 * current browser prefers. The ASCII form is sanitised rather than dropped, because a header value
 * with a non-ASCII byte in it makes Node throw ERR_INVALID_CHAR and turns a download into a 500.
 * The percent-encoding escapes `'()*` on top of encodeURIComponent: they are legal in a URI
 * component and illegal in an RFC 5987 ext-value.
 */
/**
 * A caller-supplied save-as name, reduced to something that can only ever be a filename.
 *
 * Path separators go (a name is not an address), and so does everything below space, because a
 * newline in a header value is header injection and `dispositionValue` percent-encodes rather than
 * refuses. Length is capped well under what any filesystem takes. Empty in, empty out — the caller
 * falls back to the key.
 */
export function safeDownloadName(name: string | undefined | null): string {
    if (!name) return '';
    return String(name)
        .replace(/[\\/]/g, '_')
        // eslint-disable-next-line no-control-regex -- control characters in a header value are the thing being removed
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim()
        .slice(0, 200);
}

function dispositionValue(disposition: 'inline' | 'attachment', name: string): string {
    // Half of a surrogate pair (an emoji cut in two by a length limit, a name damaged on its way) is no
    // character, and encodeURIComponent throws on it: the download answered 500.
    const filename = name.replace(/\p{Surrogate}/gu, '');
    if (!filename) return disposition;
    const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
    const utf8 = encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/**
 * The `Content-Disposition` value of a download a route makes itself (a rendered PDF, an export), and
 * of the one an object store answers with (storage/blob/, a signed read address): `attachment` with the
 * name in both forms, so a name with Finnish letters arrives whole.
 */
export function attachmentDisposition(filename: string): string {
    return dispositionValue('attachment', safeDownloadName(filename));
}

/** The same for a document a browser may show in place (a signed PDF opened in a tab). */
export function inlineDisposition(filename: string): string {
    return dispositionValue('inline', safeDownloadName(filename));
}

/**
 * Set every header that describes WHAT a stored file is and what a browser may do with it. Call it
 * on each response that carries file bytes, including HEAD and byte-range replies, so a client
 * cannot learn one answer from a HEAD and get a different one from the GET.
 *
 * The caller still sets `Content-Length` (or `Content-Range`), caching and any CORS headers: those
 * depend on which door the file came through, and these four do not.
 *
 * Pass `utf8Verified` when the record carries it — a metadata read has it and a range reply cannot
 * sniff. Otherwise pass the WHOLE file as `data`, even when replying with a range: the content type
 * is sniffed from it, and a multi-byte character straddling a range boundary would fail a decode of
 * the slice while the file itself is good UTF-8.
 */
export function setStoredFileHeaders(
    res: Response,
    file: { key: string; mimeType: string; data?: Buffer | Uint8Array | null; utf8Verified?: boolean; downloadName?: string; contentSecurityPolicy?: string },
): void {
    const inline = isInlineSafeFileType(file.mimeType);
    // A stored verdict WINS over the bytes in hand, and that ordering is the point: a range response
    // holds a slice, and sniffing a slice can disagree with the full GET when a multi-byte character
    // straddles the boundary. The verdict is a property of the file, so both responses name the same
    // type. Only a file written before the verdict existed falls through to reading the bytes.
    //
    // An EMPTY `data` is treated as "no bytes were supplied" rather than as an empty file, and that
    // is not pedantry: a metadata-only record carries a zero-length buffer, zero bytes decode as
    // valid UTF-8, and the sniffer would cheerfully stamp `charset=utf-8` on a file it has never
    // seen. A genuinely empty file loses nothing by not being told which encoding its no bytes are in.
    const supplied = file.data && file.data.length > 0 ? file.data : null;
    // A stored value that is not one MIME type goes out as an octet-stream, so the header a browser
    // acts on and the inline decision above come from the same reading of it.
    const stored = isSingleMimeType(file.mimeType) ? file.mimeType : 'application/octet-stream';
    res.setHeader('Content-Type', file.utf8Verified === undefined
        ? sniffedContentType(stored, supplied)
        : verifiedContentType(stored, file.utf8Verified));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // A route with a stricter policy of its own names it (the app space: a sandbox on every file).
    res.setHeader('Content-Security-Policy', file.contentSecurityPolicy ?? (inline ? CSP_INLINE : CSP_ATTACHMENT));
    // The name the file is SAVED as. A key is an address, and its last segment is only the closest
    // thing to a filename we have — for a direct-message attachment that segment is the attachment's
    // id, so a person who pressed download got a file called `23ea6d2c` with no extension. Whoever
    // knows the real name passes it as `downloadName` (the recipient's inbox does), and the key is
    // the fallback for everything that does not. A key with no segments still gets a bare
    // disposition rather than a broken header.
    const filename = safeDownloadName(file.downloadName)
        || nameWithTypeExtension(String(file.key ?? '').split('/').filter(Boolean).pop() ?? '', stored);
    res.setHeader('Content-Disposition', dispositionValue(inline ? 'inline' : 'attachment', filename));
}

/**
 * The extension a stored type implies, for the types people download and open in another program.
 * A type that is not here (application/octet-stream above all) implies none.
 */
const EXTENSION_BY_TYPE: Record<string, string> = {
    'application/pdf': 'pdf', 'application/json': 'json', 'application/zip': 'zip', 'application/xml': 'xml',
    'application/gzip': 'gz', 'application/rtf': 'rtf', 'application/epub+zip': 'epub',
    'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.spreadsheet': 'ods',
    'text/plain': 'txt', 'text/csv': 'csv', 'text/markdown': 'md', 'text/html': 'html', 'text/calendar': 'ics',
    'text/vcard': 'vcf', 'text/xml': 'xml',
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
    'image/svg+xml': 'svg', 'image/heic': 'heic',
    'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'weba', 'audio/mp4': 'm4a',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
};

/**
 * A name taken from a key, with the extension its stored type implies when the name has none. A key
 * is an address, not a file name: an app stored a CV under `cv.file.resume-pdf`, and a browser on the
 * app's own origin cannot rename a download from another origin, so the file was saved with no
 * extension and opened in no program. A name that already ends in an extension (one to five letters
 * or digits after its last dot) is kept as it is, whatever the type says.
 */
export function nameWithTypeExtension(name: string, mimeType: string | undefined | null): string {
    if (!name || /\.[a-z0-9]{1,5}$/i.test(name)) return name;
    const ext = EXTENSION_BY_TYPE[(mimeType ?? '').split(';')[0].trim().toLowerCase()];
    return ext ? `${name}.${ext}` : name;
}

/** The extension a picture is saved with, by the type its bytes are. */
const IMAGE_EXTENSION: Record<RasterImageType, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
};

/**
 * Headers for a stored file that a door serves ONLY as a picture: an app's icon and its screenshot.
 *
 * The type comes from the bytes (utils/raster-image.ts), never from the label the file was stored
 * with, and only a PNG, JPEG, WebP, GIF or AVIF image is served. Anything else answers false having set
 * nothing, so the door can send its own refusal on a clean response. These doors used to send the
 * stored type as it was, so `text/html` or `image/svg+xml` stored under an app's icon key came back
 * as a page on the node's origin (A7-2).
 *
 * `name` is what the picture is saved as, without the extension, which follows the type. Without it
 * the key's last segment is used, as for every stored file.
 */
export function setStoredImageHeaders(
    res: Response,
    file: { key: string; data?: Buffer | Uint8Array | null; name?: string },
): boolean {
    const type = rasterImageType(file.data);
    if (!type) return false;
    setStoredFileHeaders(res, {
        key: file.key,
        mimeType: type,
        data: file.data,
        ...(file.name ? { downloadName: `${file.name}.${IMAGE_EXTENSION[type]}` } : {}),
    });
    return true;
}
