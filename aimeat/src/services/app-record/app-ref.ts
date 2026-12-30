/**
 * @file src/services/app-record/app-ref.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One rule for how a caller names a hosted app, and one function that turns that name
 *   into the filename the app is stored under.
 *
 *   WHY. An app is stored by its filename (`lifecycle-central.html`), and every person and every AI
 *   names it without the extension (`lifecycle-central`): that is its title, its subdomain and what
 *   it calls itself. Each endpoint then added or removed `.html` in its own way or not at all. The AI
 *   budget (services/ai/app-id.ts) and the tool manifest key (services/app/tools-key.ts) each had a
 *   private copy of the rule; aimeat_app_tools_get and aimeat_app_tool_invoke had none and answered
 *   APP_TOOLS_NOT_FOUND to `lifecycle-central`, while their hint list was cut at twelve names in
 *   alphabetical order and so never named the right one.
 *
 *   THE RULE. A caller may name an app as `name`, `name.html` or `owner/name`. The stored filename is
 *   the first of these that the owner has, published or as a draft: the name exactly as given, then
 *   the name with `.html`, then with `.htm`. Exact first, so an app whose filename has no extension
 *   (or another one) is never shadowed by a same-named `.html` app. A name nothing matches comes back
 *   as given, so the endpoint's own not-found answer still names what the caller sent.
 *
 *   A PUBLISH under a name that resolves updates that app; a new HTML app named without an extension
 *   is stored as `name.html` (publishFilename), like every other app.
 *
 *   WHAT IS SHOWN. appDisplayName() is the name people and AIs read: the filename without `.html` or
 *   `.htm`. Stored keys and records keep the filename; they are not rewritten.
 * @structure APP_FILENAME_RE · appDisplayName · appNotFoundMessage · isHtmlAppFile · htmlFilenameOf · appDataMapId · appFilenameCandidates · splitAppRef · appOwnerName · appOwnerRef ·
 *   nameAsSent · resolveAppFilename · resolveOwnerAppRef · resolveBindingRef · publishFilename ·
 *   storedAppFilenames · closedAppsNamed · findAppFilename
 * @usage
 *   const filename = await resolveAppFilename(storage, { ownerGaii }, 'lifecycle-central'); // 'lifecycle-central.html'
 * @version-history
 *   2026-12-30 — storedAppFilenames and closedAppsNamed: whether an app is closed is asked of the app a
 *     name without `.html` stands for, one read for a whole list (security review portion 98).
 *   2026-12-26 — appOwnerRef: the owner with only `user:` taken off, for the CLI dispatch code path
 *     that hands the owner to a route which cuts it (security review portion 75, F-3c4c218456).
 *   2026-12-26 — nameAsSent: a not-found answer repeats the name as the caller sent it, also after the name
 *     was resolved. The `.html` that only an existing app's name gets told that a closed app exists
 *     (consumer accounts phase 3).
 *   2026-12-16 — APP_FILENAME_RE moved here from lifecycle.ts, so the eight services/app files that
 *     held a copy of it read the one rule (security review portion 23, remark 2).
 *   2026-12-07 — appNotFoundMessage: the not-found answer names what the caller sent. Seventeen answers
 *     left the name out; sixteen use it now, and the app-party one stays as a recorded fixture holds it
 *     (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   2026-11-21 — appOwnerName: an app's owner written `user:alice` names `alice`, for the app tool
 *     MCP tools (wish-app-ty-kalujen-skeemavirheet-ly-korjaa-kutsun-yhdell-yrityks).
 *   v1.0.0 — 2026-11-20 — Initial (wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla).
 */
import type { Storage } from '../../storage/interface.js';
import type { ClosedApp } from '../../storage/types/app-gates.js';
import { localAccountName } from '../../utils/gaii.js';

const HTML_EXT = /\.html?$/i;

/**
 * What a catalogue filename may look like. One spelling, because the doors and the services used to
 * carry their own copy of it and a rule written many times holds until someone widens one. Here, in a
 * module every service of an app reads, so none needs to import the lifecycle for it (lifecycle.ts
 * re-exports it).
 */
export const APP_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

/** The name a person and an AI use for an app: its filename without `.html` or `.htm`. */
export function appDisplayName(filename: string): string {
  return String(filename ?? '').replace(HTML_EXT, '');
}

/**
 * The not-found answer of an endpoint that names an app: the name exactly as the caller sent it, so
 * the caller sees what was looked for. A name that matches nothing reaches the endpoint as sent (THE
 * RULE), so this is the bare name when the bare name was sent.
 */
export function appNotFoundMessage(name: string): string {
  return `No app named "${String(name ?? '').trim()}".`;
}

