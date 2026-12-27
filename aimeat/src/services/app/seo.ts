/**
 * @file src/services/app/seo.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ONE answer to "should a search engine index this app", and the derived metadata
 *   that answer unlocks.
 *
 *   Four surfaces ask the question and every one of them has to get the same answer: the
 *   sitemap index decides whether to list the app's host, the app origin's robots.txt decides
 *   between Allow and Disallow, the serving route decides whether to stamp X-Robots-Tag, and the
 *   head injection decides between a noindex meta and a full set of descriptive tags. Four places
 *   is exactly the shape that has already cost this project the same defect three times inside one
 *   MCP tool, so the rule here is narrow and absolute: nothing recomputes this, everything calls
 *   `appSeoIndexable`.
 *
 *   THE DEFAULT IS NO, and that is a decision rather than caution. Publishing an app makes it
 *   public and shareable by link immediately; being findable in a search engine is a separate,
 *   later choice its owner makes on purpose. Reach is not a side effect of pressing publish, and a
 *   node's domain reputation is not something every half-finished experiment gets to spend.
 *
 *   Three parties have a say, in this order. The EXISTING gate comes first, unchanged: a gated app
 *   was never eligible. Then the OPERATOR, who can block one app outright and who chooses via
 *   `apps.seo_mode` whether they are also the one who approves. Then the OWNER, whose switch is the
 *   whole decision in `owner` mode and a request in `review` mode.
 *
 * @structure
 *   - appSeoIndexable(app, config)     — the single decision
 *   - appSeoState(app, config)         — the same decision, as a reason an operator can read
 *   - appSeoMeta(app, opts)            — the descriptive metadata, derived or overridden
 *   - appDeclaredLocales(bytes)        — what the app says its own language is
 *   - appScreenshotUrl(storage, ...)   — its own picture, for the social card
 *   - parseOwnerSeoInput(input)        — what an owner may write, and what is stripped
 *   - applyOwnerSeoUpdate(...)         — validate, write, announce, and say what happened
 *   - ownerAppSeo(...)                 — the same, addressed by caller identity (the MCP door)
 *   - seoNote(state)                   — what to tell the owner about where they ended up
 * @usage
 *   if (!appSeoIndexable(app, config)) return disallowRobots();
 * @version-history
 *   2026-12-18 — appSeoState answers 'gated' for an app only signed-in people or one organism's members
 *     may open (appAccessOf), as for an access code or a pacing amount: its whole page needs a sign-in,
 *     so it stays out of the sitemap and IndexNow (security review portion 23, the owner's decision).
 *   2026-12-15 — ownerAppSeoStatus: the "named nothing, here is where it stands" answer of ownerAppSeo,
 *     moved out unchanged and taking the account, so GET /v1/apps/me/:filename/seo answers it for the
 *     owner in person as well as for an agent.
 *   2026-11-13 — resolveAppOwnerScope is imported from app-owner-scope.ts, where it lives, and not
 *     through the re-export in app-lifecycle.ts, which closed the cycle app-lifecycle → app-publish →
 *     app-seo → app-lifecycle (structure programme 2026-11, unit 4).
 *   v1.5.1 — 2026-11-07 — seoNote(state, announced): an app switched on that the node does not announce
 *     (seo.announce_apps off, or a thin page) is no longer told it was added to the sitemap.
 *   v1.5.0 — 2026-11-06 — Switching search on is refused below APP_OWN_WORDS_MIN words of the app's own
 *     text (thinPageRefusal), and appSeoListable asks the same floor, so an app already on is kept out
 *     of the sitemaps and IndexNow until its text is written. The seo answer carries own_words and
 *     own_words_min, and a note when the page is short (Jouni 2026-11-06, TARGET-093).
 *   v1.4.0 — 2026-11-06 — appOwnWords() and APP_OWN_WORDS_MIN: the words of the app's own text the
 *     server writes into its page, for the SEO status's list of thin pages (TARGET-093).
 *   v1.3.0 — 2026-11-06 — appOwnDescription() and appSeoListable(): an app with no description of its
 *     own is left out of the sitemaps and the IndexNow notices, and stays indexable at its address
 *     (TARGET-089 Y2).
 *   v1.2.0 — 2026-10-25 — On a node with signed-in content access, search visibility waits for an
 *     operator's approval in either mode (services/internet-opening/).
 *   v1.1.2 — 2026-10-11 — `gated` reads the app's pacing amount (`tollMorsels`); a morsel is pacing,
 *     not a price, and the owner's note no longer calls it one.
 *   v1.1.1 — 2026-09-11 — The notice goes through announceApp, which sends each host under its own
 *     key and stamps seo.announcedAt on the app.
 *   v1.1.0 — 2026-08-25 — applyOwnerSeoUpdate() and ownerAppSeo(): the WRITE, in one place, so the
 *     HTTP door and the MCP tool cannot drift on which fields are stripped, whether the update
 *     merges, what the owner is told, or when IndexNow hears about it. The MCP surface reaches
 *     storage through ownerAppSeo rather than directly, which is the rule that exists because
 *     writing a capability twice produced 315 measured differences between that surface and REST.
 *   v1.0.0 — 2026-08-25 — Initial. The gate it absorbs from sitemaps.ts is unchanged; everything
 *     after step 1 is new.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppSeo, AppSummaryRecord } from '../../storage/types/apps.js';
import { announceApp } from '../search-announce/indexnow.js';
import { resolveAppOwnerScope } from '../app-rights/owner-scope.js';
import { emitChange } from '../event-bus.js';
import { appToll } from '../app-record/pacing.js';
import { signedInOnly } from '../../config/visibility.js';
import { appAccessOf } from '../app-record/access-facts.js';

/**
 * Why an app is or is not search-visible, in terms an operator can act on. `appSeoIndexable` is the
 * boolean this collapses to; this exists because "not indexed" has five different causes and an
 * operator staring at a list needs to know which one they are looking at.
 */
