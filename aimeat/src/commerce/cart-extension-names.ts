/**
 * @file src/commerce/cart-extension-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The extension a checkout line names, as its stored name. A line of kind `ext-call` or
 *   `subscription` names an extension in `app`, and a page that opens the checkout writes the name the way
 *   its calls do. So a plain name is read for the app the request comes from, else for the buyer
 *   (services/component-address/app-name-context.ts), and the checkout keeps the stored name: the price, the
 *   gate that asks which app a plan serves, and the completion then all read one record.
 *   A name that reaches nothing stays as sent, and the resolver answers for it.
 * @structure extensionAsMeant · cartAsMeant
 * @usage const items = await cartAsMeant({ storage, config }, req, parsed.data.items);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (Jouni, 2026-12-25).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { findExtension } from '../services/component-address/address.js';
import { nameReaderOfRequest } from '../services/component-address/app-name-context.js';

interface Deps { storage: Storage; config: AimeatConfig }
type NamingRequest = Parameters<typeof nameReaderOfRequest>[1];

/** The line kinds whose `app` is an extension's name. */
const NAMES_AN_EXTENSION = new Set(['ext-call', 'subscription']);

/** The stored name of the extension `name` means in this request, or `name` itself when it reaches none. */
export async function extensionAsMeant(deps: Deps, req: NamingRequest, name: string): Promise<string> {
  return (await findExtension(deps.storage, name, await nameReaderOfRequest(deps, req, name)))?.name ?? name;
}

/** The lines with each extension's stored name in place of the name the request wrote. */
export async function cartAsMeant<T extends { kind?: string; app?: string }>(deps: Deps, req: NamingRequest, lines: T[]): Promise<T[]> {
  const out: T[] = [];
  for (const line of lines) {
    out.push(line.app && NAMES_AN_EXTENSION.has(line.kind ?? '') ? { ...line, app: await extensionAsMeant(deps, req, line.app) } : line);
  }
  return out;
}