/**
 * `text` with the stored filename written as the caller sent the name. A name that matches no app is
 * passed on as sent, so an answer that says `shop.html` to a caller who sent `shop` says that the app
 * is there. Both may carry an `owner/` part; the filename alone is replaced too.
 */
export function nameAsSent(text: string, resolved: string, sent: string): string {
  const tail = (ref: string) => ref.slice(ref.lastIndexOf('/') + 1);
  return text.split(resolved).join(sent).split(tail(resolved)).join(tail(sent));
}

/** Whether a filename is an HTML app's (`.html` or `.htm`): the kind that gets a subdomain and a page. */
export function isHtmlAppFile(filename: string): boolean {
  return HTML_EXT.test(String(filename ?? ''));
}

/**
 * The HTML file a name stands for when no lookup is possible or wanted (a package component's id,
 * a configured default): the name itself when it already ends in `.html` or `.htm`, otherwise the
 * name with `.html`. Where the owner's apps can be read, resolveAppFilename is the rule.
 */
export function htmlFilenameOf(name: string): string {
  const s = String(name ?? '');
  return HTML_EXT.test(s) ? s : `${s}.html`;
}

/**
 * The id an app's data map, AI posture and agent ties are keyed by: the filename without `.html`
 * (`.htm` is kept, as the data map has always kept it). One spelling for every reader of those keys.
 */
export function appDataMapId(filename: string): string {
  return String(filename ?? '').replace(/\.html$/i, '');
}

/**
 * The filenames a name can stand for, in the order they are tried: the name itself, then with
 * `.html`, then with `.htm`. A name that already ends in `.html` or `.htm` stands only for itself.
 */
export function appFilenameCandidates(name: string): string[] {
  const s = String(name ?? '').trim();
  if (!s) return [];
  if (HTML_EXT.test(s)) return [s];
  return [s, `${s}.html`, `${s}.htm`];
}

/**
 * Split `owner/name` into its two parts. A name with no slash has no owner part. Only the first
 * slash counts, because a filename has none.
 */
export function splitAppRef(ref: string): { owner?: string; name: string } {
  const s = String(ref ?? '').trim();
  const slash = s.indexOf('/');
  if (slash <= 0) return { name: s };
  return { owner: s.slice(0, slash), name: s.slice(slash + 1) };
}

/**
 * The account name a caller means by an app's owner: `alice`, `alice@node-id` and `user:alice` all
 * name `alice`. `user:` is how a skill ref names its owner (`user:alice/shop-guide`), and an agent
 * that read the app's skill first carries that form over to the app's tools.
 */
export function appOwnerName(owner: string): string {
  return localAccountName(appOwnerRef(owner));
}

/**
 * The owner as a caller wrote it, with only the skill-ref `user:` taken off: `user:alice` is `alice`,
 * `alice@other-node` stays whole. For code that hands the owner to a node which cuts it itself (the CLI
 * dispatch builds a route path, and the route runs localAccountName): the CLI process knows no node
 * id, so a cut there would turn another node's identity into the local account of the same name.
 */
export function appOwnerRef(owner: string): string {
  return String(owner ?? '').trim().replace(/^user:/, '');
}

/** The account name a bucket key or an owner name stands for, for comparing an `owner/` prefix. */
function ownerAccount(owner: { ownerGaii: string } | { ownerName: string }): string {
  return localAccountName('ownerGaii' in owner ? owner.ownerGaii : owner.ownerName);
}

/**
 * The filename `ref` names among this owner's apps and drafts. See THE RULE in the header.
 *
 * An `owner/` prefix is dropped when it names this same owner; a prefix naming someone else is kept,
 * so the lookup misses and the caller's not-found answer names the whole reference.
 */
export async function resolveAppFilename(
  storage: Pick<Storage, 'appFilenamesAmong'>,
  owner: { ownerGaii: string } | { ownerName: string },
  ref: string,
): Promise<string> {
  const found = await findAppFilename(storage, owner, ref);
  if (found.filename) return found.filename;
  return found.foreign ? String(ref ?? '').trim() : found.name;
}

/**
 * `owner/name` with the name resolved among that owner's apps: `alice/shop` → `alice/shop.html`. A
 * value with no owner part, an `eco:` name, or a name that matches nothing comes back as given.
 */
export async function resolveOwnerAppRef(storage: Pick<Storage, 'appFilenamesAmong'>, ref: string): Promise<string> {
  const raw = String(ref ?? '').trim();
  if (!raw || raw.startsWith('eco:')) return ref;
  const { owner, name } = splitAppRef(raw);
  if (!owner) return ref;
  const found = await findAppFilename(storage, { ownerName: localAccountName(owner) }, name);
  return found.filename ? `${owner}/${found.filename}` : ref;
}

