export default async function(ctx, input) {
  if (!input.organismKey || typeof input.organismKey !== 'string') throw new Error('INVALID_INPUT: organismKey is required');
  const organism = await ctx.memory.get(input.organismKey);
  if (!organism) throw new Error('ORGANISM_NOT_FOUND: Organism not found');

  const callerGhii = ctx.caller.gaii;

  // Cannot leave if you're the creator (must transfer ownership first)
  if (organism.creator_ghii === callerGhii) {
    throw new Error('CREATOR_CONFLICT: Creator cannot leave. Transfer ownership first.');
  }

  const membersKey = `${input.organismKey}.members`;
  const membersData = await ctx.memory.get(membersKey) || { members: [] };
  const memberIndex = membersData.members.findIndex(
    m => m.ghii === callerGhii && m.status === 'active'
  );

  if (memberIndex === -1) {
    throw new Error('MEMBER_NOT_FOUND: Not a member of this organism');
  }

  // Remove the member
  membersData.members.splice(memberIndex, 1);
  await ctx.memory.set(membersKey, membersData, { visibility: 'private' });

  ctx.log.info('Member left', { organism: input.organismKey, member: callerGhii });
  return { status: 'left' };
}