export type AppSeoState =
  /** Gated: access-coded, taken first for its pacing amount, or opened only to signed-in people or one
   *  organism's members. Never eligible, and not the owner's switch to change. */
  | 'gated'
  /** Removed from every public surface by an operator. Search visibility is moot. */
  | 'hidden'
  /** An operator blocked THIS app's search visibility while leaving the app itself alone. */
  | 'blocked'
  /** The owner has not asked for it. The default state of every app. */
  | 'off'
  /** The owner asked and the operator has not answered yet (`apps.seo_mode = review`). */
  | 'pending'
  /** Search-visible. */
  | 'on';

/**
 * The state, with the reasons applied in the order that makes each one meaningful.
 *
 * The order is the point. `gated` before `blocked` because an operator should not be told an app
 * is blocked when it was never eligible; `blocked` before `off` because a blocked app whose owner
 * later switches their own toggle must still read as blocked rather than silently flipping to
 * pending; `pending` last because it only exists in one mode.
 */
export function appSeoState(app: AppSummaryRecord, config: AimeatConfig): AppSeoState {
  // Step 1, unchanged from the gate this replaces (routes/sitemaps.ts). A GATED app publishes no
  // agent-facing documents of its own: its origin answers with the NODE's llms.txt and card, which
  // e2e-app-origin asserts. Advertising its sitemap would send a crawler to a host that refuses to
  // describe the thing we just advertised.
  // An app only signed-in people or one organism's members may open needs a sign-in for its whole
  // page, so a crawler reads none of it: gated as well (security review portion 23).
  if (app.accessCode || appToll(app.manifest) > 0 || appAccessOf(app) !== 'anyone') return 'gated';
  if (app.parked || app.operatorHidden) return 'hidden';
  if (app.operatorSeoBlocked) return 'blocked';

  const seo = app.manifest?.seo;
  if (seo?.index !== true) return 'off';
  // A node that shows its content to signed-in accounts only reviews every app's search visibility,
  // whatever its mode: an app opened to the internet there is found by search only on an operator's
  // approval (services/internet-opening/), and its link is otherwise shared by hand.
  if ((config.appsSeoMode === 'review' || signedInOnly(config)) && !seo.approvedBy) return 'pending';
  return 'on';
}

