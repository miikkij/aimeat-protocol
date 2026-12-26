/**
 * @file app-head-meta.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Fills in the `<head>` metadata a published app is missing, and one `<h1>` when it
 *   has none, derived from the app record and its tool manifest.
 *
 *   Measured on a live app origin: lang 0, canonical 0, description 0, og:title 0, og:description 0,
 *   JSON-LD 0, h1 0. Seven of seven absent — worse than any page on the main site, and true of
 *   every app, because an app is a single HTML file its author wrote and most authors do not write
 *   meta tags. That cannot be fixed by telling them to: every app already published would stay
 *   broken, and so would the next one. Every published app gets an origin automatically, so the
 *   only thing that scales is deriving it here, once, for all of them.
 *
 *   Two rules make it safe to run on somebody else's document:
 *
 *   1. **Never overwrite what the app declares.** A tag the author wrote wins. This fills gaps; it
 *      does not take the author's page away from them.
 *   2. **No heading is injected.** A hidden h1 would satisfy a checker that counts elements and
 *      help nobody — hidden content is not in the accessibility tree — and a visible one would
 *      change how somebody else's app looks. The app's own heading, or none, is the honest answer.
 *
 *   The JSON-LD is a SoftwareApplication, and its `offers` come from the app's priced tools — the
 *   one piece here that is not about a checker: a machine-readable price on a machine-readable
 *   capability is what an agent shopping for one actually reads.
 *
 * @structure
 *   - AppHeadSpec — what the serving route knows
 *   - applyAppHeadMeta(text, spec) — pure string transform over the document's head
 * @usage
 *   text = applyAppHeadMeta(text, { owner, filename, appName, description, origin, baseUrl, tools });
 * @version-history
 *   v1.5.3 — 2026-12-26 — A page whose only `</head>` is text (in a script, a comment or a value) gets its
 *     tags as a page without a head does; it got none (security review portion 77).
 *   v1.5.2 — 2026-12-26 — An app's own legal link and its description tag are found in one pass, the
 *     origin is escaped like every other value, and a `$` in the owner's search description is written
 *     as it is (security review portion 77, F-aeec5abd20, F-613ea08f37, F-beee2ca2a7).
 *   v1.5.1 — 2026-12-16 — The tags go before the first `</head>` outside raw text and comments
 *     (injectBeforeHeadClose), never into a head script's string, and a `$` in an app's own text is
 *     no longer read as a replacement pattern.
 *   v1.5.0 — 2026-11-15 — The manifest link carries crossorigin="use-credentials". A browser fetches
 *     a manifest without cookies unless the link says so, and an app that needs a sign-in, a code or a
 *     pacing amount answers its manifest only with the access grant cookie, so no browser offered to
 *     install one (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
 *   v1.4.3 — 2026-10-11 — The JSON-LD lists only money-priced tools as Offers; a morsel-priced tool
 *     had been published as priceCurrency "MORSEL", a currency that does not exist (ruling D4).
 *   v1.4.2 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v1.4.1 — 2026-08-31 — The three places that located a tag in the author's document by regex
 *     (`<meta name="robots">`, `<title>`, `<html>`) do it by index instead. Each of those patterns
 *     rescanned forward from every occurrence of its own prefix, so a document made of repeated
 *     `<title>` or `<html` cost quadratic time on a serving thread (CodeQL js/polynomial-redos,
 *     alerts 1581 to 1584). Same tags found, same bytes written.
 *   v1.4.0 — 2026-08-29 — `installChip: false` leaves the install-chip script out (the owner's switch);
 *     `author` (the declared reviewer) becomes the JSON-LD author and editor; `legal` writes the
 *     app's own legal pages as <link rel="terms-of-service" | "privacy-policy" | "help">.
 *   v1.3.0 — 2026-08-16 — The app is installable from its own origin: a manifest link, a
 *     theme-color, an apple-touch-icon and the install-chip script join the gap-fill set (the
 *     manifest itself is served by subdomains.ts; the chip shows the suggestion the browser never
 *     makes). Same rule as every other tag here: the author's own declaration wins.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 5 step 0a: takes and returns a string, so the single
 *     serve-time-marks pass (services/app-serve-marks.ts) decodes the document once instead of four
 *     times. Head-gap detection still runs against the text WITH the body marks already in it, which
 *     is load-bearing: a JSON-LD block added by the AI-disclosure marks legitimately suppresses the
 *     SoftwareApplication one here, and that was the behaviour before the consolidation too.
 *   v1.1.0 — 2026-07-28 — Works on a document with no <head> (or no <html>) — the common shape for
 *     a single-file app, and the one the first version silently skipped, so it did nothing at all
 *     for exactly the apps that needed it. Heading injection dropped, see rule 2 (phase 12b)
 *   v1.0.0 — 2026-07-28 — Initial (agent-readability phase 12)
 */

