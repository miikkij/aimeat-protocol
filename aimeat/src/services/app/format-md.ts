/**
 * @file src/services/app/format-md.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app answers `?format=md` itself: an action of its owner's own extension returns the
 *   markdown, and the node serves it (Jouni, 2026-10-02: the app handles format=md
 *   itself, and the setting is in the app's configuration, shown in the app catalogue's app detail).
 *
 *   WHY. `?format=md` served the stored agent face (`apps.{filename}.agentface`) or, without one, the
 *   app's HTML converted. An app whose content is built in the browser from records converts to its
 *   loading screen, and a stored face goes stale the moment the content changes: the Experience
 *   Center's page read "Ladataan…" for weeks. An agent's request runs no JavaScript, so the answer
 *   has to come from the app's server side, which on AIMEAT is its owner's extension.
 *
 *   THE DECLARATION. `<meta name="aimeat-format-md" content="/v1/ext/<extension>/<action>">` in the
 *   app's head (`ext:<extension>:<action>` is accepted too). publishApp reads it from the bytes on
 *   every publish, refuses one that names an extension the app's owner did not install or an action
 *   it does not have, and stores `manifest.formatMd`. The address form also lands the extension in
 *   the app's dependency map (services/dependency-map.ts), so the catalogue lists it as a need.
 *
 *   THE RUN. buildAppAgentFace (services/app/agent-face.ts) calls renderAppMarkdown first. The action runs
 *   unattended in the owner's name (runExtensionActionAsSystem: only the owner's own extension, no
 *   wallet, no paywall) with the input `{ format: 'md', app, lang? }` (`lang` is the reader's
 *   `?lang=`, given only when it reads as a language tag), and returns `{ markdown }` (a bare
 *   string is taken too). Anything else, a refusal, a timeout or a result past the 256 KB face cap,
 *   is logged and answers null, and the node serves what it served before: the stored face or the
 *   converted HTML. The caller's per-version cache bounds how often an anonymous GET starts a sandbox.
 * @structure parseFormatMdMeta(html) · formatMdRefusal(storage, ownerName, decl) ·
 *   formatMdDelegateRefusal(opts) · formatMdLang(raw) · renderAppMarkdown(deps, app, opts)
 * @usage const md = await renderAppMarkdown({ storage, config }, app, { lang: formatMdLang(req.query.lang) }); // string or null
 * @version-history
 *   2026-12-25 — A run counts in the reader's share of the run slots (`readerIp`), not in the app owner's (Jouni, 2026-12-25).
 *   2026-12-16 — parseFormatMdMeta reads the meta with metaTagsNamed (utils/html-tag-scan.ts), one pass
 *     over the head, not a `<meta\b[^>]*…[^>]*>` pattern, which a head of openers with no `>` made
 *     quadratic on every publish (secaudit 2026-12, F-9677857453). withoutComments moved to
 *     utils/html-blocks.ts, where the copy scan uses it too.
 *   v1.3.0 — 2026-10-27 — A run takes a slot of the request-driven run pool on the app owner's share
 *     (extension-run-slots.ts), as a POST /v1/ext call does; with none free it answers FORMAT_MD_BUSY
 *     and the reader gets the stored face or the converted page (secaudit2026oct26,
 *     extension-system-run:request-driven-runs-outside-run-slot-pool).
 *   v1.2.2 — 2026-10-25 — The declaration may name `<owner>/<name>` (encoded as one path segment), and
 *     the extension is found as the run finds it, the owner's own first (owner namespaces wish,
 *     secaudit2026oct22).
 *   v1.2.1 -- 2026-10-25 -- The action runs with servesWaitingCaller: a reader waits for it, so a deactivated account does not stop it (secaudit2026oct22).
 *   v1.2.0 — 2026-10-25 — formatMdLang() and the `lang` option: the reader's `?lang=` reaches the action
 *     as `input.lang`, so an app can answer ?format=md in the reader's language (Jouni: the Experience
 *     Center's markdown in English by default and in Spanish on request).
 *   v1.1.0 — 2026-10-22 — formatMdDelegateRefusal(): a developer of another account may republish or
 *     remove the declaration the live version has, and only the full right may add one or change
 *     which extension or action it names (secaudit 2026-10, r54).
 *   v1.0.1 — 2026-10-03 — parseFormatMdMeta() takes comments out with withoutComments(), as a browser
 *     reads them, including one that never closes; the regex strip could leave a `<!--` behind
 *     (CodeQL alert 1696).
 *   v1.0.0 — 2026-10-02 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppRecord } from '../../storage/types/apps.js';
import { runExtensionActionAsSystem } from '../extension/system-run.js';
import { takeExtensionRunSlot, visitorRunShareKey } from '../extension-record/run-slots.js';
import { findExtension } from '../component-address/address.js';
import { logger } from '../../utils/logger.js';
import { withoutComments } from '../../utils/html-blocks.js';
import { metaTagsNamed } from '../../utils/html-tag-scan.js';

export interface FormatMdDeclaration { extension: string; action: string }

/** The same cap a stored agent face has (services/app/agent-face.ts AGENT_FACE_MAX_BYTES). */
const MAX_BYTES = 256 * 1024;
/** The extension's name, or `<owner>/<name>` as an install is named since 2026-10-25. */
const NAME = /^(?:[a-z0-9][a-z0-9-]{0,62}[a-z0-9]\/)?[a-z0-9][a-z0-9-]{1,126}[a-z0-9]$/;
const ACTION = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * The declaration in the app's head, or null when there is none. A meta that is present and does not
 * read as an extension action is `{ error }`, so the publish can refuse it with the reason.
 */
