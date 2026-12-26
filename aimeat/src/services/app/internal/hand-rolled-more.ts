/**
 * @file src/services/app/internal/hand-rolled-more.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Seven more things a page does by hand that a library of this node, or the node itself,
 *   already does, for the publish check in services/app/hand-rolled.ts. Measured on 283 public apps on
 *   2026-12-19; each count below is from that day:
 *
 *   - a file export or import of its own (48 built a download by hand, 28 read a file in): aimeat-datafile;
 *   - a record read and saved back with no version check, so a second device overwrites the first:
 *     set with expectedVersion, or patch with ifVersion (114 of the 133 apps that save with
 *     AIMEAT.data.set never pass a version; the rule names only the ones that read the same key they
 *     save, because a blind save is the last writer winning, which the build specification teaches
 *     and which is right);
 *   - dates written by hand (97 apps, 10 with the language fixed in the code): AIMEAT.fmt;
 *   - a word list of its own in two languages (80 apps, 71 with the kit loaded): the kit's i18n, or
 *     AIMEAT.i18n;
 *   - a toast of its own while the kit is loaded (38 apps): the kit's toast;
 *   - code from an outside address the node serves itself (22 apps), and fonts from Google (13), which
 *     give every visitor's address to Google;
 *   - a feedback field of its own that does not reach the owner through the node (13 apps).
 *
 *   THREE OF THESE FIRE ON A PAGE THAT LOADS THE LIBRARY. The rules in hand-rolled.ts stay quiet when
 *   the page loads the library, because the job is the library's. A versionless rewrite, a word list
 *   beside the kit and a toast beside the kit are the opposite case: the library is on the page and
 *   its own call is not used. So these are quiet when the CALL is used, and the Libraries page counts
 *   such a page beside the library as one that does the job by hand.
 *
 *   EVERY PATTERN IS LINEAR. A page is someone's upload, read on every publish: each pattern is either
 *   anchored on a literal with bounded classes, or a scan by indexOf (hand-rolled.ts has the history of
 *   three that were not).
 * @structure OUTSIDE_PACKAGES · moreFindings(page) · outsideFindings(html) · servedHere(address) ·
 *   wordListPair(code) · readThenSet(code)
 * @usage const said = moreFindings({ html, code, bare, loaded, byHand });
 * @version-history
 *   v1.3.0 — 2026-12-20 — A picked picture made smaller in code points to aimeat-picture, and routing
 *     of its own beside the kit to the kit's router; both are counted on the Libraries page.
 *   v1.2.0 — 2026-12-20 — Dates point to AIMEAT.fmt with nothing to install, and record ids made with
 *     Math.random point to AIMEAT.id(): both are on every page now (_core/namespace.js), so neither
 *     finding is counted under a library on the Libraries page.
 *   v1.1.0 — 2026-12-20 — servedHere(address): the addresses outsideFindings names, so the artifact
 *     lint's general cdn-libs-blocked hint stays quiet for them and a page gets one warning each.
 *   v1.0.1 — 2026-12-20 — The version rule names a record read and saved back (readThenSet), not every
 *     save: a correct app of the publish gate suite saves a count blind, which the build specification
 *     teaches, and was named. On the 283 public apps the rule fell from 121 apps to 22.
 *   v1.0.0 — 2026-12-20 — Initial (wish-julkaisutarkistukseen-kuusi-s-nt-versioton-tallennus-p-iv-m-,
 *     wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */

/** What moreFindings reads of one page, as hand-rolled.ts has already prepared it. */
export interface PageText {
  /** The whole page, string literals and tags included. */
  html: string;
  /** The inline scripts with comments taken out, string literals kept. */
  code: string;
  /** The same with every string literal blanked, so a word in a label is not a call. */
  bare: string;
  /** Whether the page loads a library by its id (an SDK library or a cortex pack). */
  loaded: (lib: string) => boolean;
  /** Collects the library each finding names, for the Libraries page. */
  byHand?: Set<string>;
}

/**
 * An outside package the node serves at its own address: the test on the package path (after the
 * host), the pack it belongs to, the address here and the version here.
 */
