import { swallowed } from '/js/swallowed.js';
// Safe against a cycle: format.js reaches display-prefs.js and swallowed.js, and neither of those
// reaches back here.
import { relative } from '/js/format.js';
/**
 * @file public/js/utils.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared browser helpers used across all portal/SPA views — HTML/attribute escaping and
 *   entity decoding, relative-time and byte formatting, clipboard copy, locale detection/persistence,
 *   a whitelist HTML sanitizer, star-field generation, and a broken-image SVG fallback handler.
 *
 * @structure
 *   - escHtml/escAttr/decodeEntities: XSS-safe escaping + reversal of double-escaped names
 *   - timeAgo/formatBytes: human-readable time and size formatting
 *   - LOCALES/detectLocale/persistLocale: language preference via URL → localStorage → cookie → the
 *     node's own language → navigator
 *   - sanitizeHtml: strip to a safe tag/attribute whitelist
 *   - copyToClipboard/generateStars/handleImgError: clipboard, background stars, image error placeholder
 *   - downloadBlob/toCsvBlob: hand the viewer a file the page built, and build a CSV Excel can read
 *   - downloadNameOf: the name the node gave a fetched file (its Content-Disposition)
 *
 * @version-history
 *   v1.5.1 — 2026-12-26 — toCsvBlob(): a formula after the list separator of another region is text too.
 *   v1.5.0 — 2026-12-24 — addressLang(): a `?lang=` in the address follows the person's pick.
 *   v1.4.1 — 2026-12-23 — toCsvBlob(): a text a spreadsheet program would run as a formula is written as text.
 *   v1.4.0 — 2026-12-05 — downloadNameOf(): a file fetched with the session's token is saved under the
 *     name the node gave it, so a quote or an invoice PDF is not saved as "tarjous.pdf".
 *   v1.3.0 — 2026-11-02 — detectLocale: a browser that lists Finnish anywhere gets Finnish, and a stored
 *     language counts only as a person's pick, not as what an earlier load detected (Jouni, 2.11).
 *   v1.2.0 — 2026-10-29 — detectLocale reads the node's own language (window.__SITE.defaultLocale)
 *     before the browser's: a node bought from the store speaks its buyer's language.
 *   v1.0.1 — 2026-10-05 — escHtml escapes `'` too, so its result is safe in either kind of quoted
 *     attribute (secaudit 2026-10, C8).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-08-12 — Spanish added. detectLocale reads the LOCALES list instead of naming two
 *     languages in four places.
 *   v1.2.0 — 2026-08-23 — downloadBlob() and toCsvBlob(). The download idiom was inlined in nine
 *     views and had no home; the CSV writer had none at all on the browser side, so the compliance
 *     export would have been the tenth copy of one and the first copy of the other.
 *   v1.3.0 — 2026-09-13 — microsFromInput reads through parseAmount (/js/amount.js): it replaced the
 *     first comma, so "1,500.00" became 1.50 on the offer price form.
 */
import { parseAmount } from '/js/amount.js';

/** Micros per whole currency unit — money amounts are 6-decimal micro-units (matches USDC/x402). */
export const MONEY_UNIT = 1_000_000;

/** Format money micro-units as "1.50 EUR" / "0.002 USD" (≥2 decimals, up to 6 when sub-cent). */
export function fmtMoney(micros, currency) {
  const s = ((Number(micros) || 0) / MONEY_UNIT).toFixed(6).replace(/(\.\d{2}\d*?)0+$/, '$1');
  return currency ? `${s} ${currency}` : s;
}

/**
 * Parse a major-unit input ("1.50", "0,002", "1,500.00") into integer money micro-units; null when it
 * is not positive or cannot be read. An ambiguous "1,000" is null, so the form asks again.
 */
export function microsFromInput(str) {
  const n = parseAmount(str);
  if (n === null || !(n > 0)) return null;
  return Math.round(n * MONEY_UNIT);
}