/**
 * The app's description in its owner's own words: the search description they typed, else the
 * description they published the app with, else the first of its per-language descriptions. Empty
 * when they wrote none. Never the generated fallback appSeoMeta uses for the meta tag, because that
 * sentence is the node's, not the app's.
 */
export function appOwnDescription(app: AppSummaryRecord): string {
  const m = app.manifest;
  return m?.seo?.description?.trim() || m?.description?.trim()
    || Object.values(m?.descriptions ?? {}).map((d) => (typeof d === 'string' ? d.trim() : '')).find(Boolean) || '';
}

/** The working floor for an app page's own text (TARGET-093); no search engine publishes one. */
export const APP_OWN_WORDS_MIN = 150;

/**
 * How many words of the app's own text its page carries for a reader without JavaScript: the name,
 * the description and the text about the app, as the server writes them (utils/app-page-body.ts).
 * Markdown punctuation is not a word. Words the app's own HTML draws are not counted here: the node
 * would have to parse every app to know them, and a single-file app draws its words with script.
 */
export function appOwnWords(app: AppSummaryRecord): number {
  // A markdown link's address is not shown on the page, so it is not a word of it; its label is.
  const about = (app.manifest?.about?.text ?? '').replace(/\]\([^)\s]*\)/g, ']');
  const text = [app.manifest?.name ?? '', appOwnDescription(app), about].join(' ');
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;
}

/**
 * Whether the node may point a search engine at this app: the sitemap index, the app origin's own
 * sitemap and every IndexNow notice. An app has to be search-visible AND carry a description of its
 * own AND at least APP_OWN_WORDS_MIN words of its own text on its page (name, description and the
 * text about the app), because a page with few words of its own is the thin page Bing named when it kept aimeat.io
 * out of its index (TARGET-089 Y2, Platform Development Notes doc-mus9ip9musb4). The app stays
 * indexable at its address; it is only not announced. `seo.announce_apps` is asked by the callers,
 * because the app origin's own sitemap answers whatever that node-wide switch says.
 */
export function appSeoListable(app: AppSummaryRecord, config: AimeatConfig): boolean {
  // Since TARGET-093 (Jouni 2026-11-06) the page must also carry APP_OWN_WORDS_MIN words of the
  // app's own text: a name and a one-line description is the thin page Bing named.
  return appSeoIndexable(app, config) && appOwnDescription(app) !== '' && appOwnWords(app) >= APP_OWN_WORDS_MIN;
}

/** The single decision every surface asks. */
export function appSeoIndexable(app: AppSummaryRecord, config: AimeatConfig): boolean {
  // The node-wide switch overrules everything below it: an operator who turned discovery off did
  // not mean "except for the apps". Checked here as well as in the robots header middleware,
  // because the sitemap index and the per-app robots.txt do not pass through that middleware's
  // decision, only its header.
  if (config.seoIndexing === 'off') return false;
  return appSeoState(app, config) === 'on';
}

const MAX_TITLE = 120;
const MAX_DESCRIPTION = 320;
const MAX_KEYWORDS = 20;
const MAX_KEYWORD = 40;

/**
 * Validate what an OWNER may write about their own app's search visibility.
 *
 * The important half is what it refuses. `approvedBy` and `approvedAt` are the operator's answer in
 * review mode, and an owner who could set them would approve themselves — the mode would enforce
 * nothing. They are dropped here rather than rejected, because a client echoing back the object it
 * just read is a normal thing to do and does not deserve a 400. `requestedAt` is stamped by the
 * server for the same reason a timestamp is never taken from a caller.
 *
 * The length caps are not cosmetic. Everything here is rendered into a `<meta>` on a page served
 * from the operator's domain, so a title field with no ceiling is a place to put a paragraph of
 * somebody else's keywords.
 */
