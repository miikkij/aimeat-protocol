/**
 * @file src/services/component/page-libraries.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The library addresses in an app's page, as the page is served. `/v1/cortex/<name>/libs/x.js`
 *   answers everybody the same bytes, so a plain name that means the app owner's own cortex
 *   (services/component-address/address.ts cortexMeantInPage; Jouni, 2026-12-25) cannot be resolved where the
 *   library is served. The page carries the exact address `/v1/cortex/<owner>/<name>/libs/x.js` in its place.
 *
 *   SERVE TIME ONLY: the stored page stays what the author uploaded, a raw download included. A page with
 *   no plain library address, or whose plain names mean what their address answers, is served as it is.
 *   An address on another node and an exact address are never changed, and a pin (`<name>@1.2.0`) is kept.
 * @structure withOwnLibraries(deps, app, data)
 * @usage const page = await withOwnLibraries({ storage, config }, { ownerName, filename }, app.data);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isOwnHost } from '../../auth/own-host.js';
import { appNameContext } from '../component-address/app-name-context.js';
import { cortexMeantInPage, isNamespacedName } from '../component-address/address.js';

/**
 * A library address with one name segment: the host when it is written, the name, the pin. An address with
 * two segments (`<owner>/<name>`) has no `/libs/` after the first, so it does not match; `/libs/libs/` is
 * an owner's cortex named `libs`.
 */
const PLAIN_LIBRARY = /((?:https?:)?\/\/[^/"'`\s<>\\]{1,253})?\/v1\/cortex\/([A-Za-z0-9._-]{1,128})((?:@|%40)[0-9][A-Za-z0-9.+-]{0,63})?\/libs\/(?!libs\/)/g;
const PREFIX = '/v1/cortex/';

type PageBytes = Buffer | Uint8Array | string;

/** The page with the owner's own libraries at their exact addresses; the same `data` when nothing changes. */
export async function withOwnLibraries<T extends PageBytes>(
  deps: { storage: Storage; config: AimeatConfig }, app: { ownerName: string; filename: string }, data: T,
): Promise<T | Buffer> {
  const bytes = typeof data === 'string' ? null : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (!(bytes ?? (data as string)).includes(PREFIX)) return data;
  const text = bytes ? bytes.toString('utf-8') : data as string;
  const onThisNode = (origin: string | undefined): boolean => !origin || isOwnHost(origin.slice(origin.indexOf('//') + 2), deps.config);
  const names = new Set<string>();
  for (const m of text.matchAll(PLAIN_LIBRARY)) if (onThisNode(m[1])) names.add(m[2]);
  const code = names.size ? appNameContext(deps, `${app.ownerName}/${app.filename}`, null) : null;
  if (!code) return data;
  const exact = new Map<string, string>();
  for (const name of names) {
    const meant = await cortexMeantInPage(deps.storage, name, code);
    // A record under its plain name is at that address already.
    if (meant && isNamespacedName(meant.name)) exact.set(name, meant.name.split('/').map(encodeURIComponent).join('/'));
  }
  if (!exact.size) return data;
  return Buffer.from(text.replace(PLAIN_LIBRARY, (whole, origin: string | undefined, name: string, pin: string | undefined) => {
    const stored = onThisNode(origin) ? exact.get(name) : undefined;
    return stored ? `${origin ?? ''}${PREFIX}${stored}${pin ?? ''}/libs/` : whole;
  }), 'utf-8');
}
