export default async function(ctx, input) {
  if (!input.purchaseId) throw new Error('INVALID_INPUT: purchaseId is required');

  const purchase = await ctx.memory.get('purchase.' + input.purchaseId);
  if (!purchase) throw new Error('PURCHASE_NOT_FOUND: Purchase not found');
  if (purchase.seller !== ctx.caller.gaii) throw new Error('PURCHASE_NOT_YOURS: Only the seller can confirm delivery');
  if (purchase.status !== 'agreed') throw new Error('STATE_CONFLICT: Purchase is not in deliverable state');

  // Mark as delivered
  purchase.status = 'delivered';
  purchase.deliveredAt = new Date().toISOString();
  await ctx.memory.set('purchase.' + input.purchaseId, purchase, { visibility: 'private' });

  ctx.log.info('Delivery confirmed', { purchaseId: input.purchaseId, seller: ctx.caller.gaii });

  return { status: 'delivered' };
}
