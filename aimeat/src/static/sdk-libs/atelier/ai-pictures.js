/**
 * @file atelier/ai-pictures.js
 * @description Pictures in a text that a model wrote. The browser asks for a picture's address as soon as the
 *   picture is drawn, and an app page may load one from any address (utils/app-csp.ts), so an address a model
 *   wrote could carry the text of the conversation to another host without a press. In an AI answer a picture
 *   at an outside address is therefore a link with its words and its host. A picture of the app's own origin
 *   or the node, and a data: or blob: one, is drawn as AIMEAT.md draws it.
 *
 *   TWO STEPS AROUND THE RENDER. A browser can ask for the address when the element is made, before it is on
 *   the page, so the element must not be made: holdPictures() puts a mark inside the `![` of each outside
 *   picture, and AIMEAT.md then reads a link there. settlePictures() turns the marked links into what the
 *   reader sees and takes every mark away again, also from code, where the text was no picture.
 * @structure ownPicture(address) · holdPictures(text) · settlePictures(host)
 * @usage md.render(holdPictures(text), host); settlePictures(host);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { el } from './dom.js';
import { NODE_URL, APEX_URL } from '../_core/config.js';
import { parserText } from '../_core/safe-href.js';

/** Three characters that draw nothing and that no text has in this order. */
const MARK = '\u2060\u2063\u2060';

/** @param {string} text @returns {string} */
const unmarked = function (text) { return text.split(MARK).join(''); };

/**
 * An address as the browser reads it from this page. A text it reads no address from has no origin, so it
 * is never one of ours, and `unread` says why.
 * @param {string} address
 * @returns {{ protocol: string, origin: string, host: string, unread?: string }}
 */
function read(address) {
  try {
    return new URL(parserText(address), document.baseURI || location.href);
  } catch (e) {
    return { protocol: '', origin: '', host: '', unread: String(e) };
  }
}

/** The origins whose pictures are drawn: the page's own and the node's. @returns {string[]} */
function ownOrigins() {
  const out = [location.origin];
  for (const address of [document.baseURI, NODE_URL, APEX_URL]) {
    const origin = address ? read(address).origin : '';
    if (origin) out.push(origin);
  }
  return out;
}

/** Whether a picture's address stays with the app, the node or the page itself. @param {string} address @returns {boolean} */
export function ownPicture(address) {
  const u = read(address);
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true;
  return /^https?:$/.test(u.protocol) && ownOrigins().indexOf(u.origin) >= 0;
}

/**
 * The text with a mark in every outside picture. The closing marks are searched the way AIMEAT.md searches
 * them: the first `]`, a `(` right after it, and the first `)`.
 * @param {string} text
 * @returns {string}
 */
export function holdPictures(text) {
  let out = '';
  let from = 0;
  let close = 0;
  let paren = 0;
  let judged = -1;
  let own = false;
  for (let i = text.indexOf('!['); i >= 0; i = text.indexOf('![', i + 2)) {
    // Each search goes on from its last answer, so a text of many openers is read once.
    if (close >= 0 && close < i + 2) close = text.indexOf(']', i + 2);
    if (close < 0) break;
    if (text[close + 1] !== '(') continue;
    if (paren >= 0 && paren < close + 2) paren = text.indexOf(')', close + 2);
    if (paren < 0) break;
    if (judged !== close) {
      judged = close;
      const address = text.slice(close + 2, paren);
      // AIMEAT.md joins lines and takes quote marks off first, so an address over two lines is not judged here.
      own = !/[\n\r\u2028\u2029]/.test(address) && ownPicture(address);
    }
    if (own) continue;
    out += text.slice(from, i + 1) + MARK;
    from = i + 1;
  }
  return out + text.slice(from);
}

/** The link for an outside picture: its words, then its host. @param {HTMLElement} link @param {string} words @param {{ host: string }} u */
function nameLink(link, words, u) {
  const where = u.host;
  link.textContent = words && where ? words + ' (' + where + ')' : words || where;
}

/** @param {string} address @param {string} words @returns {HTMLElement} */
function picture(address, words) {
  return el('img', { alt: words, class: 'md-img', loading: 'lazy', src: address });
}

/**
 * What the reader sees after AIMEAT.md drew a held text into `host`.
 * @param {Element} host
 * @returns {void}
 */
export function settlePictures(host) {
  /** @param {any} node */
  const walk = function (node) {
    const kids = Array.prototype.slice.call(node.childNodes);
    kids.forEach(function (kid, i) {
      if (kid.nodeType === 1) { walk(kid); return; }
      if (kid.nodeType !== 3 || kid.textContent.indexOf(MARK) < 0) return;
      const next = kids[i + 1];
      if (next && next.nodeType === 1 && kid.textContent.endsWith('!' + MARK)) {
        kid.textContent = kid.textContent.slice(0, -MARK.length - 1);
        // No address: AIMEAT.md refused its scheme and drew the words alone.
        const address = next.getAttribute('href');
        const words = unmarked(next.textContent);
        if (address && ownPicture(address)) node.replaceChild(picture(address, words), next);
        else if (address) nameLink(next, words, read(address));
      }
      kid.textContent = unmarked(kid.textContent);
    });
  };
  walk(host);
  // A picture the marks did not reach: the markdown library read the text in another way.
  Array.prototype.slice.call(host.querySelectorAll('img')).forEach(function (img) {
    const address = img.getAttribute('src') || '';
    if (ownPicture(address)) return;
    const link = el('a', { href: address, target: '_blank', rel: 'noopener noreferrer nofollow' });
    nameLink(link, img.getAttribute('alt') || '', read(address));
    img.removeAttribute('src');
    img.replaceWith(link);
  });
}