export function parseOwnerSeoInput(input: unknown): { seo: Partial<AppSeo> } | { error: string } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'seo must be an object' };
  }
  const src = input as Record<string, unknown>;
  const seo: Partial<AppSeo> = {};

  if ('index' in src) {
    if (typeof src.index !== 'boolean') return { error: 'seo.index must be a boolean' };
    seo.index = src.index;
    // Server-stamped. In review mode this is the moment an operator's queue gains an entry, so it
    // has to mean "when the node was told", not "when the caller says it was".
    seo.requestedAt = src.index ? new Date().toISOString() : undefined;
    // Switching visibility off retracts an approval with it. Otherwise an app switched off and
    // later on again would come back already approved, skipping the review it now needs.
    if (!src.index) { seo.approvedBy = undefined; seo.approvedAt = undefined; }
  }

  for (const [field, cap] of [['title', MAX_TITLE], ['description', MAX_DESCRIPTION]] as const) {
    if (!(field in src)) continue;
    if (typeof src[field] !== 'string') return { error: `seo.${field} must be a string` };
    const v = (src[field] as string).trim();
    if (v.length > cap) return { error: `seo.${field} must be at most ${cap} characters` };
    // Empty means "go back to deriving it from the app", which is the normal state and has to be
    // reachable after somebody has typed something they no longer want.
    seo[field] = v || undefined;
  }

  if ('keywords' in src) {
    if (!Array.isArray(src.keywords)) return { error: 'seo.keywords must be an array of strings' };
    if (src.keywords.length > MAX_KEYWORDS) return { error: `seo.keywords must have at most ${MAX_KEYWORDS} entries` };
    const cleaned: string[] = [];
    for (const k of src.keywords) {
      if (typeof k !== 'string') return { error: 'seo.keywords must be an array of strings' };
      const v = k.trim();
      if (v.length > MAX_KEYWORD) return { error: `each keyword must be at most ${MAX_KEYWORD} characters` };
      if (v) cleaned.push(v);
    }
    seo.keywords = cleaned.length ? cleaned : undefined;
  }

  if ('image' in src) {
    if (typeof src.image !== 'string') return { error: 'seo.image must be a string' };
    const v = src.image.trim();
    // Absolute https only. A relative path would resolve against the APP's origin, where the owner
    // controls the bytes, and an http one turns a card on an https page into a mixed-content
    // fetch that most unfurlers drop anyway.
    if (v && !/^https:\/\//i.test(v)) return { error: 'seo.image must be an absolute https URL' };
    if (v.length > 500) return { error: 'seo.image must be at most 500 characters' };
    seo.image = v || undefined;
  }

  if ('lang' in src) {
    if (typeof src.lang !== 'string') return { error: 'seo.lang must be a string' };
    const v = src.lang.trim();
    if (v && !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v)) {
      return { error: 'seo.lang must be a language tag such as "fi" or "en-GB"' };
    }
    seo.lang = v || undefined;
  }

  if (Object.keys(seo).length === 0) {
    return { error: 'seo must name at least one of: index, title, description, keywords, image, lang' };
  }
  return { seo };
}

/**
 * Apply an owner's search-visibility change: validate, write, announce, and say what actually
 * happened. THE one implementation, called by the HTTP door and by the MCP tool alike.
 *
 * Not because sharing is tidy, but because this sequence has four steps that must not diverge —
 * the operator fields are stripped, the write MERGES rather than replaces, the note describes the
 * state after the write rather than what was asked for, and IndexNow is told only when the app
 * genuinely became findable. A second copy would get one of those wrong, and the one it got wrong
 * would be invisible until somebody read the two side by side.
 */