/** HTML-escape a string (prevents XSS in user-generated content). */
export function escHtml(s) {
  if (!s) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Decode the common HTML entities back to plain text. Some names (e.g. workspace registry names)
 *  were HTML-escaped at write by older import paths, so a literal "STT & Voice" reached storage as
 *  "STT &amp; Voice" and then double-escaped on render. Names are plain text — decode them for
 *  display. HTM re-escapes on render, so this stays XSS-safe. Decode &amp; LAST so "&amp;lt;"
 *  resolves to "&lt;", not "<". */
export function decodeEntities(s) {
  if (!s) return '';
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Attribute-escape a string (for use inside HTML attributes). */
export function escAttr(s) {
  if (!s) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * How long ago, in the reader's own language.
 *
 * It used to build the string itself out of `'s ago'`, `'m ago'`, `'h ago'` and `'d ago'`, which is
 * plain English hardcoded into fifty-odd screens: a fully Finnish page read "10h ago". The obvious
 * repair is four translation keys, and it is a trap — one `{n}` cannot carry a language whose noun
 * changes with the number, and no key can produce "eilen" for a day. CLDR holds those rules and
 * `Intl.RelativeTimeFormat` reads them, which is what /js/format.js does here.
 *
 * The signature is unchanged, so the fifty-nine call sites did not move.
 */
export function timeAgo(iso) {
  return iso ? relative(iso) : '';
}

/** Format bytes to human-readable size. */
export function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

/** Copy text to clipboard with fallback. */
export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for insecure contexts
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  }
}

/** The languages this node ships UI text in. Mirrors LOCALES in src/i18n.ts. */
export const LOCALES = ['en', 'fi', 'es'];

/** The mark that a language was picked on this device (localStorage, and a cookie for the server). */
export const LANG_CHOSEN_KEY = 'aimeat-lang-chosen';

/** Did the person pick a language on this device, here or on the front page? */
export function langPickedHere() {
  return localStorage.getItem(LANG_CHOSEN_KEY) === '1' || /(?:^|;\s*)aimeat-lang-chosen=1(?:;|$)/.test(document.cookie);
}

const baseTag = (tag) => String(tag || '').split('-')[0].toLowerCase();

/**
 * The browser's language this node speaks. A browser that lists Finnish anywhere gets Finnish: many
 * Finnish browsers list English first (Jouni, 2.11.2026). 'es-CO' and 'es-419' both answer 'es'.
 */
function browserLocale() {
  const listed = (navigator.languages?.length ? [...navigator.languages] : [navigator.language]).map(baseTag);
  if (listed.includes('fi')) return 'fi';
  return listed.find((tag) => LOCALES.includes(tag)) ?? 'en';
}

/** Detect user's preferred locale from URL → a pick stored on this device → the node's own language → the browser. */
export function detectLocale() {
  // 1. URL parameter
  const params = new URLSearchParams(window.location.search);
  const langParam = params.get('lang');
  if (LOCALES.includes(langParam)) return langParam;

  // The node's own language, when the operator named one (site.default_locale): a node bought from
  // the store speaks its buyer's language on the first visit, whatever the browser says (UX review
  // 2026-10-29, the onboarding buttons read in English on a Finnish customer's node).
  const nodeLang = typeof window !== 'undefined' ? /** @type {any} */ (window).__SITE?.defaultLocale : undefined;
  const fromNode = LOCALES.includes(nodeLang) ? nodeLang : null;

  // 2-3. Stored, in localStorage or the cookie. loadTranslations() stores whatever was detected on
  // every load, so a stored value counts as a pick only with its mark, or when it differs from what
  // those loads detected (the node's language, else the browser's first): a pick from before the mark.
  const detectedBefore = fromNode ?? (LOCALES.includes(baseTag(navigator.language)) ? baseTag(navigator.language) : 'en');
  const picked = langPickedHere();
  const counts = (value) => LOCALES.includes(value) && (picked || value !== detectedBefore);
  const stored = localStorage.getItem('aimeat-lang');
  if (counts(stored)) return stored;
  const match = document.cookie.match(/(?:^|;\s*)aimeat-lang=([a-z]{2})(?:;|$)/);
  if (match && counts(match[1])) return match[1];

  // 4. The node's own language; 5. the browser's.
  return fromNode ?? browserLocale();
}

/** Persist locale preference to localStorage and cookie. */
export function persistLocale(locale) {
  localStorage.setItem('aimeat-lang', locale);
  document.cookie = `aimeat-lang=${locale};path=/;max-age=31536000;SameSite=Lax`;
}

/**
 * A `?lang=` in the address wins over every stored choice (detectLocale), so it follows the person's
 * pick: left as it was, a reload brought the old language back. The rest of the address stays as it
 * is, and an address without the parameter gets none. The same function as in the served libraries'
 * src/static/sdk-libs/_core/lang.js, which this page cannot import.
 */
export function addressLang(locale) {
  const { pathname, search, hash } = window.location;
  const followed = search.replace(/([?&]lang=)[^&]*/, `$1${locale}`);
  if (followed !== search) window.history.replaceState(window.history.state, '', pathname + followed + hash);
}

/** Strip HTML tags, allowing only a safe whitelist. */
export function sanitizeHtml(html) {
  if (!html) return '';
  const ALLOWED = /^(b|i|em|strong|code|a|br|p|ul|ol|li|blockquote)$/i;
  const div = document.createElement('div');
  div.innerHTML = String(html);
  function walk(node) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) continue; // text node — keep
      if (child.nodeType !== 1) { child.remove(); continue; }
      const tag = child.tagName.toLowerCase();
      if (!ALLOWED.test(tag)) {
        // Replace disallowed element with its text content
        child.replaceWith(document.createTextNode(child.textContent || ''));
        continue;
      }
      // Strip all attributes except href on <a>
      for (const attr of Array.from(child.attributes)) {
        if (tag === 'a' && attr.name === 'href') {
          // Only allow http(s) and relative URLs
          if (!/^(https?:\/\/|\/)/.test(attr.value)) child.removeAttribute('href');
          child.setAttribute('rel', 'noopener noreferrer');
          child.setAttribute('target', '_blank');
        } else {
          child.removeAttribute(attr.name);
        }
      }
      walk(child);
    }
  }
  walk(div);
  return div.innerHTML;
}

