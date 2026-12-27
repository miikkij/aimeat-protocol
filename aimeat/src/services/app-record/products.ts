/**
 * @file src/services/app-record/products.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The products an app sells once, to a buyer who needs no account: one record per app
 *   naming each product, its price, how many things one payment covers and how long the right
 *   lasts. commerce/product-sale.ts sells from it.
 *
 *   WHY. An app could sell a role (a membership, commerce/membership-sale.ts) or a plan of its
 *   extension (commerce/subscriptions.ts). It could not sell one thing once: a greeting, a card, an
 *   unlocked level. The first app that needed it built its own payment check in an extension, with a
 *   payment link whose return address could not be the app, a signing key in the extension's config
 *   and a test that accepted the owner's own demo signature on the live address (the developer's
 *   decision, 2026-12-01).
 *
 *   THE RECORD. Platform namespace `app-product`, key `appprod.<app key segment>`, private. It is
 *   the app author's record (readAuthorAppRecord), so a record an earlier holder of the account name
 *   wrote is not read. `open` says whether the products are for sale: an app is published with its
 *   products declared and sells nothing until its owner opens the sale.
 *
 *   LIFECYCLE. Replaced whole by each write; deleted with the app (deleteAppProducts) and with the
 *   author's account (eraseAppProductsOf).
 * @structure NS_PRODUCT · appProductsKey · AppProduct · AppProducts · readAppProducts · writeAppProducts ·
 *   deleteAppProducts · eraseAppProductsOf · listProductAppsOf
 * @usage
 *   const out = await writeAppProducts(storage, { appId: 'alice/cards.html', by: 'alice@node',
 *     products: [{ id: 'card', title: 'Christmas card', amount: 5_000_000, currency: 'EUR' }], open: false });
 *   if ('refused' in out) return refuse(400, 'INVALID_INPUT', out.refused);
 * @version-history
 *   2026-12-13 — appProductRecordsOf: what eraseAppProductsOf deletes, for the account's data export.
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { MONEY_CURRENCIES } from '../../commerce/money.js';
import { appKeySegment, equalAppId, readAuthorAppRecord, eraseAppRecordsOfAuthor, appRecordsOfAuthor } from './record-keys.js';

export const NS_PRODUCT = 'app-product';
const PREFIX = 'appprod.';
export const APP_PRODUCTS_SPEC = 'aimeat.app-products/v1';

/** How many products one app declares. A catalogue larger than this is a shop, which the checkout's offers serve. */
export const MAX_PRODUCTS = 50;
/** How many things one payment may cover (a pack). */
export const MAX_USES = 1000;
const PRODUCT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export interface AppProduct {
  /** The name the app buys by: lower-case letters, digits, `-` and `_`. */
  id: string;
  /** What the buyer reads on the card page. */
  title: string;
  description?: string;
  /** The price in 6-decimal micro-units (5 EUR = 5000000). */
  amount: number;
  currency: string;
  /** How many things one payment covers: 1, or more for a pack. */
  uses: number;
  /** How many days the right lasts after the payment. Absent: until the app or the purchase is removed. */
  validDays?: number;
}

export interface AppProducts {
  spec: typeof APP_PRODUCTS_SPEC;
  appId: string;
  /** Whether the products are for sale now. */
  open: boolean;
  products: AppProduct[];
  updatedAt: string;
  updatedBy: string;
}

/** The key of an app's products record (services/app/delete-sweep.ts removes it with the app). */
export const appProductsKey = (appId: string): string => `${PREFIX}${appKeySegment(appId)}`;
const keyOf = appProductsKey;

function parse(v: unknown, appId: string): AppProducts | null {
  const p = v as AppProducts | undefined;
  if (!p || p.spec !== APP_PRODUCTS_SPEC || !equalAppId(p.appId, appId) || !Array.isArray(p.products)) return null;
  return p;
}

/** The app's products, or null when it declares none. */
export async function readAppProducts(storage: Storage, appId: string): Promise<AppProducts | null> {
  const rec = await readAuthorAppRecord(storage, NS_PRODUCT, keyOf(appId), appId);
  return parse(rec?.value, appId);
}

