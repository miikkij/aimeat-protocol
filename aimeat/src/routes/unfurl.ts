/**
 * @file src/routes/unfurl.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Generic link-preview (unfurl) endpoints. A client passes any http(s) URL and gets back
 *   its OpenGraph/Twitter-card metadata (title/description/image/siteName) so a pasted link can render
 *   as a rich card. Reusable by any client (inbox threads, notebook, workspace docs) — not tied to one
 *   view (SSR-free: returns JSON, never HTML).
 *
 *   Security: the page fetch and the image fetch BOTH go through `safeFetch` (Rule 10 invariant #3),
 *   which blocks SSRF (private/loopback/link-local/cloud-metadata targets, re-validated per redirect).
 *   Responses are size-capped and content-type-checked so a link to a huge file / non-HTML page can't be
 *   used to make the node slurp arbitrary bytes. The image is proxied (GET /v1/unfurl/image) rather than
 *   handed to the browser directly: the SPA's CSP is `img-src 'self' data: blob:` (no remote hosts), and
 *   proxying also keeps each viewer's IP from leaking to the third-party site. Both routes require auth.
 *
 * @structure
 *   - GET /v1/unfurl?url=      → { url, resolvedUrl, title, description, image, siteName }  (cached ~1h)
 *   - GET /v1/unfurl/image?url= → the remote image bytes, streamed back same-origin (auth'd, size-capped)
 *   - parseMeta(html, base)    → extract OG/Twitter/<title> metadata, resolving relative image URLs
 *
 * @version-history
 *   2026-12-26 — A kept preview is small: its texts are cut to a length and copied out of the page, so
 *     the cache does not hold the page's own text for an hour, a picture address over the limit is left
 *     out, and an address over 4096 characters is refused (security review portion 64, F-d6abdf5d1a).
 *   2026-10-31 — parseMeta reads the page's <meta> tags and <title> once, in one linear pass
 *     (utils/html-tag-scan.ts), in place of up to 18 patterns that each ran from every `<meta` and cost
 *     the square of the page's size on a page full of openers; exported for its test
 *     (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-1).
 *   v1.1.0 — 2026-10-05 — The page is read with readBodyPrefix and the image with readBodyCapped
 *     (utils/read-capped.ts) in place of a private copy, so an image over the ceiling is refused (413)
 *     rather than served cut (secaudit 2026-10, C6).
 *   v1.0.0 — 2026-07-21 — Initial link-preview endpoints (inbox message link cards).
 *   v1.0.1 — 2026-09-29 — decodeEntities decodes in one pass and is exported for its test. The chain
 *     decoded &amp; before &lt;, so a page title with `&amp;lt;` came out as `<` (CodeQL
 *     js/double-escaping, the same fault as alert 1682).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth } from '../auth/middleware.js';
import { safeFetch } from '../utils/url-validator.js';
import { cached } from '../services/cache.js';
import { logger } from '../utils/logger.js';
import { readBodyCapped, readBodyPrefix } from '../utils/read-capped.js';
import { metaTags, metaContentOf, titleText, type MetaAttributes } from '../utils/html-tag-scan.js';

/** Page fetch caps — an unfurl only needs the <head>, so a small ceiling covers real pages. */
const MAX_HTML_BYTES = 512 * 1024;      // 512 KB of HTML is plenty to reach the OG tags
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB preview-image ceiling
const FETCH_TIMEOUT_MS = 8_000;
const UNFURL_TTL_MS = 3_600_000;         // preview metadata is stable — cache an hour
/** The longest address a preview is made of. Browsers and proxies handle links of about this length. */
const MAX_URL_CHARS = 4096;
/** The longest texts a preview keeps. A card shows a line of title and a few lines of description. */
const MAX_TITLE_CHARS = 500;
const MAX_DESCRIPTION_CHARS = 2000;
const MAX_SITE_NAME_CHARS = 300;
/** A desktop UA — some sites serve a bare / bot-hostile page to an unknown client, hiding OG tags. */
const UA = 'Mozilla/5.0 (compatible; AIMEAT-LinkPreview/1.0; +https://aimeat.io)';


const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#039': "'", '#x27': "'", nbsp: ' ' };

/**
 * Minimal HTML-entity decode for the short text we pull out of meta tags. One pass, so each entity
 * is decoded once: `&amp;lt;` is the text `&lt;`.
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#0?39|#x27|nbsp);/gi, (_, name: string) => ENTITIES[name.toLowerCase()]);
}

/**
 * A <meta> tag's content by property or name, in any attribute order. The tags are read once per page
 * in one linear pass (utils/html-tag-scan.ts), not with a pattern per key run from every `<meta`.
 */
function metaByKey(tags: MetaAttributes[], key: string): string | null {
  const v = metaContentOf(tags, ['property', 'name'], key);
  return v ? decodeEntities(v.trim()) : null;
}

interface Preview {
  url: string;
  resolvedUrl: string;
  title: string | null;
  description: string | null;
  image: string | null;    // absolute original image URL; the client fetches it via /v1/unfurl/image
  siteName: string | null;
}

/**
 * A text of a preview as it is kept: cut to its length, and a new string. V8 makes a slice of a long
 * string a reference into that string, so a kept slice would keep the whole page in memory.
 */
function keptText(text: string | null, max: number): string | null {
  return text === null ? null : Buffer.from(text.slice(0, max), 'utf8').toString('utf8');
}

