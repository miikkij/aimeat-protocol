export default async function (ctx, input) {
  // Take units off the shelf and hold them under an id, in ONE compare-and-swap. Stock and holds
  // live in the same record precisely so that the two halves cannot land separately: a decrement
  // that survived while its hold was lost would sell a unit nobody can claim.
  const caller = (ctx.caller && ctx.caller.gaii) || null;
  // `code` is the refusal for an app, which shows its own words for it (see admin.js).
  if (!caller) return { ok: false, code: 'NOT_SIGNED_IN', error: 'not authenticated' };

  const sku = String((input && input.sku) || '');
  const qty = Math.floor(Number((input && input.qty) || 1));
  const id = String((input && input.reservationId) || '');
  const asked = String((input && input.expiresAt) || '').trim();
  if (!sku) return { ok: false, code: 'SKU_REQUIRED', error: 'sku required' };
  if (!(qty >= 1)) return { ok: false, code: 'QTY_INVALID', error: 'qty must be at least 1' };
  if (!id) return { ok: false, code: 'RESERVATION_ID_REQUIRED', error: 'reservationId required — the caller generates it' };
  if (id.length > 100) return { ok: false, code: 'RESERVATION_ID_TOO_LONG', error: 'reservationId must be 100 characters or less' };
  if (!asked) return { ok: false, code: 'EXPIRY_REQUIRED', error: 'expiresAt required (ISO-8601 UTC)' };

  // A hold that never expires is a unit taken off the shelf for good, so the end is read as a time and
  // stored as one: only an ISO-8601 date is accepted, and one that names no zone is UTC.
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:\d{2})?)?$/i.exec(asked);
  const endAsked = iso ? Date.parse(iso[1] + 'T' + (iso[2] || '00:00') + (iso[3] || 'Z').toUpperCase()) : NaN;
  if (!Number.isFinite(endAsked)) return { ok: false, code: 'EXPIRY_INVALID', error: 'expiresAt must be an ISO-8601 time, for example 2026-01-31T12:00:00Z' };
  const now = Date.parse(ctx.now());
  // Refusing a past date keeps a caller from "reserving" something already released.
  if (endAsked <= now) return { ok: false, code: 'EXPIRY_PAST', error: 'expiresAt is already in the past' };

  // The shop's own limits (admin.js, configure): how long a hold lasts at most, and how many holds one
  // account has open at most. A longer time is cut, and the answer carries the real end.
  const shop = await ctx.memory.get('shop');
  const limits = (shop && shop.holds) || {};
  const maxMinutes = Number(limits.maxMinutes) >= 1 ? Number(limits.maxMinutes) : 60;
  const maxPerAccount = Number(limits.maxPerAccount) >= 1 ? Number(limits.maxPerAccount) : 20;
  const expiresAt = new Date(Math.min(endAsked, now + maxMinutes * 60000)).toISOString();
  // A person and their agents are one account: the part of the identity after the agent's name.
  const accountOf = function (gaii) { return String(gaii || '').split('#').pop(); };
  const account = accountOf(caller);

  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await ctx.memory.getVersioned('inventory');
    if (!read) return { ok: false, code: 'NOTHING_STOCKED', error: 'nothing is stocked yet' };
    const inv = read.value;
    const stock = Object.assign({}, inv.stock || {});
    const reservations = Object.assign({}, inv.reservations || {});

    // Idempotent: the same id twice is the same hold, not a second one. A retry after a dropped
    // response must not take a second unit.
    if (reservations[id]) {
      const same = { ok: true, reservationId: id, already: true, left: Number(stock[sku]) || 0 };
      if (accountOf(reservations[id].by) === account) same.expiresAt = reservations[id].expiresAt;
      return same;
    }

    // Counted against the record that is written below, so two requests at once cannot both be the last
    // one. A hold that has ended and waits for the sweep does not count.
    const open = Object.keys(reservations).filter(function (k) {
      const r = reservations[k] || {};
      return accountOf(r.by) === account && Date.parse(r.expiresAt) > now;
    }).length;
    if (open >= maxPerAccount) {
      return { ok: false, code: 'TOO_MANY_HOLDS', error: 'this account has ' + open + ' open holds and the shop allows ' + maxPerAccount + '. Release one, or wait until one ends', max: maxPerAccount };
    }

    const have = Number(stock[sku]) || 0;
    if (have < qty) return { ok: false, code: 'NOT_ENOUGH_LEFT', error: 'not enough left', left: have };

    stock[sku] = have - qty;
    reservations[id] = { sku: sku, qty: qty, expiresAt: expiresAt, by: caller, at: ctx.now() };

    // PRIVATE: this record names who holds what, and an ext namespace is world-readable by default.
    const wrote = await ctx.memory.set('inventory', {
      stock: stock, reservations: reservations,
    }, { ifVersion: read.version, visibility: 'private' });
    if (wrote.ok) {
      // The public shelf number, carrying counts and no identities. A display value: the binding
      // refusal happens above, against the private record, so a stale mirror cannot oversell.
      await ctx.memory.set('availability', { units: stock, updated: ctx.now() });
      return { ok: true, reservationId: id, left: stock[sku], expiresAt: expiresAt };
    }
    // Somebody else moved the inventory. Read it again and decide against what is really there.
  }
  return { ok: false, code: 'INVENTORY_BUSY', error: 'too much contention on the inventory — try again' };
}