/** Generate twinkling star elements for background canvas. */
export function generateStars(container, count = 80) {
  for (let i = 0; i < count; i++) {
    const star = document.createElement('div');
    star.className = 'star';
    star.style.left = Math.random() * 100 + '%';
    star.style.top = Math.random() * 100 + '%';
    star.style.animationDuration = (2 + Math.random() * 4) + 's';
    star.style.animationDelay = (Math.random() * 5) + 's';
    container.appendChild(star);
  }
}

/**
 * Broken image fallback handler.
 * Probes the original URL with HEAD to determine the reason (auth vs not found),
 * then replaces the <img> with an inline SVG placeholder.
 *
 * Usage in Preact/HTM:  onError=${handleImgError}
 */
/**
 * Hand the browser a file the page built, and clean up after it.
 *
 * This exact seven-line idiom was inlined in nine views before it lived anywhere — admin backup,
 * admin security, admin portal, the skills service, the data wallet, memory, packages, aimeat-os and
 * the portfolio builder. Nine copies of a `URL.revokeObjectURL` that one of them will eventually
 * forget, which is a leak nobody would ever look for. New callers use this; the nine are a separate
 * tidy-up and not this change's business.
 *
 * `revokeObjectURL` runs synchronously after `click()` on purpose: the browser has already taken the
 * URL by then, and holding it open is what leaks.
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * The name the node gave a fetched file. A page that fetches a file with the session's token and
 * hands it over with downloadBlob() has to name it, and the node already did: the answer's
 * Content-Disposition holds the name, in the RFC 5987 form (`filename*=UTF-8''…`) when it has
 * letters outside ASCII. `fallback` is used when the answer names nothing.
 * @param {Response} response
 * @param {string} fallback
 * @returns {string}
 */
export function downloadNameOf(response, fallback) {
  const said = response?.headers?.get?.('Content-Disposition') || '';
  const wide = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(said);
  if (wide) {
    // A name that is not valid percent-encoding falls through to the plain form.
    try { return decodeURIComponent(wide[1].trim()); } catch (err) { swallowed('utils: download name', err); }
  }
  const plain = /filename\s*=\s*"([^"]+)"/i.exec(said) || /filename\s*=\s*([^;]+)/i.exec(said);
  return plain ? plain[1].trim() : fallback;
}