export async function applyOwnerSeoUpdate(
  storage: Storage,
  config: AimeatConfig,
  target: { ownerGaii: string; ownerName: string; filename: string },
  input: unknown,
): Promise<{ state: AppSeoState; note: string; seo: AppSeo; own_words: number; own_words_min: number } | { error: string }> {
  const parsed = parseOwnerSeoInput(input);
  if ('error' in parsed) return parsed;

  // Switching search on needs a page worth finding (TARGET-093, Jouni 2026-11-06): at least
  // APP_OWN_WORDS_MIN words of the app's own text. Asked before the write, and only on the way in,
  // so an app already on is not switched off by this rule; it is left out of the sitemaps instead
  // (appSeoListable).
  if (parsed.seo.index === true) {
    const before = await storage.getApp(target.ownerGaii, target.filename);
    const words = before ? appOwnWords(before) : 0;
    if (before && before.manifest?.seo?.index !== true && words < APP_OWN_WORDS_MIN) {
      return { error: thinPageRefusal(words) };
    }
  }

  await storage.updateAppMeta(target.ownerGaii, target.filename, { seo: parsed.seo });

  const after = await storage.getApp(target.ownerGaii, target.filename);
  if (!after) return { error: 'The app was not found after the update' };
  const state = appSeoState(after, config);

  // The catalogue card carries the search-visibility state, so the views watching 'apps' have to
  // hear about this. Emitted HERE rather than at each door, which is what lets the MCP tool
  // announce the change without restating it: a tool that hands its write to a silent service is
  // the same defect as a tool that never emitted, and it hides better.
  emitChange('apps');

  // Only on the way IN. IndexNow is a "this changed, come look" hint and has no way to say "stop
  // indexing this" — the robots.txt and the noindex header the same switch flipped are what
  // withdraw an app, and engines act on those on their own schedule.
  if (appSeoListable(after, config)) {
    const site = (await storage.listSubdomainSites())
      .find(s => s.enabled && s.kind === 'app' && s.target === `${target.ownerName}/${target.filename}`);
    await announceApp(config, storage,
      { ownerGaii: target.ownerGaii, ownerName: target.ownerName, filename: target.filename }, site?.subdomain);
  }

  const ownWords = appOwnWords(after);
  const short = state === 'on' && ownWords < APP_OWN_WORDS_MIN ? ` ${thinPageNote(ownWords)}` : '';
  const announced = config.seoAnnounceApps && appSeoListable(after, config);
  return { state, note: seoNote(state, announced) + short, seo: after.manifest?.seo ?? {}, own_words: ownWords, own_words_min: APP_OWN_WORDS_MIN };
}

/**
 * The app as it will read after a settings body is written: its name, description and text about
 * the app taken from the body where the body names them. Only for counting words before a write, so
 * PATCH can refuse a search switch it would refuse after the write, before anything is written.
 */
export function prospectiveApp(app: AppSummaryRecord, body: Record<string, unknown>): AppSummaryRecord {
  const m = app.manifest;
  const about = typeof body.about === 'string'
    ? (body.about.trim() ? { text: body.about, lang: typeof body.about_lang === 'string' ? body.about_lang : m?.about?.lang ?? '' } : undefined)
    : m?.about;
  return {
    ...app,
    manifest: {
      ...m,
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.description === 'string' ? { description: body.description } : {}),
      about,
    },
  } as AppSummaryRecord;
}

/** Why switching search on was refused, and what to write. Shared by REST and the MCP tool. */
export function thinPageRefusal(words: number): string {
  return `This app's page has ${words} words of its own text (its name, its description and the text about the app), `
    + `and search engines are pointed only at a page with at least ${APP_OWN_WORDS_MIN}. Write the text about the app first: `
    + '150 to 400 words for people on what it does, for whom and how it is used, with the language it is written in '
    + '(settings: about and about_lang; on the app\'s page in the App Catalog, Search > About this app). Then switch search on.';
}

/** For an app already in search engines whose page is still short: what keeps it out of the sitemaps. */
export function thinPageNote(words: number): string {
  return `Its page has ${words} words of its own text, under the ${APP_OWN_WORDS_MIN} it needs to be listed in the sitemaps and announced: write the text about the app (settings: about and about_lang).`;
}

/**
 * Where the account's app stands in search engines, read without a change: its state, the note that
 * goes with it, its SEO fields and how much of its own text the page carries. ownerAppSeo answers it
 * for a call that names no field, and GET /v1/apps/me/:filename/seo for the account it signs in.
 */
