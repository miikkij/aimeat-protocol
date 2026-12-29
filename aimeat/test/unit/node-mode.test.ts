/**
 * @file test/unit/node-mode.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's mode (src/config/node-mode.ts): every default of `consumer` reaches the running
 *   configuration, a value the operator set wins one setting at a time, a value the node does not accept falls
 *   to the mode's default and not to the open one, `standard` changes nothing, a mode's default is told as the
 *   mode's and is never read back as the operator's, and a setting that contradicts the mode is named.
 * @usage pnpm exec vitest run test/unit/node-mode.test.ts
 * @version-history
 *   2026-12-30 — The consumer mode lets a computer connect.
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 4).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { NODE_MODE_DEFAULTS, nodeModeConflicts, nodeModeVariables } from '../../src/config/node-mode.js';
import { ConfigStartError } from '../../src/config/start-check.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';

const consumer = NODE_MODE_DEFAULTS.consumer;
let saved: NodeJS.ProcessEnv;
beforeEach(() => {
    saved = { ...process.env };
    for (const d of consumer) delete process.env[d.variable];
    delete process.env.AIMEAT_NODE_MODE;
    delete process.env.AIMEAT_CONTENT_ACCESS;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
    vi.restoreAllMocks();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
});
const running = (env: Record<string, string> = {}) => {
    Object.assign(process.env, env);
    return loadConfig().config as unknown as Record<string, unknown> & { nodeMode: 'standard' | 'consumer' };
};

describe('the consumer mode', () => {
    it.each(consumer.map(d => [d.variable, d] as const))('%s has a schema row on the key it names, and its default reaches the configuration', (_v, d) => {
        const row = CONFIG_FIELDS.find(f => f.envVar === d.variable);
        expect(row?.key).toBe(d.key);
        expect(running({ AIMEAT_NODE_MODE: 'consumer' })[d.key]).toBe(d.value);
    });

    it('gives no setting the value it has anyway, except the ones that keep the promise if a default moves', () => {
        const standard = running();
        const same = consumer.filter(d => standard[d.key] === d.value).map(d => d.variable);
        expect(same).toEqual(['AIMEAT_MEMBERS_SEE_EACH_OTHER', 'AIMEAT_CONTENT_RISK', 'AIMEAT_METRICS_ACCESS']);
    });

    it('lets a customer\'s computer connect, and names a setting that stops it', () => {
        expect(running({ AIMEAT_NODE_MODE: 'consumer' }).connectTunnelEnabled).toBe(true);
        expect(nodeModeConflicts(running({ AIMEAT_NODE_MODE: 'consumer', AIMEAT_CONNECT_TUNNEL_ENABLED: 'false' })).join()).toContain('AIMEAT_CONNECT_TUNNEL_ENABLED');
    });

    it('names no conflict on its own defaults', () => {
        expect(nodeModeConflicts(running({ AIMEAT_NODE_MODE: 'consumer' }))).toEqual([]);
    });
});

describe('a mode only changes defaults', () => {
    it('lets a value the operator set win, for that setting alone, and names what it takes away', () => {
        const config = running({ AIMEAT_NODE_MODE: 'consumer', AIMEAT_DEFAULT_BOARD_VISIBILITY: 'public' });
        expect(config.defaultBoardVisibility).toBe('public');
        expect(config.defaultOrganismVisibility).toBe('private');
        const conflicts = nodeModeConflicts(config);
        expect(conflicts).toHaveLength(1);
        expect(conflicts[0]).toContain('AIMEAT_DEFAULT_BOARD_VISIBILITY');
    });

    it('runs the mode\'s default for a value the node does not accept', () => {
        expect(running({ AIMEAT_NODE_MODE: 'consumer', AIMEAT_DEFAULT_BOARD_VISIBILITY: 'pubic' }).defaultBoardVisibility).toBe('private');
    });

    it('changes nothing on a standard node, which is the default', () => {
        const bare = running();
        expect(bare.nodeMode).toBe('standard');
        expect(nodeModeVariables()).toEqual([]);
        expect(bare).toMatchObject({ registrationMode: 'open', protectAccountNames: false, presenceDefault: 'everyone', realtimeRoomDefault: 'public', appDefaultAccess: 'anyone' });
        expect(nodeModeConflicts(bare)).toEqual([]);
    });

    it('does not read its own defaults back as settings when the configuration is loaded again', () => {
        running({ AIMEAT_NODE_MODE: 'consumer' });
        expect(process.env.AIMEAT_DEFAULT_BOARD_VISIBILITY).toBe('private');
        delete process.env.AIMEAT_NODE_MODE;
        const again = running();
        expect(again.defaultBoardVisibility).toBe('public');
        expect(process.env.AIMEAT_DEFAULT_BOARD_VISIBILITY).toBeUndefined();
    });

    it('refuses the start on a mode the node does not know', () => {
        process.env.AIMEAT_NODE_MODE = 'consumers';
        expect(() => loadConfig()).toThrow(ConfigStartError);
    });

    it('names two modes at once: a consumer node that shows nothing to the internet', () => {
        expect(nodeModeConflicts(running({ AIMEAT_NODE_MODE: 'consumer', AIMEAT_CONTENT_ACCESS: 'signed-in' })).join()).toContain('AIMEAT_CONTENT_ACCESS');
    });
});

describe('where a value came from', () => {
    it('tells a mode\'s default as the mode\'s, also after a value in the database is reset', () => {
        const provenance = new ConfigProvenance();
        provenance.markMode(['visibility.board_default']);
        expect(provenance.getSource('visibility.board_default')).toBe('mode');
        provenance.markDatabase(['visibility.board_default']);
        provenance.revertToBelow('visibility.board_default', true);
        expect(provenance.getSource('visibility.board_default')).toBe('mode');
    });
});
