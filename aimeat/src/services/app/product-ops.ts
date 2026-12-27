/**
 * @file src/services/app/product-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four operations an app's owner runs on what the app sells once, with the caller
 *   as data, so the REST routes (routes/apps/products.ts) and the MCP tool aimeat_app_manage
 *   (products_get, products_set, purchases, sale_check) run one implementation:
 *
 *   - readProductsOp     what the app declares and whether its sale is open
 *   - setProductsOp      replace the products, open or close the sale; answers with the sale check
 *   - readSalesOp        the purchases made, in pages
 *   - readSaleCheckOp    the check before real money (services/app/internal/sale-readiness.ts)
 *
 *   Each is the owner's: the caller's account is the app's account (rosterContext), whichever of the
 *   owner's principals calls. A scope word is the surface's to check before this.
 * @structure shownProduct · readProductsOp · setProductsOp · readSalesOp · readSaleCheckOp
 * @usage answer(res, await setProductsOp(storage, config, req.auth!, { owner, filename }, req.body));
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { rosterContext, type RosterCaller } from '../app-rights/roster-context.js';
import { done, refuse, type AppOpOutcome } from '../app-record/op-outcome.js';
import { readAppProducts, writeAppProducts, type AppProduct } from '../app-record/products.js';
import { saleReadiness } from './internal/sale-readiness.js';
import { listProductPurchases } from '../../commerce/product-sale.js';

export interface AppRefIn { owner: string; filename: string }

/** A product as every surface shows it. */
export function shownProduct(p: AppProduct): Record<string, unknown> {
  return {
    id: p.id, title: p.title, ...(p.description ? { description: p.description } : {}),
    amount: p.amount, currency: p.currency, uses: p.uses, valid_days: p.validDays ?? null,
  };
}

/** The app, for its owner, or the refusal. */
async function own(storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRefIn, what: string) {
  const c = await rosterContext(storage, config, caller, ref.owner, ref.filename);
  if (!c.ok) return c;
  if (!c.isOwner) return refuse(403, 'FORBIDDEN', `Only the app's owner ${what}.`);
  return c;
}

export async function readProductsOp(storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRefIn): Promise<AppOpOutcome> {
  const c = await own(storage, config, caller, ref, 'reads its products this way; anyone reads GET /v1/apps/{owner}/{filename}/products');
  if (!c.ok) return c;
  const declared = await readAppProducts(storage, c.appId);
  return done({ app: c.appId, open: !!declared?.open, products: (declared?.products ?? []).map(shownProduct), updated_at: declared?.updatedAt ?? null });
}

export async function setProductsOp(storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRefIn, body: unknown): Promise<AppOpOutcome> {
  const c = await own(storage, config, caller, ref, 'declares its products');
  if (!c.ok) return c;
  const b = (body ?? {}) as { products?: unknown; open?: unknown };
  const out = await writeAppProducts(storage, { appId: c.appId, products: b.products, open: b.open, by: c.callerGaii });
  if ('refused' in out) return refuse(400, 'INVALID_INPUT', out.refused);
  // The write answers with the check, so what a sale still lacks is said in the same answer.
  return done({
    app: c.appId, open: out.products.open, products: out.products.products.map(shownProduct),
    sale_check: await saleReadiness(storage, config, c.appId),
  });
}

export async function readSalesOp(
  storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRefIn, query: { limit?: unknown; offset?: unknown; status?: unknown },
): Promise<AppOpOutcome> {
  const c = await own(storage, config, caller, ref, 'reads its sales');
  if (!c.ok) return c;
  const num = (v: unknown): number | undefined => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : NaN;
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  const status = typeof query.status === 'string' && ['open', 'paid', 'refunded'].includes(query.status) ? query.status : undefined;
  const limit = num(query.limit);
  const offset = num(query.offset);
  return done(await listProductPurchases(storage, config, c.appId, {
    ...(limit !== undefined ? { limit } : {}), ...(offset !== undefined ? { offset } : {}), ...(status ? { status } : {}),
  }) as unknown as Record<string, unknown>);
}

export async function readSaleCheckOp(storage: Storage, config: AimeatConfig, caller: RosterCaller, ref: AppRefIn): Promise<AppOpOutcome> {
  const c = await own(storage, config, caller, ref, 'reads its sale check');
  if (!c.ok) return c;
  return done(await saleReadiness(storage, config, c.appId) as unknown as Record<string, unknown>);
}