export async function ownerAppSeoStatus(
  storage: Storage, config: AimeatConfig, ownerGhii: string, filename: string,
): Promise<{ state: AppSeoState; note?: string; seo: AppSeo; own_words: number; own_words_min: number } | { error: string }> {
  const app = await storage.getApp(ownerGhii, filename);
  if (!app) return { error: `No app named "${filename}" in your catalogue.` };
  const ownWords = appOwnWords(app);
  const state = appSeoState(app, config);
  // How much of its own text the page carries, and what to write when it is short: switching on
  // needs APP_OWN_WORDS_MIN words, and an app already on is not announced below it.
  const note = ownWords >= APP_OWN_WORDS_MIN ? undefined
    : state === 'on' ? thinPageNote(ownWords) : thinPageRefusal(ownWords);
  return { state, ...(note ? { note } : {}), seo: app.manifest?.seo ?? {}, own_words: ownWords, own_words_min: APP_OWN_WORDS_MIN };
}

/**
 * The same capability addressed the way an AGENT holds it: by the caller's own identity and an app
 * name, with no owner bucket to resolve and no storage to reach for.
 *
 * The MCP surface must not touch storage itself — a tool that does is a second implementation of
 * the capability, which is what produced 315 measured differences between that surface and REST.
 * So the lookup, the refusals and the "you named no changes, here is where it stands" answer all
 * live here, and the tool renders whatever comes back.
 */
export async function ownerAppSeo(
  storage: Storage,
  config: AimeatConfig,
  args: { callerGaii: string; filename: string; seo?: Record<string, unknown> },
): Promise<{ state: AppSeoState; note?: string; seo: AppSeo; own_words: number; own_words_min: number } | { error: string }> {
  const scope = await resolveAppOwnerScope(storage, config, args.callerGaii);
  if (!scope) return { error: 'This connection is not acting for an owner, so it has no app catalogue to change.' };

  // Named nothing to change: report where the app stands rather than writing an empty update. An
  // agent asking "is my app findable" and an agent saying "make it findable" are the same call with
  // and without a field, and answering the first with a write would be surprising.
  if (!args.seo || Object.keys(args.seo).length === 0) return ownerAppSeoStatus(storage, config, scope.ownerGhii, args.filename);

  const app = await storage.getApp(scope.ownerGhii, args.filename);
  if (!app) return { error: `No app named "${args.filename}" in your catalogue.` };

  return applyOwnerSeoUpdate(storage, config,
    { ownerGaii: scope.ownerGhii, ownerName: scope.ownerName, filename: args.filename }, args.seo);
}

/**
 * What to tell the owner, given where their app actually ended up. `announced` is false when the node
 * does not point search engines at the app (seo.announce_apps off, or the page is thin): the app is
 * then readable at its address but in no sitemap and no notice, and the note must not say otherwise.
 */
export function seoNote(state: AppSeoState, announced = true): string {
  switch (state) {
    case 'on':
      return announced
        ? 'This app can now be found in search engines. It has been added to this node\'s sitemap; engines usually take a few days to pick it up.'
        : 'Search engines may now read this app at its address. This node does not yet list it in its sitemap or notify the engines about it.';
    case 'pending':
      return 'Search visibility requested. Whoever runs this node reviews it before the app appears in search engines.';
    case 'blocked':
      return 'Search visibility is switched on, but whoever runs this node has blocked this app from search engines. The app itself still works and can be shared by link.';
    case 'hidden':
      return 'Search visibility is switched on, but the app is hidden, so nothing is findable until it is visible again.';
    case 'gated':
      return 'Search visibility is switched on, but an app behind an access code, one that has to be taken first for its morsels of pacing, or one that only signed-in people or the members of one shared place may open, is never listed in search engines.';
    case 'off':
    default:
      return 'This app will not be found in search engines. It still works and can be shared by link.';
  }
}

/**
 * The absolute URL of the app's own screenshot, or '' when it has none.
 *
 * Costs one owner-scoped metadata query (no bytes), so callers should reach for it only when the
 * app is actually search-visible — which is the minority, and exactly the case where a social card
 * is worth a query. Pointing og:image at the route unconditionally and letting it 404 was the
 * cheaper option and the wrong one: a card with a broken image reads worse than a card with none.
 */
/** Where an app's own icon image lives, when its author has uploaded one. */
export const appIconKey = (filename: string): string => `apps/icons/${filename}`;