export const OUTSIDE_PACKAGES: Array<{ test: RegExp; pack: string; path: string; here: string }> = [
  { test: /^\/(?:npm\/|ajax\/libs\/)?daisyui\b/i, pack: 'styling', path: '/lib/daisyui@5.css', here: 'daisyUI 5' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:@tailwindcss\/browser|tailwindcss)\b/i, pack: 'styling', path: '/lib/tailwindcss@4.js', here: 'Tailwind 4' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?chart\.js\b/i, pack: 'chartjs', path: '/lib/chartjs@4.js', here: 'Chart.js 4' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?leaflet\b/i, pack: 'leaflet', path: '/lib/leaflet@1/leaflet.js', here: 'Leaflet 1' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?d3\b/i, pack: 'd3', path: '/lib/d3@7.min.js', here: 'D3 7' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?mermaid\b/i, pack: 'mermaid', path: '/lib/mermaid@12/mermaid.min.js', here: 'Mermaid 12' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?katex\b/i, pack: 'katex', path: '/lib/katex@0/katex.min.js', here: 'KaTeX 0.19' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:pdfjs-dist|pdf\.js)\b/i, pack: 'pdfjs', path: '/lib/pdfjs@6/pdf.min.mjs', here: 'PDF.js 6' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?hls\.js\b/i, pack: 'hls', path: '/lib/hls@1/hls.min.js', here: 'hls.js 1' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?phaser\b/i, pack: 'phaser4', path: '/lib/phaser@4.min.js', here: 'Phaser 4' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?pixi(?:\.js)?\b/i, pack: 'pixi', path: '/lib/pixi@8.min.js', here: 'PixiJS 8' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?p5\b/i, pack: 'p5v2', path: '/lib/p5@2.min.js', here: 'p5.js 2' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:animejs|anime)\b/i, pack: 'anime', path: '/lib/anime@5.min.js', here: 'anime.js 5' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:motion|framer-motion)\b/i, pack: 'motion', path: '/lib/motion@15.min.js', here: 'Motion 15' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:lenis|@studio-freight\/lenis)\b/i, pack: 'lenis', path: '/lib/lenis@1.min.js', here: 'Lenis 1' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?three\b/i, pack: 'three-world', path: '/lib/three-world@1.min.js', here: 'three.js r185 with OrbitControls, Sky and RGBELoader' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:marked|markdown-it|showdown)\b/i, pack: 'aimeat-markdown', path: '/v1/libs/aimeat-markdown.js', here: 'aimeat-markdown, sanitized' },
  { test: /^\/(?:npm\/|ajax\/libs\/)?(?:@codemirror|codemirror)\b/i, pack: 'aimeat-editor', path: '/v1/libs/aimeat-editor.js', here: 'aimeat-editor (CodeMirror 6)' },
];