import { asciiLower } from './html-blocks.js';
import { findPageTag, injectBeforeHeadClose } from './html-inject.js';
import { escapeHtml } from './html-escape.js';
import { tagAttributes } from './html-tag-scan.js';

export interface AppPricedTool {
  name: string;
  description?: string | null;
  /** Price in morsels, when the tool is priced in them. */
  morsels?: number | null;
  /** Money price in micro-units (6 decimals) plus its currency, when priced in money. */
  amount?: number | null;
  currency?: string | null;
}

export interface AppHeadSpec {
  /** Bare owner name. */
  owner: string;
  /** App id — a filename WITH its extension. */
  filename: string;
  appName?: string | null;
  description?: string | null;
  /** The app's own origin, e.g. `https://nuotta.apps.aimeat.io` (no trailing slash). */
  origin: string;
  /** The node's apex base URL. */
  baseUrl: string;
  /** Priced tools from the app's manifest, for the JSON-LD offers. */
  tools?: AppPricedTool[];
  /** ISO date the app version was published, for `dateModified`. */
  updatedAt?: string | null;
  /** CSP nonce attribute for the JSON-LD script tag, or ''. */
  nonceAttr?: string;
  /**
   * Whether a search engine should index this app (services/app/seo.ts). False stamps a robots
   * meta and skips the descriptive tags: an app nobody asked to have found does not need keywords.
   * Defaults to false, so a caller that has not thought about it does not accidentally opt an
   * owner's app in.
   */
  indexable?: boolean;
  /** Keywords, from the owner's override or the app's own tags. Only used when indexable. */
  keywords?: string[];
  /** Absolute URL of the social image (the app's own screenshot, usually). */
  image?: string;
  /**
   * True when this app has an icon IMAGE of its own, so the home-screen icon can be the app's face.
   *
   * iOS reads the installed icon from `apple-touch-icon` and ignores SVG there, and the per-app icon
   * this node holds is an emoji character rather than a picture. So every published app installed on
   * an iPhone wore the apex heart, whoever made it. An author who uploads an icon gets their own;
   * one who has not still gets the heart, which is what the emoji could never be turned into without
   * a font pipeline in the node.
   */
  hasIconImage?: boolean;
  /** BCP-47 tag the app declares for itself. Empty leaves the document's own `lang` alone. */
  lang?: string;
  /** Lifetime opens, for the JSON-LD interaction count. */
  downloads?: number;
  /**
   * The owner's EXPLICIT search title and description, from the app's Search section — set only
   * when they typed one. These are the two fields allowed to replace what the app already carries,
   * because they are the same author saying so deliberately rather than the node guessing. Absent
   * or empty, the app's own tags stand.
   */
  seoTitle?: string;
  seoDescription?: string;
  /**
   * Whether to load the browser install chip. The owner's switch (manifest.marks.install);
   * absent means on, which is what every app got before the switch existed.
   */
  installChip?: boolean;
  /**
   * The natural person who reviewed this app and answers for it (manifest.authorship). Becomes
   * the JSON-LD `author` and `editor`; absent, the account name stays the author as before.
   */
  author?: string;
  /**
   * The app's own legal pages (services/app/legal.ts), as `<link rel>` tags where a registered
   * relation exists (terms-of-service, privacy-policy, help) so a store, a crawler or an agent
   * finds them without reading the page.
   */
  legal?: Array<{ rel?: string; href: string; title: string }>;
}

const esc = escapeHtml;

const has = (html: string, re: RegExp) => re.test(html);

/**
 * Where the first tag opening with this exact literal starts and ends. An index scan, because
 * `/<meta name="robots"[^>]*>/i` restarts its forward scan at every occurrence of the prefix, and
 * the document is a file somebody uploaded (CodeQL js/polynomial-redos 1581/1582).
 */
