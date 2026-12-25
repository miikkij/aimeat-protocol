/**
 * @file test/unit/service-summary-form.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The headers of the service summary request this node sends a peer
 *   (serviceSummaryRequestHeaders): signed and naming the peer it is for, whatever version the peer
 *   reported, and no request at all from a node that has no signing key.
 * @version-history
 *   2026-12-25 — The unsigned form and its window are gone from the source, and their cases with them.
 *   2026-10-19 — The window ends at 4.2.0, so the 4.1.x line carries it; 4.1.1 is inside it.
 *   2026-10-19 — The header test reads this node's own version: from 4.0.5 an old peer gets the signed form (node 4.1.0 turned it red).
 *   2026-10-16 — unsignedServiceSummaryAccepted: the receiving side of the window; and the signed form on request.
 *   2026-10-16 — Initial (decision 2026-10-16, the signed service summary compatibility window).
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { serviceSummaryRequestHeaders } from '../../src/services/federation.js';
import type { AimeatConfig } from '../../src/config.js';

describe('serviceSummaryRequestHeaders', () => {
    const config = { nodeId: 'aimeat-unit-a' } as AimeatConfig;

    it.each([
        ['aimeat-old', '4.0.2'], ['aimeat-unknown', null], ['aimeat-new', '4.0.3'],
    ])('carries the signature and the audience for %s (version %s)', async (nodeId, softwareVersion) => {
        const key = await generateKeyPair();
        const peer = { nodeId, softwareVersion };
        const h = await serviceSummaryRequestHeaders(config, peer, key);
        expect(h['x-source-node']).toBe('aimeat-unit-a');
        expect(typeof h['x-signature']).toBe('string');
        expect(typeof h['x-timestamp']).toBe('string');
        expect(h['x-audience']).toBe(nodeId);
        expect(typeof h['x-audience-signature']).toBe('string');
    });

    it('a node without a key cannot send one', async () => {
        await expect(serviceSummaryRequestHeaders(config, { nodeId: 'aimeat-old' }, null))
            .rejects.toThrow('This node has no signing key');
    });
});