export function parseFormatMdMeta(html: string): FormatMdDeclaration | { error: string } | null {
  // Comments out first: an app's header comment that MENTIONS the tag (the Experience Center's
  // version history does) is not a declaration, and matched first it read as an empty one.
  const head = withoutComments(html.slice(0, 65536));
  // The first tag naming the declaration, read in one pass: the pattern this replaces ran `[^>]*`
  // from every `<meta`, which a head of openers with no `>` made quadratic (F-9677857453).
  const tag = metaTagsNamed(head, 'aimeat-format-md')[0];
  if (!tag) return null;
  const content = /content\s*=\s*["']([^"']*)["']/i.exec(tag.attrs)?.[1]?.trim() ?? '';
  const parts = /^\/v1\/ext\/([^/\s]+)\/([^/\s?#]+)$/.exec(content) ?? /^ext:([^:\s]+):([^:\s]+)$/.exec(content);
  // A namespaced name in a path is one encoded segment (`alice%2Fweather`).
  const extension = parts ? parts[1]!.replace(/%2F/gi, '/') : '';
  if (!parts || !NAME.test(extension) || !ACTION.test(parts[2]!)) {
    return { error: `aimeat-format-md must name an extension action as /v1/ext/<extension>/<action>; it says "${content.slice(0, 120)}"` };
  }
  return { extension, action: parts[2]! };
}

/** Why the declaration cannot be used for this owner, or null when it can. */
export async function formatMdRefusal(storage: Storage, ownerName: string, decl: FormatMdDeclaration): Promise<string | null> {
  // The owner's own first, as the unattended run reads it (services/component-address/address.ts).
  const ext = await findExtension(storage, decl.extension, ownerName, 'manage');
  if (!ext) return `the extension "${decl.extension}" is not installed on this node`;
  if (ext.installedBy !== ownerName) return `the extension "${decl.extension}" belongs to another owner; an app answers ?format=md only with its owner's own extension`;
  if (!ext.actions.some(a => a.id === decl.action)) {
    return `the extension "${decl.extension}" has no action "${decl.action}" (it has: ${ext.actions.map(a => a.id).join(', ') || 'none'})`;
  }
  return null;
}

/**
 * Why a developer of another account, publishing the owner's app under a development right, may not
 * publish this declaration; null when they may.
 *
 * WHY. The node runs the named action unattended in the OWNER's name for every reader
 * (renderAppMarkdown below): the owner's file reach, the owner's extension settings, no paywall. Which
 * action that is, is the owner's choice. Without this rule a developer holding the publisher right
 * named any action of any extension the owner installed, and anonymous readers got its output
 * (secaudit 2026-10, r54). Every delegate may still republish the declaration the live version has,
 * since that is the owner's own choice carried forward, and may remove it, since that only stops a
 * run in the owner's name. The full right (the `operate` act) covers choosing it, as it covers
 * bundled agents and app tools. The owner in person and the owner's own agents never reach here.
 */
export function formatMdDelegateRefusal(opts: {
  ownerName: string; decl: FormatMdDeclaration | null; live?: FormatMdDeclaration | null; mayOperate: boolean;
}): string | null {
  const { ownerName, decl, live, mayOperate } = opts;
  if (!decl || mayOperate) return null;
  if (live && live.extension === decl.extension && live.action === decl.action) return null;
  const keep = live
    ? `keep the aimeat-format-md line as the live version has it (content="/v1/ext/${live.extension}/${live.action}") or leave it out`
    : 'leave the aimeat-format-md line out';
  return `Only ${ownerName} chooses which of their extension actions answers ?format=md for this app, because the node runs that action in their name for every reader. `
    + `To publish this version, ${keep}. To make the change, ask ${ownerName} to publish a version with the line themselves, or to give you the full development right on this app.`;
}

/**
 * The reader's `?lang=` as a language tag the action may use, or undefined. A primary subtag of two or
 * three letters with at most one region or script subtag ("en", "es", "pt-BR", "zh-Hant"), primary
 * subtag lowercased. Anything else is dropped rather than refused: the page still answers, in the
 * app's default language. The tag is also part of the cache key, so the shape bounds the key space.
 */
export function formatMdLang(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = /^([A-Za-z]{2,3})(?:-([A-Za-z0-9]{2,8}))?$/.exec(raw.trim());
  if (!m) return undefined;
  return m[2] ? `${m[1]!.toLowerCase()}-${m[2]}` : m[1]!.toLowerCase();
}

/**
 * The markdown the app's own action returns, or null when it has none to give right now. `lang` is
 * the reader's language from `?lang=` (formatMdLang), passed to the action as `input.lang`; the action
 * decides what to do with it, and an action that ignores it answers as before. `readerIp` is the
 * address the request came from, whose share of the run slots the run takes.
 */
export async function renderAppMarkdown(
  deps: { storage: Storage; config: AimeatConfig }, app: AppRecord, opts: { lang?: string; readerIp?: string } = {},
): Promise<string | null | typeof FORMAT_MD_BUSY> {
  const decl = app.manifest?.formatMd;
  if (!decl) return null;
  const ownerGhii = `${app.ownerName}@${deps.config.nodeId}`;
  // A reader starts this run, so it takes a slot of the request-driven pool on the reader's share, as
  // a visitor's call of a public action does: on the owner's share, readers the owner does not know
  // left the owner's own calls refused (Jouni, 2026-12-25). It takes a free slot or none, because the
  // reader has another answer: the stored face or the converted page.
  const slot = takeExtensionRunSlot(deps.config, opts.readerIp ? visitorRunShareKey(opts.readerIp) : ownerGhii);
  if (!slot.ok) {
    logger.info('format-md: no extension run is free for this reader, serving the stored face or the converted page', { app: `${app.ownerName}/${app.filename}` });
    return FORMAT_MD_BUSY;
  }
  try {
    const { result } = await runExtensionActionAsSystem(deps, {
      extensionName: decl.extension, actionId: decl.action,
      input: { format: 'md', app: `${app.ownerName}/${app.filename}`, ...(opts.lang ? { lang: opts.lang } : {}) },
      callerGaii: ownerGhii, ownerName: app.ownerName, storageOwnerGhii: ownerGhii,
      logLabel: 'format-md', producerKind: 'extension',
      // A reader waits for this answer; it is not the account's background work (account-deactivated.ts).
      servesWaitingCaller: true,
    });
    const md = typeof result === 'string' ? result
      : (result && typeof (result as { markdown?: unknown }).markdown === 'string' ? (result as { markdown: string }).markdown : null);
    if (!md || !md.trim()) {
      logger.warn('format-md: the action returned no markdown', { app: `${app.ownerName}/${app.filename}`, ...decl });
      return null;
    }
    if (Buffer.byteLength(md, 'utf-8') > MAX_BYTES) {
      logger.warn('format-md: the markdown is past the 256 KB cap', { app: `${app.ownerName}/${app.filename}`, bytes: Buffer.byteLength(md, 'utf-8') });
      return null;
    }
    return md;
  } catch (err) {
    logger.warn('format-md: the action failed, serving the stored face or the converted page', { app: `${app.ownerName}/${app.filename}`, ...decl, error: String(err) });
    return null;
  } finally {
    slot.release();
  }
}

/** renderAppMarkdown's answer when no run slot is free: the reader gets the fallback, nothing is cached. */
export const FORMAT_MD_BUSY = Symbol('format-md-busy');