function findLiteralTag(doc: string, opening: string): { start: number; end: number } | null {
  const at = asciiLower(doc).indexOf(opening.toLowerCase());
  if (at < 0) return null;
  const gt = doc.indexOf('>', at);
  return gt < 0 ? null : { start: at, end: gt + 1 };
}

/** The `<title>…</title>` span, by index. Same reason: `[\s\S]*?` rescans from every `<title>`. */
function findTitleSpan(doc: string): { start: number; end: number } | null {
  const lower = asciiLower(doc);
  const open = lower.indexOf('<title>');
  if (open < 0) return null;
  const close = lower.indexOf('</title>', open + 7);
  return close < 0 ? null : { start: open, end: close + 8 };
}

/**
 * The first `<meta name="description" content="…">` span, what
 * `/<meta name="description" content="[^"]*"\s*\/?>/i` matched, by index: the pattern read to the end
 * of the document from every opening whose value had no closing quote.
 */
function findDescriptionTag(doc: string): { start: number; end: number } | null {
  const opening = '<meta name="description" content="';
  const lower = asciiLower(doc);
  const tagEnd = /\s*\/?>/y;
  for (let at = lower.indexOf(opening); at >= 0; at = lower.indexOf(opening, at + opening.length)) {
    const quote = doc.indexOf('"', at + opening.length);
    if (quote < 0) return null;
    tagEnd.lastIndex = quote + 1;
    if (tagEnd.test(doc)) return { start: at, end: tagEnd.lastIndex };
  }
  return null;
}

