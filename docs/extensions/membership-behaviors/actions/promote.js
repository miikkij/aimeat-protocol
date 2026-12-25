export default async function(ctx, input) {
  if (!input.organismKey || typeof input.organismKey !== 'string') throw new Error('INVALID_INPUT: organismKey is required');
  if (!input.memberGhii || typeof input.memberGhii !== 'string') throw new Error('INVALID_INPUT: memberGhii is required');
  const organism = await ctx.memory.get(input.organismKey);
  if (!organism) throw new Error('ORGANISM_NOT_FOUND: Organism not found');

  // Check caller is admin or creator
  const membersKey = `${input.organismKey}.members`;
  const membersData = await ctx.memory.get(membersKey) || { members: [] };
  const callerMember = membersData.members.find(m => m.ghii === ctx.caller.gaii && m.status === 'active');

  const isCreator = organism.creator_ghii === ctx.caller.gaii;
  const isAdmin = callerMember && (callerMember.role === 'admin' || callerMember.role === 'creator');

  if (!isCreator && !isAdmin) {
    throw new Error('ROLE_DENIED: Only admins can change member roles');
  }

  // Validate role
  if (!['member', 'admin'].includes(input.role)) {
    throw new Error('INVALID_INPUT: Role must be "member" or "admin"');
  }

  // Find the target member
  const targetMember = membersData.members.find(
    m => m.ghii === input.memberGhii && m.status === 'active'
  );
  if (!targetMember) {
    throw new Error('MEMBER_NOT_FOUND: Member not found');
  }

  // Cannot demote the creator
  if (organism.creator_ghii === input.memberGhii && input.role !== 'admin') {
    throw new Error('CREATOR_CONFLICT: Cannot demote the creator');
  }

  targetMember.role = input.role;
  targetMember.promotedAt = new Date().toISOString();
  targetMember.promotedBy = ctx.caller.gaii;
  await ctx.memory.set(membersKey, membersData, { visibility: 'private' });

  ctx.log.info('Member role changed', {
    organism: input.organismKey,
    member: input.memberGhii,
    newRole: input.role,
  });

  return { status: 'promoted', member: input.memberGhii, role: input.role };
}
