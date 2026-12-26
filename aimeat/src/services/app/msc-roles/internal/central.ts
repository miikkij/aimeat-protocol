/**
 * @file src/services/app/msc-roles/internal/central.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an app's Central service is, and whether an outbound call goes to it. A linked
 *   service names the extension that calls it; that extension's settings say where Central is
 *   (`MSC_HOST`, `MSC_SCHEME`, the names the Microservices Central integration guide gives them) and
 *   hold the app's consumer key (`MSC_KEY`, a secret field). The key is opened here only to read the
 *   service's permissions catalogue (catalogue.ts) and never leaves the node in any other request.
 *
 *   WHICH SERVICE A CALL GOES TO. The node cannot read it from every address: under a public name
 *   (Central's MSC_CALLER_AUDIENCES, `https://prices.example=price-watch`) the path carries no
 *   service. So a call is matched to a link two ways: Central's own origin with the path
 *   `/s/<service>` or below it, or the origin the link names as the service's public address. A call
 *   that matches no link carries no roles.
 * @structure CentralOf · centralOf · callGoesTo · originOfAddress
 * @usage const c = await centralOf(deps, link, 'alice'); if (c && callGoesTo(link, c.origin, url)) …
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { decryptSecretFields, getExtSecretKeys } from '../../../extension/secrets.js';
import { getEncryptionKey } from '../../../encryption.js';
import type { MscServiceLink } from '../records.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface CentralOf {
  /** Central's origin, as the extension reaches it. */
  origin: string;
  /** The app's consumer key, when the extension's settings hold one. */
  key?: string;
}

/**
 * The origin of an address a person gave for a public name: https, or http to localhost, and no path
 * beyond `/`. Null for anything else.
 */
export function originOfAddress(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const u = new URL(address);
  const local = u.protocol === 'http:' && u.hostname.toLowerCase() === 'localhost';
  if (u.protocol !== 'https:' && !local) return null;
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash || u.username || u.password) return null;
  return u.origin;
}

/**
 * Central as the link's extension reaches it, or null when the extension is gone, belongs to someone
 * other than the app's owner (`ownerAccount`, a bare account name) or names no host.
 */
export async function centralOf(deps: Deps, link: Pick<MscServiceLink, 'extension'>, ownerAccount: string, withKey = false): Promise<CentralOf | null> {
  const ext = await deps.storage.getExtension(link.extension);
  if (!ext || ext.installedBy.toLowerCase() !== ownerAccount.toLowerCase()) return null;
  const cfg = withKey
    ? decryptSecretFields(ext.config, getExtSecretKeys(ext), getEncryptionKey(deps.config), { extension: ext.name })
    : (ext.config ?? {});
  const host = typeof cfg.MSC_HOST === 'string' ? cfg.MSC_HOST.trim() : '';
  if (!host || /[/?#@\s]/.test(host)) return null;
  const scheme = cfg.MSC_SCHEME === 'http' ? 'http' : 'https';
  const url = `${scheme}://${host}`;
  if (!URL.canParse(url)) return null;
  const key = withKey && typeof cfg.MSC_KEY === 'string' && cfg.MSC_KEY ? cfg.MSC_KEY : undefined;
  return { origin: new URL(url).origin, ...(key ? { key } : {}) };
}

/** Whether a call to `url` goes to the linked service: on Central's own origin under /s/<service>, or at its public address. */
export function callGoesTo(link: Pick<MscServiceLink, 'service' | 'address'>, centralOrigin: string | null, url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  if (link.address && originOfAddress(link.address) === u.origin) return true;
  if (!centralOrigin || u.origin !== centralOrigin) return false;
  const base = `/s/${link.service}`;
  return u.pathname === base || u.pathname.startsWith(`${base}/`);
}