/** One product as it is stored, or a sentence naming what is wrong with what was given. */
function cleanProduct(raw: unknown, at: number): AppProduct | string {
  const p = (raw ?? {}) as Record<string, unknown>;
  const where = `products[${at}]`;
  if (typeof p.id !== 'string' || !PRODUCT_ID_RE.test(p.id)) return `${where}.id must be 1 to 40 characters of a-z, 0-9, - and _, starting with a letter or a digit`;
  if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 120) return `${where}.title must be 1 to 120 characters: the buyer reads it on the card page`;
  if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 500)) return `${where}.description must be at most 500 characters`;
  if (typeof p.amount !== 'number' || !Number.isSafeInteger(p.amount) || p.amount <= 0) return `${where}.amount must be a whole number of micro-units above 0 (5 EUR is 5000000)`;
  const currency = typeof p.currency === 'string' ? p.currency.toUpperCase() : '';
  if (!(MONEY_CURRENCIES as readonly string[]).includes(currency)) return `${where}.currency must be one of ${MONEY_CURRENCIES.join(', ')}`;
  const uses = p.uses === undefined ? 1 : p.uses;
  if (typeof uses !== 'number' || !Number.isInteger(uses) || uses < 1 || uses > MAX_USES) return `${where}.uses must be a whole number from 1 to ${MAX_USES}`;
  const validDays = p.valid_days ?? p.validDays;
  if (validDays !== undefined && (typeof validDays !== 'number' || !Number.isInteger(validDays) || validDays < 1 || validDays > 36500)) return `${where}.valid_days must be a whole number of days from 1 to 36500`;
  const unknown = Object.keys(p).filter(k => !['id', 'title', 'description', 'amount', 'currency', 'uses', 'valid_days', 'validDays'].includes(k));
  if (unknown.length) return `${where} has no field ${unknown.join(', ')}; a product takes id, title, description, amount, currency, uses and valid_days`;
  return {
    id: p.id, title: p.title.trim(), amount: p.amount, currency, uses,
    ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.trim() } : {}),
    ...(typeof validDays === 'number' ? { validDays } : {}),
  };
}

/**
 * Replace the app's products. The caller has already decided that the principal may sell for this
 * app. Answers the record as written, or `refused` with every problem in one sentence, nothing written.
 */
export async function writeAppProducts(
  storage: Storage, input: { appId: string; products: unknown; open?: unknown; by: string },
): Promise<{ products: AppProducts } | { refused: string }> {
  if (!Array.isArray(input.products)) return { refused: 'products must be a list, e.g. [{ "id": "card", "title": "Christmas card", "amount": 5000000, "currency": "EUR" }]' };
  if (input.products.length > MAX_PRODUCTS) return { refused: `An app declares at most ${MAX_PRODUCTS} products` };
  if (input.open !== undefined && typeof input.open !== 'boolean') return { refused: 'open must be true or false' };
  const cleaned = input.products.map(cleanProduct);
  const problems = cleaned.filter((c): c is string => typeof c === 'string');
  const products = cleaned.filter((c): c is AppProduct => typeof c !== 'string');
  const seen = new Set<string>();
  for (const p of products) {
    if (seen.has(p.id)) problems.push(`the id "${p.id}" is given twice`);
    seen.add(p.id);
  }
  if (problems.length) return { refused: `${problems.join('. ')}. Nothing was changed.` };

  for (let attempt = 0; attempt < 20; attempt++) {
    const existing = await readAuthorAppRecord(storage, NS_PRODUCT, keyOf(input.appId), input.appId);
    const live = parse(existing?.value, input.appId);
    const now = new Date().toISOString();
    const value: AppProducts = {
      spec: APP_PRODUCTS_SPEC, appId: input.appId, products,
      // A write that does not name `open` keeps what the record says; a new record sells nothing yet.
      open: typeof input.open === 'boolean' ? input.open : (live?.open ?? false),
      updatedAt: now, updatedBy: input.by,
    };
    const record = {
      key: keyOf(input.appId), ownerGaii: NS_PRODUCT, value: value as unknown as Record<string, unknown>,
      visibility: 'private' as const, tags: ['app-product'], ttlHours: null,
      version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
    };
    const saved = existing ? await storage.setMemoryIfVersion(record, existing.version) : await storage.createMemoryIfAbsent(record);
    if (saved) return { products: value };
  }
  throw new Error('The app products changed repeatedly. Retry this write.');
}

/** Take the app's products away. Returns whether there were any. */
export async function deleteAppProducts(storage: Storage, appId: string): Promise<boolean> {
  const existing = await readAuthorAppRecord(storage, NS_PRODUCT, keyOf(appId), appId);
  if (!existing) return false;
  return storage.deleteMemory(NS_PRODUCT, existing.key);
}

/** Erase the products of every app `account` authored, for the account erasure. Returns how many went. */
export async function eraseAppProductsOf(storage: Storage, account: string): Promise<number> {
  return eraseAppRecordsOfAuthor(storage, NS_PRODUCT, PREFIX, account);
}

/** The records eraseAppProductsOf deletes, read by the same rule, for the account's data export. */
export async function appProductRecordsOf(storage: Storage, account: string): Promise<MemoryRecord[]> {
  return appRecordsOfAuthor(storage, NS_PRODUCT, PREFIX, account);
}

/** The app ids of `account` that declare products: where a refund looks for the purchase it names. */
export async function listProductAppsOf(storage: Storage, account: string): Promise<string[]> {
  const rows = await appRecordsOfAuthor(storage, NS_PRODUCT, PREFIX, account);
  return rows.map(r => String((r.value as { appId?: unknown } | null)?.appId ?? '')).filter(Boolean);
}