/** Pull OG/Twitter/<title> metadata out of a page, resolving a relative og:image against the page URL. */
export function parseMeta(html: string, originalUrl: string, resolvedUrl: string): Preview {
  const head = html.slice(0, 200_000); // OG tags live in <head>; cap the work
  const tags = metaTags(head);
  const titleTag = titleText(head);
  const title = metaByKey(tags, 'og:title') || metaByKey(tags, 'twitter:title')
    || (titleTag !== null ? decodeEntities(titleTag.trim()) : null);
  const description = metaByKey(tags, 'og:description') || metaByKey(tags, 'twitter:description')
    || metaByKey(tags, 'description');
  const rawImage = metaByKey(tags, 'og:image') || metaByKey(tags, 'og:image:url') || metaByKey(tags, 'twitter:image');
  let image: string | null = null;
  if (rawImage) {
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    try { image = new URL(rawImage, resolvedUrl).toString(); } catch { image = null; }
  }
  const siteName = metaByKey(tags, 'og:site_name') || (() => {
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    try { return new URL(resolvedUrl).hostname.replace(/^www\./, ''); } catch { return null; }
  })();
  return {
    url: originalUrl,
    resolvedUrl: keptAddress(resolvedUrl, originalUrl),
    title: keptText(title, MAX_TITLE_CHARS),
    description: keptText(description, MAX_DESCRIPTION_CHARS),
    // A cut address opens nothing, so an image address over the limit is no image.
    image: image !== null && image.length <= MAX_URL_CHARS ? keptText(image, MAX_URL_CHARS) : null,
    siteName: keptText(siteName, MAX_SITE_NAME_CHARS),
  };
}

/** The address the fetch ended at, or the address asked for when a redirect made it longer than the limit. */
function keptAddress(resolvedUrl: string, originalUrl: string): string {
  return resolvedUrl.length <= MAX_URL_CHARS ? resolvedUrl : originalUrl;
}

/** Fetch + parse one URL's preview (the cached compute). Throws on a blocked/failed fetch. */
async function computePreview(rawUrl: string): Promise<Preview> {
  const resp = await safeFetch(rawUrl, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const ctype = (resp.headers.get('content-type') || '').toLowerCase();
  const resolvedUrl = resp.url || rawUrl;
  // A non-HTML target (a direct image/PDF/etc.) has no OG tags — return a bare, hostname-only preview so
  // the client can still show a minimal card (or skip it). Don't slurp the (possibly huge) body.
  if (!ctype.includes('text/html') && !ctype.includes('application/xhtml')) {
    try { await resp.body?.cancel(); } catch (err) { logger.warn('ctype: noop', { error: String(err) }); }
    let siteName: string | null = null;
    // eslint-disable-next-line aimeat/no-silent-catch -- noop
    try { siteName = new URL(resolvedUrl).hostname.replace(/^www\./, ''); } catch { /* noop */ }
    return { url: rawUrl, resolvedUrl: keptAddress(resolvedUrl, rawUrl), title: null, description: null, image: null, siteName };
  }
  const buf = await readBodyPrefix(resp, MAX_HTML_BYTES);
  return parseMeta(buf.toString('utf8'), rawUrl, resolvedUrl);
}

export function unfurlRouter(config: AimeatConfig): Router {
  const router = Router();

  // GET /v1/unfurl?url= — OpenGraph/Twitter-card metadata for a pasted link (auth'd, SSRF-safe, cached).
  router.get('/v1/unfurl', requireAuth(), async (req, res) => {
    const raw = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json(error(config.nodeId, 'INVALID_URL', 'An http(s) `url` query parameter is required.'));
      return;
    }
    if (raw.length > MAX_URL_CHARS) {
      res.status(400).json(error(config.nodeId, 'INVALID_URL', `The \`url\` is ${raw.length} characters long. A preview is made of an address of at most ${MAX_URL_CHARS} characters.`));
      return;
    }
    try {
      const preview = await cached(`unfurl:${raw}`, UNFURL_TTL_MS, () => computePreview(raw));
      res.json(success(config.nodeId, preview));
    } catch (e) {
      // A blocked (SSRF) or failed fetch is a client-supplied-URL problem, not a server fault.
      res.status(422).json(error(config.nodeId, 'UNFURL_FAILED', (e as Error).message || 'Could not fetch the link.'));
    }
  });

  // GET /v1/unfurl/image?url= — proxy a preview image same-origin (the SPA CSP forbids remote img hosts).
  router.get('/v1/unfurl/image', requireAuth(), async (req, res) => {
    const raw = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json(error(config.nodeId, 'INVALID_URL', 'An http(s) `url` query parameter is required.'));
      return;
    }
    try {
      const resp = await safeFetch(raw, {
        headers: { 'User-Agent': UA, Accept: 'image/*' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      if (!ctype.startsWith('image/')) {
        try { await resp.body?.cancel(); } catch (err) { logger.warn('ctype: noop', { error: String(err) }); }
        res.status(415).json(error(config.nodeId, 'NOT_AN_IMAGE', 'The URL did not resolve to an image.'));
        return;
      }
      // A cut image is a broken image: over the ceiling it is refused, not served in part.
      const buf = await readBodyCapped(resp, MAX_IMAGE_BYTES);
      if (!buf) {
        res.status(413).json(error(config.nodeId, 'IMAGE_TOO_LARGE', 'The preview image is larger than this node serves.'));
        return;
      }
      res.setHeader('Content-Type', ctype.split(';')[0]);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch (e) {
      res.status(422).json(error(config.nodeId, 'UNFURL_FAILED', (e as Error).message || 'Could not fetch the image.'));
    }
  });

  return router;
}