/** The content delivery hosts an app loads packages from; a script of the node's own host is never one. */
const CDN_URL = /https?:\/\/(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.skypack\.dev|ga\.jspm\.io|cdn\.tailwindcss\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)(\/[^\s"'`<>)]{0,300})?/gi;

/** How many outside addresses one finding names before it says how many more there are. */
const OUTSIDE_SHOWN = 3;

/** One CDN address in full, for servedHere: the host and the path, anchored. */
const ONE_CDN_URL = /^https?:\/\/(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.skypack\.dev|ga\.jspm\.io|cdn\.tailwindcss\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)(\/[^\s"'`<>)]{0,300})?/i;

/**
 * Whether outsideFindings names this one address with the node's own copy: a package the node serves
 * from a CDN host, or a Google font. The artifact lint's general CDN hint stays quiet for such an
 * address, so a page gets one warning for it, the one that says what to load instead.
 */
export function servedHere(address: string): boolean {
  const m = ONE_CDN_URL.exec(address.startsWith('//') ? `https:${address}` : address);
  if (!m) return false;
  const host = m[1].toLowerCase();
  if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com' || host === 'cdn.tailwindcss.com') return true;
  const path = m[2] ?? '';
  return OUTSIDE_PACKAGES.some(p => p.test.test(path));
}

/**
 * Code and fonts the page takes from an outside address that the node serves itself. Each address is
 * named once with what it is here; the packs go to `byHand`.
 */
export function outsideFindings(html: string, byHand?: Set<string>): string[] {
  const said: string[] = [];
  const named = new Set<string>();
  let fonts = false;
  for (const m of html.matchAll(CDN_URL)) {
    const host = m[1].toLowerCase();
    const path = m[2] ?? '';
    if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com') { fonts = true; continue; }
    // The play script of Tailwind 3 has a host of its own and no package in its path.
    const hit = host === 'cdn.tailwindcss.com'
      ? OUTSIDE_PACKAGES.find(p => p.path === '/lib/tailwindcss@4.js')
      : OUTSIDE_PACKAGES.find(p => p.test.test(path));
    if (!hit || named.has(hit.path)) continue;
    named.add(hit.path);
    byHand?.add(hit.pack);
    said.push(`\`${host}${path.slice(0, 60)}\` is \`${hit.path}\` here (${hit.here})`);
  }
  const out: string[] = [];
  if (said.length) {
    const more = said.length > OUTSIDE_SHOWN ? `, and ${said.length - OUTSIDE_SHOWN} more` : '';
    out.push('code from an outside address that this node serves itself: ' + said.slice(0, OUTSIDE_SHOWN).join('; ') + more
      + '. The node\'s copy is the version its guides are written for, the visitor\'s address goes to no other host, and the page keeps working when that host does not answer');
  }
  if (fonts) {
    byHand?.add('fonts');
    out.push('fonts from Google (`fonts.googleapis.com`), which gives every visitor\'s address to Google: this node serves 33 families in `/lib/aimeat-fonts.css` (Inter, DM Sans, Space Grotesk, IBM Plex Sans, Source Serif 4, JetBrains Mono and others) and Baloo 2 and Bangers in `/lib/fonts.css`; for another family, the system font stack');
  }
  return out;
}

/** A key of a word list: a language code, quoted or not, opening an object. */
const LANG_KEY = /(?:^|[\s{,])["']?(fi|en|es|sv|de)["']?\s*:\s*\{/g;
/** How near two language keys stand to be one word list. */
const PAIR_REACH = 2000;

/**
 * Whether the code holds a word list in two languages: two different language keys opening an
 * object within PAIR_REACH characters. One pass over the keys, each compared with the one before.
 */
export function wordListPair(code: string): boolean {
  let prev: { lang: string; at: number } | null = null;
  for (const m of code.matchAll(LANG_KEY)) {
    const at = m.index ?? 0;
    if (prev && prev.lang !== m[1] && at - prev.at <= PAIR_REACH) return true;
    prev = { lang: m[1], at };
  }
  return false;
}

/**
 * A save or a read of a record by a key written in the code: the key (or its written part), and for
 * a save the start of the value it writes. Each is anchored on the call and reads bounded runs.
 */
const DATA_SET = /\bAIMEAT\s*\.\s*data\s*\.\s*set\s*\(\s*(["'`])([^"'`\n]{1,200})\1[^,()\n]{0,80},\s*([^\n]{0,200})/g;
const DATA_GET = /\bAIMEAT\s*\.\s*data\s*\.\s*(?:get|getEntry)\s*\(\s*(["'`])([^"'`\n]{1,200})\1/g;
/** A value written fresh, not one read and changed: a literal, or an object literal with no spread. */
const FRESH_VALUE = /^(?:["'`\d-]|true\b|false\b|null\b|\{(?![^}\n]{0,200}\.\.\.))/;

/**
 * The first key the code both reads and saves back with AIMEAT.data, or null. That is the lost
 * update: a page reads a record, changes it and writes it back, while another device did the same.
 * A save of a value written fresh (a literal, or an object literal with no spread: a setting, a
 * timestamp) is the last writer winning, which is right, and is not named; neither is a save of a
 * key the page never reads. A key built in code counts by its written part (`"todo.items." + id` is
 * `todo.items.`).
 */
export function readThenSet(code: string): string | null {
  const read = new Set<string>();
  for (const m of code.matchAll(DATA_GET)) read.add(m[2]);
  if (!read.size) return null;
  for (const m of code.matchAll(DATA_SET)) if (read.has(m[2]) && !FRESH_VALUE.test(m[3])) return m[2];
  return null;
}

/** The tags of a page that can name a feedback field, read one tag at a time. */
const FIELD_TAGS = /<(textarea|input|form|dialog|section|div|button)\b[^>]{0,400}>/gi;

/** A feedback field of the page's own: a feedback-named text field, or a feedback-named box with a text area on the page. */
function ownFeedbackField(html: string): boolean {
  const hasTextarea = /<textarea\b/i.test(html) || /createElement\s*\(\s*["']textarea["']/.test(html);
  for (const m of html.matchAll(FIELD_TAGS)) {
    const tag = m[0].toLowerCase();
    if (!tag.includes('feedback') && !tag.includes('palaute')) continue;
    if (m[1].toLowerCase() === 'textarea' || m[1].toLowerCase() === 'input') return true;
    if (hasTextarea) return true;
  }
  return false;
}

/**
 * The findings of one page, as sentences hand-rolled.ts lists in its one warning. `byHand` collects
 * the library each finding names, for the Libraries page; the feedback finding names the node's own
 * channel, which is no library, and is not counted there.
 */
export function moreFindings(page: PageText): string[] {
  const { html, code, bare, loaded, byHand } = page;
  const found: string[] = [];

  // A file export or import of its own.
  const exports = /\bcreateObjectURL\s*\(/.test(bare)
    && /\.download\s*=|setAttribute\s*\(\s*["']download["']|\bdownload\s*=\s*["']/.test(code)
    && /text\/csv|application\/json|\.csv["'`]|\.json["'`]/i.test(code);
  const imports = (/\bnew\s+FileReader\s*\(/.test(bare) || /\.files\s*\[\s*0\s*\]\s*\.\s*text\s*\(/.test(bare))
    && (/\bJSON\s*\.\s*parse\s*\(/.test(bare) || /text\/csv|\.csv\b/i.test(code));
  if (!loaded('aimeat-datafile') && (exports || (imports && !loaded('aimeat-datapackage')))) {
    byHand?.add('aimeat-datafile');
    found.push('a file export or import of its own (a JSON or CSV download built from a Blob, or a file read with FileReader): `aimeat-datafile` writes a CSV that Excel opens right (a byte-order mark, the separator of the person\'s region, formula-safe text) and a JSON backup the app reads back, and reads a file in with every problem named per row and a preview before anything is saved');
  }

  // A picture the person picked, made smaller in code: drawn to a canvas and encoded again. Measured
  // 2026-12-19: 40 of 283 apps, 15 of them storing it after.
  const pickedFile = /<input\b[^>]{0,200}type\s*=\s*["']file["']/i.test(html) || /\bnew\s+FileReader\s*\(|\.files\s*\[|\bcreateImageBitmap\s*\(/.test(bare);
  if (!loaded('aimeat-picture') && pickedFile && /\.drawImage\s*\(/.test(bare) && /\.(?:toBlob|toDataURL)\s*\(/.test(bare)) {
    byHand?.add('aimeat-picture');
    found.push('a picture the person picked, made smaller in code (drawn to a canvas and encoded again): `aimeat-picture` does it with `AIMEAT.picture.take({ camera: true })`, stands a phone photo upright, drops the location data in the file and stores it, answering its address');
  }

  // Routing of its own beside the kit. Measured 2026-12-19: 41 apps, 30 of them with the kit loaded.
  if (loaded('aimeat-atelier') && /\baddEventListener\s*\(\s*["'](?:hashchange|popstate)["']|\bonhashchange\s*=|\bonpopstate\s*=|\bhistory\s*\.\s*pushState\s*\(/.test(code)
    && !/\.\s*router\s*\(/.test(bare)) {
    byHand?.add('aimeat-atelier');
    found.push('routing of its own (`hashchange`, `popstate` or `pushState`) while the kit is loaded: `AIMEAT.atelier.router({ routes, target })` gives each view an address, so a link opens it, a reload stays on it and the back button works');
  }

  // A record read, changed and saved back with no version check.
  // The keys are read from the code with its strings; the call itself must be code, not a label.
  const rewritten = /\bAIMEAT\s*\.\s*data\s*\.\s*set\s*\(/.test(bare) ? readThenSet(code) : null;
  if (rewritten && !/\b(?:expectedVersion|ifVersion)\b/.test(bare) && !/\bdata\s*\.\s*(?:update|patch)\s*\(/.test(bare)) {
    byHand?.add('aimeat-data');
    found.push(`a record is read and saved back with \`AIMEAT.data.set\` and no version check (\`${rewritten}\`), so a second device or tab overwrites what the first saved: read it with \`AIMEAT.data.getEntry(key)\` and save with \`set(key, value, { expectedVersion: entry.version })\`, or change some fields with \`patch(key, fields, { ifVersion })\`; the node then refuses a save over a newer version, and the page reads again and asks`);
  }

  // Dates written by hand. AIMEAT.fmt is on every page an AIMEAT library loads (_core/namespace.js),
  // so the finding names no library to load and is not counted on the Libraries page.
  if (/\.toLocale(?:Date|Time)String\s*\(|\bIntl\s*\.\s*DateTimeFormat\b/.test(bare)
    && !/\bfmt\s*\.\s*(?:date|time|dateTime|relative|calendar)\s*\(/.test(bare)) {
    const fixed = /\.toLocale(?:Date|Time)?String\s*\(\s*["']([a-z]{2}(?:-[A-Z]{2})?)["']|DateTimeFormat\s*\(\s*["']([a-z]{2}(?:-[A-Z]{2})?)["']/.exec(code);
    const tag = fixed ? (fixed[1] ?? fixed[2]) : '';
    found.push('dates written by hand (`toLocaleDateString`, `Intl.DateTimeFormat`)'
      + (tag ? `, with the format fixed to \`'${tag}'\` in the code, so a reader in another region reads it wrong` : '')
      + ': `AIMEAT.fmt.date(value)`, `fmt.dateTime(value)` and `fmt.calendar(day)` write it in the reader\'s own region and time zone, read from their profile, and every AIMEAT library puts `AIMEAT.fmt` on the page');
  }

  // Record ids made with Math.random. AIMEAT.id() is on every page too, so nothing is counted.
  if (/\bMath\s*\.\s*random\s*\(\s*\)\s*\.\s*toString\s*\(\s*36\s*\)/.test(bare)
    && !/\bcrypto\s*\.\s*randomUUID\s*\(|\bAIMEAT\s*\.\s*id\s*\(/.test(bare)) {
    found.push('record ids made with `Math.random().toString(36)`, which two devices can repeat and which sort in no order: `AIMEAT.id()` gives a unique id that sorts by when it was made, and every AIMEAT library puts it on the page');
  }

  // A word list of its own in two languages.
  if (!/\bi18n\s*\.\s*(?:use|init|add)\s*\(/.test(bare) && !/\bAIMEAT\s*\.\s*i18n\b/.test(bare) && !loaded('aimeat-i18n') && wordListPair(code)) {
    if (loaded('aimeat-atelier')) {
      byHand?.add('aimeat-atelier');
      found.push('a word list of its own in two languages while the kit is loaded: `AIMEAT.atelier.i18n.use({ en: {…}, fi: {…} }, { kit: false })` and `i18n.t(key)` follow the platform language, and `i18n.onChange(repaint)` redraws on the switch');
    } else {
      byHand?.add('aimeat-i18n');
      found.push('a word list of its own in two languages: `AIMEAT.i18n.init({ translations: { en: {…}, fi: {…} } })` and `AIMEAT.i18n.t(key)` (cortex `aimeat-i18n`) follow the platform language and the language switch of the sign-in bar');
    }
  }

  // A toast of its own while a kit with a toast is loaded.
  const ownToast = /\bfunction\s+(?:show)?[Tt]oast\s*\(|\b(?:const|let|var)\s+(?:show)?[Tt]oast\s*=/.test(bare) && !/\.\s*toast\s*\(/.test(bare);
  if (ownToast && loaded('aimeat-atelier')) {
    byHand?.add('aimeat-atelier');
    found.push('a toast of its own while the kit is loaded: `AIMEAT.atelier.toast({ title, sub, tone })` wears the look, enters and leaves with the kit\'s motion and is read out by a screen reader');
  } else if (ownToast && loaded('aimeat-game')) {
    byHand?.add('aimeat-game');
    found.push('a toast of its own while the game kit is loaded: `AIMEAT.game.toast(message, kind)` is the game kit\'s, in the game\'s look');
  }

  // Code and fonts from an outside address the node serves itself.
  found.push(...outsideFindings(html, byHand));

  // A feedback field of its own that does not reach the owner through the node.
  const reachesNode = /\/v1\/apps\/[^"'`\s]{1,200}\/feedback|\/v1\/feedback\//.test(html)
    || /\bfeedbackForm\s*\(|\bintake\s*\.\s*submit\s*\(/.test(bare) || loaded('aimeat-intake');
  if (!reachesNode && ownFeedbackField(html)) {
    found.push('a feedback field of its own that does not reach you through the node: turn on the app\'s feedback channel (App Catalog, Feedback, or `aimeat_app_manage` action `marks` with `feedback: "hidden"` to keep your own button) and point the button at `/v1/feedback/<owner>/<file>`; the feedback then reaches you as a message with the version and the view the person saw, and you answer it there');
  }
  return found;
}
