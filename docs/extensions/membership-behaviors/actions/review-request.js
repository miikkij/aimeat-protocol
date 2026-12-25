export default async function(ctx, input) {
  if (!input.organismKey || typeof input.organismKey !== 'string') throw new Error('INVALID_INPUT: organismKey is required');
  if (!input.requestId || typeof input.requestId !== 'string') throw new Error('INVALID_INPUT: requestId is required');
  const organism = await ctx.memory.get(input.organismKey);
  if (!organism) throw new Error('ORGANISM_NOT_FOUND: Organism not found');

  // Check caller is admin or creator
  const membersKey = `${input.organismKey}.members`;
  const membersData = await ctx.memory.get(membersKey) || { members: [] };
  const callerMember = membersData.members.find(m => m.ghii === ctx.caller.gaii && m.status === 'active');

  const isCreator = organism.creator_ghii === ctx.caller.gaii;
  const isAdmin = callerMember && (callerMember.role === 'admin' || callerMember.role === 'creator');

  if (!isCreator && !isAdmin) {
    throw new Error('ROLE_DENIED: Only admins can review join requests');
  }

  // Validate decision
  if (!['approve', 'reject'].includes(input.decision)) {
    throw new Error('INVALID_INPUT: Decision must be "approve" or "reject"');
  }

  // Find the join request
  const requestsKey = `${input.organismKey}.join-requests`;
  const requestsData = await ctx.memory.get(requestsKey) || { requests: [] };
  const request = requestsData.requests.find(
    r => r.id === input.requestId && r.status === 'pending'
  );
  if (!request) {
    throw new Error('JOIN_REQUEST_NOT_FOUND: Pending join request not found');
  }

  // Update request status
  request.status = input.decision === 'approve' ? 'approved' : 'rejected';
  request.reviewedBy = ctx.caller.gaii;
  request.reviewedAt = new Date().toISOString();
  await ctx.memory.set(requestsKey, requestsData, { visibility: 'private' });

  // If approved, add as member
  if (input.decision === 'approve') {
    membersData.members.push({
      ghii: request.ghii,
      role: 'member',
      status: 'active',
      joinedAt: new Date().toISOString(),
      approvedBy: ctx.caller.gaii,
    });
    await ctx.memory.set(membersKey, membersData, { visibility: 'private' });
  }

  ctx.log.info('Join request reviewed', {
    organism: input.organismKey,
    requestId: input.requestId,
    decision: input.decision,
  });

  return { status: input.decision === 'approve' ? 'approved' : 'rejected', requestId: input.requestId };
}