/**
 * `app:owner/name` (a skill binding, an MCP grantee) with the name resolved: `app:alice/shop` →
 * `app:alice/shop.html`. Any other value comes back as given.
 */
export async function resolveBindingRef(storage: Pick<Storage, 'appFilenamesAmong'>, ref: string): Promise<string> {
  if (typeof ref !== 'string' || !ref.startsWith('app:')) return ref;
  const inner = await resolveOwnerAppRef(storage, ref.slice(4));
  return `app:${inner}`;
}

/**
 * The filename a publish under the name `ref` writes: the owner's existing app or draft when the
 * name resolves to one (so `notes` updates `notes.html` instead of starting a second app beside it),
 * otherwise, for HTML with no extension in the name, the name with `.html`, the form every app has
 * and the one its subdomain is made from. Any other name is kept as given.
 */
export async function publishFilename(
  storage: Pick<Storage, 'appFilenamesAmong'>,
  owner: { ownerGaii: string } | { ownerName: string },
  ref: string,
  mimeType: string | undefined,
): Promise<string> {
  const found = await findAppFilename(storage, owner, ref);
  if (found.filename) return found.filename;
  if (found.foreign) return String(ref ?? '').trim();
  const isHtml = !mimeType || /html/i.test(mimeType);
  return isHtml && found.name && !found.name.includes('.') ? `${found.name}.html` : found.name;
}

/**
 * The stored filename of each app, in the order given. A tool manifest, a listing and a contract may name
 * an app without `.html` (services/app-tools-record/manifest-read.ts), so what is asked about the app
 * behind such a name is asked of the file THE RULE finds. A name that ends in `.html` or `.htm` stands for
 * itself and costs no read; the others cost one read per owner. A name nothing matches stays as it is.
 */
export async function storedAppFilenames(
  storage: Pick<Storage, 'appFilenamesAmong'>, apps: ReadonlyArray<{ ownerName: string; filename: string }>,
): Promise<string[]> {
  const asked = new Map<string, Set<string>>();
  for (const a of apps) {
    if (!isHtmlAppFile(a.filename)) asked.set(a.ownerName, (asked.get(a.ownerName) ?? new Set()).add(a.filename));
  }
  const present = new Map(await Promise.all([...asked].map(async ([ownerName, names]) => (
    [ownerName, new Set(await storage.appFilenamesAmong({ ownerName }, [...names].flatMap(appFilenameCandidates)))] as const))));
  return apps.map(a => (isHtmlAppFile(a.filename) ? a.filename
    : appFilenameCandidates(a.filename).find(c => present.get(a.ownerName)?.has(c)) ?? a.filename));
}

/** Which of `apps` are closed (storage findClosedApps), each under the name it was asked by (storedAppFilenames). */
export async function closedAppsNamed(
  storage: Pick<Storage, 'appFilenamesAmong' | 'findClosedApps'>, apps: ReadonlyArray<{ ownerName: string; filename: string }>,
): Promise<ClosedApp[]> {
  if (apps.length === 0) return [];
  const stored = await storedAppFilenames(storage, apps);
  const closed = new Map((await storage.findClosedApps(apps.map((a, i) => ({ ownerName: a.ownerName, filename: stored[i]! }))))
    .map(c => [`${c.ownerName}/${c.filename}`, c] as const));
  return apps.flatMap((a, i) => {
    const hit = closed.get(`${a.ownerName}/${stored[i]}`);
    return hit ? [{ ...hit, filename: a.filename }] : [];
  });
}

/**
 * resolveAppFilename's lookup, with "nothing matched" kept apart from a match: `filename` is the
 * stored filename or null, `name` is the reference without a same-owner prefix, and `foreign` says
 * the prefix named another owner.
 */
export async function findAppFilename(
  storage: Pick<Storage, 'appFilenamesAmong'>,
  owner: { ownerGaii: string } | { ownerName: string },
  ref: string,
): Promise<{ filename: string | null; name: string; foreign: boolean }> {
  const raw = String(ref ?? '').trim();
  const { owner: prefix, name } = splitAppRef(raw);
  if (prefix !== undefined && localAccountName(prefix) !== ownerAccount(owner)) {
    return { filename: null, name, foreign: true };
  }
  const candidates = appFilenameCandidates(name);
  if (candidates.length === 0) return { filename: null, name, foreign: false };
  const present = new Set(await storage.appFilenamesAmong(owner, candidates));
  return { filename: candidates.find(c => present.has(c)) ?? null, name, foreign: false };
}
