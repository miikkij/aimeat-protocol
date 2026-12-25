/**
 * @file test/unit/email-page-verified-aliases.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Email page names the addresses a connected Gmail may send as. It read Google's own
 *   list, which holds the aliases nobody has verified yet, and a send from one of those is refused.
 * @usage pnpm exec vitest run test/unit/email-page-verified-aliases.test.ts
 * @version-history
 *   2026-12-25 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('/js/api.js', () => ({ apiGet: vi.fn(), apiPost, apiPatch: vi.fn(), apiDelete: vi.fn() }));
vi.mock('/js/swallowed.js', () => ({ swallowed: vi.fn() }));

// @ts-expect-error a browser module under public/ with no declaration file
const { sendAsAliases } = await import('../../public/js/services/email.js') as { sendAsAliases: (id: string) => Promise<string[]> };

describe('sendAsAliases of the Email page', () => {
  it('answers the verified addresses, and not the unverified alias beside them', async () => {
    apiPost.mockResolvedValue({ ok: true, data: {
      data: { sendAs: [{ sendAsEmail: 'alice@example.test' }, { sendAsEmail: 'pending@example.test', verificationStatus: 'pending' }] },
      addresses: ['alice@example.test'], primary: 'alice@example.test',
    } });
    expect(await sendAsAliases('c1')).toEqual(['alice@example.test']);
    expect(apiPost).toHaveBeenCalledWith('/v1/connections/c1/read/sendAs', {});
  });

  it('answers nothing when the read is refused', async () => {
    apiPost.mockRejectedValue(new Error('NO_ALIAS_SOURCE'));
    expect(await sendAsAliases('c1')).toEqual([]);
  });
});