/**
 * Does this app carry an icon IMAGE of its own?
 *
 * The answer decides what an iPhone puts on its home screen when the app is installed: iOS reads
 * `apple-touch-icon`, ignores SVG there, and the icon this node holds for an app is an emoji
 * character. So an app without one wears the apex heart, as every app did before authors could
 * upload a picture.
 *
 * One owner-scoped listing, the same call `appScreenshotUrl` already makes, so a serve that asks
 * both questions pays for one lookup rather than two when the caller passes the files in.
 */
export async function appHasIconImage(
  storage: { listStorageFiles(ownerGaii: string): Promise<Array<{ key: string }>> },
  app: AppSummaryRecord,
): Promise<boolean> {
  const files = await storage.listStorageFiles(app.ownerGaii);
  return files.some((f) => f.key === appIconKey(app.filename));
}

export async function appScreenshotUrl(
  storage: { listStorageFiles(ownerGaii: string): Promise<Array<{ key: string }>> },
  app: AppSummaryRecord,
  baseUrl: string,
): Promise<string> {
  const files = await storage.listStorageFiles(app.ownerGaii);
  const has = files.some((f) => f.key === `apps/screenshots/${app.filename}`);
  if (!has) return '';
  const b = baseUrl.replace(/\/$/, '');
  return `${b}/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}/screenshot`;
}

/**
 * The languages an app declares for itself, most preferred first, from its own
 * `<meta name="aimeat-locales" content="fi en">`. Empty when it declares none.
 *
 * Read from the bytes rather than from the manifest because that meta tag is what the app-building
 * templates already emit and what the localisation machinery already reads. Only the head is
 * scanned: an app is up to a megabyte of HTML and the tag is always in the first few hundred bytes.
 */
export function appDeclaredLocales(data: Buffer | Uint8Array | string): string[] {
  const head = (typeof data === 'string' ? data : Buffer.from(data).toString('utf-8')).slice(0, 4096);
  const m = /<meta\s+name="aimeat-locales"\s+content="([^"]*)"/i.exec(head);
  if (!m) return [];
  return m[1].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

/** What the app's head should say about itself, once it is allowed to say anything. */
export interface AppSeoMeta {
  title: string;
  description: string;
  keywords: string[];
  /** Absolute URL of the social image, or '' when the app has no screenshot and set none. */
  image: string;
  /** BCP-47 tag, or '' to leave the document's own `lang` alone. */
  lang: string;
}

/**
 * Derive the app's descriptive metadata: the owner's overrides where they wrote one, and what the
 * app already declares everywhere else.
 *
 * Derivation is not a fallback here, it is the expected path. An owner who wants their app found
 * has already written its name, its description and its tags, and asking them to write a second
 * copy for search engines produces two texts that disagree within a month. The override fields
 * exist for the case where the catalogue wording and the search wording genuinely differ.
 */
export function appSeoMeta(
  app: AppSummaryRecord,
  opts: {
    /** Absolute URL of the app's screenshot, when it has one. */
    screenshotUrl?: string;
    /** Locales the app's own document declares, most preferred first. */
    documentLocales?: string[];
  } = {},
): AppSeoMeta {
  const seo: AppSeo = app.manifest?.seo ?? {};
  const name = seo.title?.trim() || app.manifest?.name?.trim()
    || app.filename.replace(/\.[^.]+$/, '');
  const description = seo.description?.trim() || app.manifest?.description?.trim()
    || `${name} — an application published on AIMEAT by ${app.ownerName}.`;
  const keywords = (seo.keywords?.length ? seo.keywords : app.manifest?.tags ?? [])
    .map((k) => k.trim()).filter(Boolean);
  return {
    title: name,
    description,
    keywords,
    // The screenshot is the app's own picture and every published app can have one, so a card with
    // a real image is the normal case rather than a luxury. Before this, no app had a social card
    // at all while the image sat one unauthenticated route away.
    image: seo.image?.trim() || opts.screenshotUrl || '',
    // The app's own declared locale wins over any guess. Stamping `en` on a Finnish app, which is
    // what happened to every app whose author omitted the attribute, tells a search engine
    // something plainly false about the page.
    lang: seo.lang?.trim() || opts.documentLocales?.[0] || '',
  };
}
