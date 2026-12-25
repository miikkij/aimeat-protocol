export default async function(ctx, input) {
  if (!input.purchaseId) throw new Error('INVALID_INPUT: purchaseId is required');

  const purchase = await ctx.memory.get('purchase.' + input.purchaseId);
  if (!purchase) throw new Error('PURCHASE_NOT_FOUND: Purchase not found');
  if (purchase.buyer !== ctx.caller.gaii) throw new Error('PURCHASE_NOT_YOURS: Only the buyer can rate');
  // Before the status: a rated purchase is `completed`, so the status check would answer first.
  if (purchase.rated) throw new Error('ALREADY_RATED: Already rated');
  if (purchase.status !== 'delivered') throw new Error('STATE_CONFLICT: Can only rate delivered purchases');

  // Validate score
  if (!input.score || input.score < 1 || input.score > 5) {
    throw new Error('INVALID_INPUT: Score must be between 1 and 5');
  }

  // Store rating
  await ctx.memory.set('rating.' + input.purchaseId, {
    purchaseId: input.purchaseId,
    buyer: ctx.caller.gaii,
    seller: purchase.seller,
    score: input.score,
    comment: input.comment || '',
    ratedAt: new Date().toISOString(),
  });

  // Mark purchase as completed
  purchase.status = 'completed';
  purchase.rated = true;
  await ctx.memory.set('purchase.' + input.purchaseId, purchase, { visibility: 'private' });

  ctx.log.info('Purchase rated', { purchaseId: input.purchaseId, score: input.score });

  return { rated: true };
}
