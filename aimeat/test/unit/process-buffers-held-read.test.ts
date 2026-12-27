/**
 * @file test/unit/process-buffers-held-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's start (server-bootstrap/process-buffers.ts) loads services/content/risk-read.ts,
 *   which gives the write paths the question whether an item is held from its writer. While that question
 *   is not set, risk-echo.ts stores a held item that comes back without its words over the original, and
 *   says nothing. No write path imports risk-read.ts, so the start must load it. Today it does so twice:
 *   by its own import, and through permission-ask-notice.ts and dm-reach.ts. This test is red when
 *   neither is left; it stays green when one is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/process-buffers-held-read.test.ts
 * @version-history
 *   2026-12-26 — Initial (the import cycle that had loaded it before is gone).
 */
import { describe, expect, it, vi } from 'vitest';

// A plain list, not vi.fn(): the call is made while the module loads, and a mock's calls are cleared before the test.
const given = vi.hoisted((): unknown[] => []);
vi.mock('../../src/services/content-risk/risk-echo.js', async (original) => ({
  ...await original<typeof import('../../src/services/content-risk/risk-echo.js')>(),
  setHeldFromWriter: (ask: unknown) => { given.push(ask); },
}));

import '../../src/server-bootstrap/process-buffers.js';

describe('the start of the node', () => {
  it('gives the write paths the question whether an item is held from its writer', () => {
    expect(given).toEqual([expect.any(Function)]);
  });
});