/** Add the tags the document does not already carry. Returns the input unchanged if it is not a document. */
export function applyAppHeadMeta(text: string, spec: AppHeadSpec): string {
  // A single-file app is frequently a bare fragment. The one measured here opens with
  // `<meta charset>` and has no doctype, no <html> and no <head> at all, leaving the parser to
  // build them — and the first version of this function bailed out on the missing </head>, so it
  // did nothing whatsoever for exactly the documents that needed it most.
  const hasHtmlEl = /<html[\s>]/i.test(text);
  const hasHeadEl = /<\/head\s*>/i.test(text);
  if (!hasHtmlEl && !hasHeadEl && !/<\/body\s*>/i.test(text) && !/<\/html\s*>/i.test(text)) {
    return text;  // not an HTML document
  }

  const name = spec.appName?.trim() || spec.filename.replace(/\.[^.]+$/, '');
  const desc = spec.description?.trim()
    || `${name} — an application published on AIMEAT by ${spec.owner}.`;
  const origin = spec.origin.replace(/\/$/, '');
  const add: string[] = [];

  // Search visibility is the app owner's own decision and it is off until they make one. The
  // robots meta is added even though the serving route also sends X-Robots-Tag, because the two
  // reach different readers: the header travels with THIS response, the meta travels with the
  // document however it was obtained. Neither is redundant, and unlike every other tag here this
  // one OVERWRITES an author's own robots meta — an app author cannot opt their app into the
  // node's search index by writing a tag, because that is the operator's and the owner's decision
  // to make through the switch, not the document's.
  if (!spec.indexable) {
    const noindex = `<meta name="robots" content="noindex, nofollow">`;
    const own = findLiteralTag(text, '<meta name="robots"');
    if (own) text = text.slice(0, own.start) + noindex + text.slice(own.end);
    else add.push(noindex);
  }

  if (!has(text, /<meta name="description"/i)) {
    add.push(`<meta name="description" content="${esc(desc)}">`);
  }
  if (!has(text, /<meta property="og:title"/i)) {
    add.push(`<meta property="og:title" content="${esc(name)}">`);
  }

  // THE ONE PLACE THE AUTHOR'S OWN TAG IS REPLACED, and the exception proves the rule rather than
  // breaking it. Rule 1 protects an author from the NODE guessing at their metadata. An explicit
  // `seo.title` is not the node guessing: it is the same author, in the app's own Search section,
  // saying "use this in search results instead". Without this the field was a lie — it reached
  // og:title and nothing else, so a search engine kept reading the `<title>` the app shipped with,
  // and an owner who had followed advice to lengthen a short title saw no change at all.
  //
  // Only when they typed something. Left empty, the app's own title stands untouched.
  if (spec.seoTitle) {
    const own = findTitleSpan(text);
    if (own) text = text.slice(0, own.start) + `<title>${esc(spec.seoTitle)}</title>` + text.slice(own.end);
  }
  if (spec.seoDescription) {
    const own = findDescriptionTag(text);
    if (own) text = `${text.slice(0, own.start)}<meta name="description" content="${esc(spec.seoDescription)}">${text.slice(own.end)}`;
  }
  if (!has(text, /<meta property="og:description"/i)) {
    add.push(`<meta property="og:description" content="${esc(desc)}">`);
  }
  if (!has(text, /<meta property="og:url"/i)) {
    add.push(`<meta property="og:url" content="${esc(origin)}/">`);
  }
  if (!has(text, /<meta property="og:type"/i)) {
    add.push(`<meta property="og:type" content="website">`);
  }
  // The app's own picture. Every published app can have a screenshot and none of them had a social
  // card, while the image sat one unauthenticated route away — a shared app link unfurled as a bare
  // URL everywhere it was posted. Only when the app is search-visible: the query behind
  // `spec.image` is not worth spending on an app nobody asked to have found.
  if (spec.indexable && spec.image) {
    if (!has(text, /<meta property="og:image"/i)) {
      add.push(`<meta property="og:image" content="${esc(spec.image)}">`);
    }
    if (!has(text, /<meta name="twitter:card"/i)) {
      add.push(`<meta name="twitter:card" content="summary_large_image">`);
    }
    if (!has(text, /<meta name="twitter:image"/i)) {
      add.push(`<meta name="twitter:image" content="${esc(spec.image)}">`);
    }
  }
  if (spec.indexable && spec.keywords?.length && !has(text, /<meta name="keywords"/i)) {
    add.push(`<meta name="keywords" content="${esc(spec.keywords.join(', '))}">`);
  }
  if (!has(text, /<link rel="canonical"/i)) {
    // The app's OWN origin, never the apex. The app is the page here.
    add.push(`<link rel="canonical" href="${esc(origin)}/">`);
  }
  // Installable from its own origin: the manifest (served per-app by subdomains.ts) is what lets
  // a browser offer "install" for THIS app, with its own name and its own icon, without the
  // author writing a single tag. iOS reads the two tags after it instead of the manifest.
  // use-credentials: a browser fetches a manifest WITHOUT cookies by default, and an app that needs a
  // sign-in, a code or a pacing amount answers it only with its access grant cookie
  // (routes/subdomain-origin-docs.ts). Same origin, so a public app loses nothing by it.
  if (!has(text, /<link rel="manifest"/i)) {
    add.push(`<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">`);
  }
  if (!has(text, /<meta name="theme-color"/i)) {
    add.push(`<meta name="theme-color" content="#FAFAF8">`);
  }
  if (!has(text, /<link rel="apple-touch-icon"/i)) {
    // A PNG, because iOS ignores SVG here, and the per-app icon this node holds is an emoji
    // character rather than a picture. An author who has uploaded an icon image gets their own face
    // on the home screen, served from the app's own origin; one who has not gets the apex heart,
    // which is what the apps installed before this line could ever wear. Rasterizing the emoji
    // instead would need a font pipeline in the node, which is a bigger thing than a picture upload.
    add.push(spec.hasIconImage
      ? `<link rel="apple-touch-icon" href="${esc(origin)}/apple-touch-icon.png">`
      : `<link rel="apple-touch-icon" href="${spec.baseUrl.replace(/\/$/, '')}/icons/apple-touch-icon.png">`);
  }
  if (spec.installChip !== false && !has(text, /install-chip\.js/i)) {
    // The suggestion half of installability: when the browser hands over an install offer, this
    // shows a small "Install this app" pill above the aimeat.io badge — the browser itself never
    // proposes anything. Does nothing on browsers that make no offer.
    add.push(`<script src="/js/install-chip.js" defer></script>`);
  }
  if (!has(text, /<link rel="alternate" type="text\/markdown"/i)) {
    add.push(`<link rel="alternate" type="text/markdown" href="${esc(origin)}/?format=md">`);
  }
  // The app's own legal pages, for the relations the platform registry has a word for. An app
  // that already declares one keeps its own.
  // The link tags are read once: a `<link[^>]+rel=` pattern ran from every `<link` to the end of a
  // document that closed none, once per relation, on every serve.
  const ownLinks = spec.legal?.some((l) => l.rel) ? tagAttributes(text, 'link').map(asciiLower) : [];
  for (const l of spec.legal ?? []) {
    if (!l.rel) continue;
    const rel = `rel="${asciiLower(l.rel)}"`;
    if (ownLinks.some((attrs) => attrs.indexOf(rel, 1) > 0)) continue;
    add.push(`<link rel="${esc(l.rel)}" href="${esc(l.href)}" title="${esc(l.title)}">`);
  }
  if (!has(text, /application\/ld\+json/i)) {
    // A schema.org Offer is a money price. A tool priced only in morsels is not one: a morsel paces
    // writes and is not a currency (commerce/protocol-money.ts).
    const offers = (spec.tools ?? [])
      .filter((t) => (t.amount ?? 0) > 0 && !!t.currency)
      .map((t) => ({
        '@type': 'Offer',
        name: t.name,
        description: t.description ?? undefined,
        // Money prices are carried in micro-units; schema.org wants the human amount.
        price: ((t.amount as number) / 1_000_000).toFixed(2),
        priceCurrency: t.currency,
      }));
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name,
      description: desc,
      url: `${origin}/`,
      applicationCategory: 'WebApplication',
      operatingSystem: 'Any',
      // The declared reviewer (manifest.authorship) is the person who answers for this app, and
      // that is what `author` means to a reader of this vocabulary; without one, the account name.
      // `editor` is the same person, stated separately because a scanner reading bylines the way
      // the press is read (Luotain, 2026-08-29) looks for schema.org author AND editor.
      author: { '@type': 'Person', name: spec.author ?? spec.owner },
      ...(spec.author ? { editor: { '@type': 'Person', name: spec.author } } : {}),
      isPartOf: { '@type': 'WebSite', name: 'AIMEAT', url: `${spec.baseUrl.replace(/\/$/, '')}/` },
      dateModified: (spec.updatedAt ?? new Date().toISOString()).split('T')[0],
      ...(spec.image ? { image: spec.image } : {}),
      ...(spec.keywords?.length ? { keywords: spec.keywords.join(', ') } : {}),
      ...(spec.lang ? { inLanguage: spec.lang } : {}),
      // How many times this app has actually been opened. A real number rather than a rating: this
      // node counts opens and does not collect stars, and inventing an aggregateRating to win a
      // richer search result would be inventing the one thing here nobody measured.
      ...(spec.downloads
        ? {
            interactionStatistic: {
              '@type': 'InteractionCounter',
              interactionType: 'https://schema.org/DownloadAction',
              userInteractionCount: spec.downloads,
            },
          }
        : {}),
      ...(offers.length ? { offers } : {}),
    };
    // `<` as its JSON escape: a name that holds `</script>` stays inside this script.
    add.push(`<script type="application/ld+json"${spec.nonceAttr ?? ''}>${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
  }

  // The first </head> outside a script, a style and a comment, built with slices: a head script
  // that held the string '</head>' got the tags inside that string, and a `$&` or `$'` in an app's
  // own name or description was read by String.replace as a pattern (utils/html-inject.ts).
  let out = injectBeforeHeadClose(text, add.length ? `${add.join('\n')}\n` : '');
  if (out === null) {
    // No head element: open the document properly and let the parser close the head where it
    // always did — at the first flow content. The app's own <meta> and <title> stay in the head
    // exactly as before; the document simply now has a doctype, a lang and our tags.
    out = `<!DOCTYPE html>\n<html lang="en">\n<head>\n${add.join('\n')}\n${text}`;
  }

  // `lang` only when the author left it off — an app in Finnish must not be relabelled English.
  //
  // Which is what happened for a year, because the value here was the literal 'en'. Most app
  // authors omit the attribute, and this node's apps are substantially Finnish, so the tag was
  // asserting something plainly false to every search engine and screen reader that read it.
  // `spec.lang` carries what the app declares about ITSELF — its own `aimeat-locales` meta, or the
  // owner's override. 'en' is the last resort it always was, not the first answer.
  const htmlTag = hasHtmlEl ? findPageTag(out, 'html') : null;
  if (htmlTag && !/\slang\s*=/i.test(out.slice(htmlTag.start, htmlTag.end))) {
    const lang = esc(spec.lang?.trim() || 'en');
    // Straight after `<html`, which is where the old replace put it: `<html lang="fi">` for a bare
    // tag, `<html lang="fi" data-x>` for one that carries attributes.
    const afterName = htmlTag.start + 5;
    out = `${out.slice(0, afterName)} lang="${lang}"${out.slice(afterName)}`;
  }

  return out;
}