/**
 * Rows to CSV text, quoted the one way that survives Excel.
 *
 * Every field is quoted rather than only the ones that need it: the alternative is deciding per
 * field, and the decision is wrong the first time a value contains a delimiter, a quote or a
 * newline. CRLF line endings and a UTF-8 BOM because that is what Excel reads correctly — without
 * the BOM it renders every non-ASCII name as mojibake, which in a compliance export is a document
 * somebody cannot use.
 *
 * A quoted cell is still read as a formula when it starts with = + - @ a tab or a carriage return, so
 * such a text gets an apostrophe before it. A plain number keeps its sign. The node's own exports have
 * the same rule (src/utils/csv-cell.ts), and test/unit/csv-cell.test.ts holds the two together.
 */
export function toCsvBlob(headers, rows) {
  // A program whose region has another list separator than the comma splits a cell there too.
  const within = (s) => s.replace(/([;\t\r\n])("*)([=+\-@][^;,\t\r\n]*)/g, (all, sep, quotes, rest, at) =>
    (!(at === 0 && /[\t\r]/.test(sep)) && (rest.startsWith('=') || /^[+\-@]\S.*(?:[A-Za-z.]\(|\|)/.test(rest)) ? `${sep}'${quotes}${rest}` : all));
  const safe = (s) => (/^[=+\-@\t\r]/.test(s) && !/^[-+]?\d+(?:[.,]\d+)?$/.test(s) ? `'${s}` : s);
  const cell = (v) => `"${safe(within(String(v ?? ''))).replace(/"/g, '""')}"`;
  const body = [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  // The BOM is written as an escape, never as a literal character: a bare one in source is
  // invisible, and the next person to touch this line would delete it without seeing it.
  return new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8' });
}

export function handleImgError(e) {
  const img = e.target;
  if (img.dataset.fallback) return; // already handled
  img.dataset.fallback = '1';

  const src = img.src;
  const w = img.width || img.clientWidth || 40;
  const h = img.height || img.clientHeight || 40;

  // Probe with HEAD to get status code
  fetch(src, { method: 'HEAD' }).then(r => {
    const status = r.status;
    let label, icon;
    if (status === 401 || status === 403) {
      label = 'Login';
      icon = `<path d="M12 2C9.24 2 7 4.24 7 7v3H5v10h14V10h-2V7c0-2.76-2.24-5-5-5zm0 2c1.66 0 3 1.34 3 3v3H9V7c0-1.66 1.34-3 3-3zm-5 8h10v6H7v-6z" fill="currentColor" opacity=".7"/>`;
    } else {
      label = 'N/A';
      icon = `<path d="M21 5v6.59l-3-3L13.41 13 9 8.59 3 14.59V5c0-1.1.9-2 2-2h14c1.1 0 2 .9 2 2zm0 14c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2v-2.58l6-6L13.41 15 18 10.41l3 3V19z" fill="currentColor" opacity=".5"/><line x1="4" y1="4" x2="20" y2="20" stroke="currentColor" stroke-width="1.5" opacity=".5"/>`;
    }
    applyFallbackSvg(img, w, h, label, icon);
  }).catch((err) => {
    swallowed('utils', err);
    applyFallbackSvg(img, w, h, 'N/A',
      `<path d="M21 5v6.59l-3-3L13.41 13 9 8.59 3 14.59V5c0-1.1.9-2 2-2h14c1.1 0 2 .9 2 2zm0 14c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2v-2.58l6-6L13.41 15 18 10.41l3 3V19z" fill="currentColor" opacity=".5"/><line x1="4" y1="4" x2="20" y2="20" stroke="currentColor" stroke-width="1.5" opacity=".5"/>`);
  });
}

function applyFallbackSvg(img, w, h, label, iconPath) {
  const fontSize = Math.max(8, Math.min(w * 0.2, 11));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" rx="4" fill="%23222" stroke="%23444" stroke-width="1"/>` +
    `<g transform="translate(${w/2 - 12},${h/2 - 14})" color="%23888">${iconPath}</g>` +
    `<text x="${w/2}" y="${h/2 + 14}" text-anchor="middle" fill="%23777" font-family="sans-serif" font-size="${fontSize}">${label}</text>` +
    `</svg>`;
  img.src = `data:image/svg+xml,${svg}`;
  img.style.objectFit = 'contain';
}
