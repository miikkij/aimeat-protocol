/**
 * @file test/unit/invite-email-dry-run-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_organism_invite_email on the CLI dispatch (tool-dispatch/tool-call-defs-organism-owners.ts)
 *   never turns a preview into a send: a dry_run given as the text "true" is read as true, and a
 *   dry_run of the wrong type is refused (INVALID_INPUT), as the node MCP tool's schema refuses it
 *   (tool-call-helpers.ts, 2026-12-14: a given value of the wrong type is refused, never read as left out).
 * @usage cd aimeat && pnpm exec vitest run test/unit/invite-email-dry-run-dispatch.test.ts
 * @version-history
 *   2026-12-15 — Initial (change-prover run on the email invitation preview).
 */
import { describe, it, expect } from 'vitest';
import { organismOwnerCliTools } from '../../src/tool-dispatch/tool-call-defs-organism-owners.js';

type Sent = { method: string; path: string; body?: unknown };

async function send(input: Record<string, unknown>): Promise<Sent[]> {
  const sent: Sent[] = [];
  const at = (method: string) => async (path: string, body?: unknown) => { sent.push({ method, path, ...(body !== undefined ? { body } : {}) }); return { ok: true }; };
  const client = { get: at('GET'), post: at('POST'), put: at('PUT'), delete: at('DELETE'), patch: at('PATCH') };
  const tool = organismOwnerCliTools.find(t => t.name === 'aimeat_organism_invite_email')!;
  await tool.handler({ client } as never, input as never);
  return sent;
}

describe('aimeat_organism_invite_email dry_run on the CLI dispatch', () => {
  it('forwards dry_run true', async () => {
    expect(await send({ organism_id: 'org-1', email: 'new@example.fi', dry_run: true }))
      .toEqual([{ method: 'POST', path: '/v1/organisms/org-1/invitations/email', body: { email: 'new@example.fi', dry_run: true } }]);
  });

  it('reads dry_run "true" as a preview, never as a send', async () => {
    expect(await send({ organism_id: 'org-1', email: 'new@example.fi', dry_run: 'true' }))
      .toEqual([{ method: 'POST', path: '/v1/organisms/org-1/invitations/email', body: { email: 'new@example.fi', dry_run: true } }]);
  });

  it('refuses a dry_run of the wrong type instead of sending', async () => {
    await expect(send({ organism_id: 'org-1', email: 'new@example.fi', dry_run: 'yes' })).rejects.toThrow(/INVALID_INPUT/);
  });
});
