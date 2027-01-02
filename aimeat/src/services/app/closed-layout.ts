/**
 * @file src/services/app/closed-layout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the page layout of an app that is not open to anyone (security review U4,
 *   decision 8; Jouni, 2026-12-26).
 *
 *   A layout carries the headings, the texts and the names of the data of a page, so it follows the page.
 *   Before 2026-12-27 the address of the layout and its public memory record answered anybody, also for an
 *   app behind an access code, an app for some people only and an app the operator hid.
 *
 *   THE PAGE CARRIES IT. The node writes the layout of such an app into the page it serves
 *   (utils/app-agent-discovery.ts appRefSnippet, `ui_layout`), and it serves the page only to those the app
 *   opens for. So a visitor who gave the access code, or an app without the sign-in library, still sees the
 *   page as its owner arranged it (static/sdk-libs/atelier/mosaic-layout.js loadLayout).
 *
 *   THE ADDRESS asks layoutReaderAnswer(). THE RECORD is private while the app is closed
 *   (services/app-ui/closed-record.ts). This file lies here because it asks who may open the app, and
 *   services/app-ui/ takes no new import from this folder (check:folder-pairs).
 * @structure pageLayoutOf(storage, config, app) · layoutReaderAnswer(storage, config, app, caller, tokenApp?)
 * @usage discovery: { owner, filename, …, ...(await pageLayoutOf(storage, config, app)) }
 * @version-history
 *   v1.1.0 — 2027-01-02 — pageLayoutOf also says whether the app needs a sign-in.
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { AppRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { isSameAccount } from '../../utils/same-account.js';
import { AppUiService } from '../app-ui-service/ui-service.js';
import type { CallerContext } from '../caller-context.js';
import { appNeedsSignIn } from '../app-access/access.js';
import { hiddenFromReader, mayPassAppCode, readerOfCaller, signInGateOf } from '../app-access/read-gate.js';

/**
 * The layout for the served page of an app whose layout address does not answer everybody: null when the
 * app has none stored. Empty for every other app, so its page is as it was. A layout that cannot be read is
 * left out with a log line, and the app draws what its own code holds.
 *
 * `signIn` says that the app needs a sign-in, so the page's libraries send the session with their first
 * request about the app (sdk-libs/_core/public-fetch.js).
 */
export async function pageLayoutOf(
  storage: Storage, config: AimeatConfig, app: AppRecord,
): Promise<{ uiLayout?: unknown; signIn?: boolean }> {
  const signIn = appNeedsSignIn(config, app);
  if (!app.operatorHidden && !app.accessCode && !signIn) return {};
  const said = signIn ? { signIn } : {};
  try {
    return { ...said, uiLayout: (await new AppUiService(storage, config).read(app.ownerGaii, app.filename)).layout };
  } catch (err) {
    logger.warn('The layout of a closed app could not be put on its page', { owner: app.ownerName, filename: app.filename, error: String(err) });
    return { ...said, uiLayout: null };
  }
}

/**
 * What the address of the layout answers this caller: the layout ('read'), the request to sign in
 * ('sign-in'), or the answer for an app that is not published ('absent'). `caller` is null for nobody signed
 * in; `tokenApp` is the app a role-'app' token was made for.
 *
 * Behind an access code the owner reads it, and so do the owner's agents, as they do over MCP
 * (aimeat_app_manage ui_get), and the app itself. Another author's app that the owner signed in to does not
 * (read-gate.ts mayPassAppCode). A visitor's page has the layout already.
 */
export async function layoutReaderAnswer(
  storage: Storage, config: AimeatConfig, app: AppRecord, caller: CallerContext | null, tokenApp?: string,
): Promise<'read' | 'sign-in' | 'absent'> {
  const reader = readerOfCaller(storage, config, caller, app.filename)(app.ownerName);
  if (await hiddenFromReader(app, app.ownerName, reader)) return 'absent';
  const gate = await signInGateOf(storage, config, app, app, reader);
  if (gate) return gate.account ? 'absent' : 'sign-in';
  if (!app.accessCode) return 'read';
  if (caller && !caller.anonymous && isSameAccount(caller.owner, app.ownerName)
    && (caller.inPerson || caller.kind === 'agent' || mayPassAppCode(caller, caller.owner, app, tokenApp))) return 'read';
  return await reader.operatorReads() ? 'read' : 'absent';
}
