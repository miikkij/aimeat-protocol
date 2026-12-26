export default async function (ctx, input) {
  // Put a hold's units back on the shelf. The account that took the hold may release it (a person and
  // their agents are one account, as reserve.js counts them), and so may the shop owner. Nobody else
  // may, or one buyer could free another buyer's basket.
  const caller = (ctx.caller && ctx.caller.gaii) || null;
  // `code` is the refusal for an app, which shows its own words for it (see admin.js).
  if (!caller) return { ok: false, code: 'NOT_SIGNED_IN', error: 'not authenticated' };

  const id = String((input && input.reservationId) || '');
  if (!id) return { ok: false, code: 'RESERVATION_ID_REQUIRED', error: 'reservationId required' };

  // The owner comes from the extension's own record, not from a record a caller could have written.
  const isOwner = !!(ctx.extension && ctx.extension.owner)
    && (ctx.caller && ctx.caller.owner) === ctx.extension.owner;

  const accountOf = function (gaii) { return String(gaii || '').split('#').pop(); };

  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await ctx.memory.getVersioned('inventory');
    if (!read) return { ok: false, code: 'NO_INVENTORY', error: 'no inventory' };
    const inv = read.value;
    const reservations = Object.assign({}, inv.reservations || {});
    const held = reservations[id];
    // Already gone: released, committed or swept. Answering ok keeps a retry from reading as a
    // failure the caller has to handle.
    if (!held) return { ok: true, released: id, already: true };
    if (!isOwner && accountOf(held.by) !== accountOf(caller)) return { ok: false, code: 'HOLD_NOT_YOURS', error: 'that hold is not yours' };

    const stock = Object.assign({}, inv.stock || {});
    stock[held.sku] = (Number(stock[held.sku]) || 0) + (Number(held.qty) || 0);
    delete reservations[id];

    const wrote = await ctx.memory.set('inventory', {
      stock: stock, reservations: reservations,
    }, { ifVersion: read.version, visibility: 'private' });
    if (wrote.ok) {
      await ctx.memory.set('availability', { units: stock, updated: ctx.now() });
      return { ok: true, released: id, left: stock[held.sku] };
    }
  }
  return { ok: false, code: 'INVENTORY_BUSY', error: 'too much contention on the inventory — try again' };
}
