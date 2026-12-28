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
 *   v1.1.0 — 2026-12-28 — A line says that its extension was read (`storedExtension`), and the resolver takes
 *     that record (security review portions 85 and 86, F-1).
 *   v1.0.0 — 2026-12-25 — Initial (Jouni, 2026-12-25).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { findExtension } from '../services/component-address/address.js';
import { nameReaderOfRequest } from '../services/component-address/app-name-context.js';
import { namesAnExtension, type SellableRef } from './sellable-resolvers.js';

interface Deps { storage: Storage; config: AimeatConfig }
type NamingRequest = Parameters<typeof nameReaderOfRequest>[1];

/** The stored name of the extension `name` means in this request, or null when it reaches none. */
async function storedNameOf(deps: Deps, req: NamingRequest, name: string): Promise<string | null> {
  return (await findExtension(deps.storage, name, await nameReaderOfRequest(deps, req, name)))?.name ?? null;
}

/** The stored name of the extension `name` means in this request, or `name` itself when it reaches none. */
export async function extensionAsMeant(deps: Deps, req: NamingRequest, name: string): Promise<string> {
  return await storedNameOf(deps, req, name) ?? name;
}

/**
 * The lines with each extension's stored name in place of the name the request wrote. `storedExtension`
 * says that the name was read, so the resolver takes that record: a plain stored name read once more for
 * the buyer was the buyer's own extension of that name where they have one.
 */
export async function cartAsMeant<T extends { kind?: string; app?: string }>(
  deps: Deps, req: NamingRequest, lines: T[],
): Promise<Array<T & Pick<SellableRef, 'storedExtension'>>> {
  const out: Array<T & Pick<SellableRef, 'storedExtension'>> = [];
  for (const line of lines) {
    const stored = line.app && namesAnExtension(line.kind) ? await storedNameOf(deps, req, line.app) : null;
    out.push(stored ? { ...line, app: stored, storedExtension: stored } : line);
  }
  return out;
}
