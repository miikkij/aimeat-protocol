/**
 * @file test/unit/anonymous-caller-refusals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The token POST /v1/auth/anonymous mints reads as kind 'agent', so a refusal that tested
 *   `kind === 'anonymous'` let it read and file the place's one build request, read the account trail
 *   and get a TURN relay credential. The caller object answers `anonymous` for it and for the
 *   injected identity, `kind` stays as it was (anonymous mode's own writes run as that agent), and the
 *   refusal sites ask the field. Usage cases: the owner and the owner's agent still pass each site.
 * @usage cd aimeat && pnpm exec vitest run test/unit/anonymous-caller-refusals.test.ts
 * @version-history
 *   2026-11-28 -- Initial (secaudit2026nov26).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { callerFromAuth, type CallerAuth } from '../../src/services/caller-context.js';
import { readOp, submitOp } from '../../src/services/builder/with-you.js';
import { readOwnTrail } from '../../src/services/activity/place-trail.js';
import { turnEntryFor } from '../../src/services/realtime/turn-credentials.js';

const NODE = 'unit-anon-caller';
const storage = new SqliteStorage(':memory:') as unknown as Storage;
const config = { ...loadConfig().config, nodeId: NODE };

const MINTED: CallerAuth = { sub: `shared#anonymous@${NODE}`, owner: 'anonymous', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const INJECTED: CallerAuth = { sub: `shared#anonymous@${NODE}`, owner: 'anonymous', roles: ['agent'], scopes: [], anonymous: true };
const OWNER: CallerAuth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const AGENT: CallerAuth = { sub: `helper#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const VISITOR: CallerAuth = { sub: 'anonymous@other-node', owner: 'anonymous@other-node', roles: ['federated'], scopes: [], federated: true };

const c = (a: CallerAuth) => callerFromAuth(a, NODE, storage);
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');

describe('the caller object names the anonymous principal', () => {
  it('the minted token and the injected identity are anonymous; kind is unchanged', () => {
    expect(c(MINTED).anonymous).toBe(true);
    expect(c(MINTED).kind).toBe('agent');
    expect(c(INJECTED).anonymous).toBe(true);
    expect(c(INJECTED).kind).toBe('anonymous');
    expect(c(OWNER).anonymous).toBe(false);
    expect(c(AGENT).anonymous).toBe(false);
    expect(c(VISITOR).anonymous).toBe(false);
  });
});

describe('refusal sites ask the field', () => {
  it('the build request: the minted token neither reads nor files it', async () => {
    expect(await codeOf(readOp({ storage, config }, c(MINTED)))).toBe('FORBIDDEN');
    expect(await codeOf(submitOp({ storage, config }, c(MINTED), { what: 'x', forWhom: 'x', use: 'x', readyWhen: 'x' }))).toBe('FORBIDDEN');
    // Designed use: the owner and the owner's agent read it.
    expect(await codeOf(readOp({ storage, config }, c(OWNER)))).toBe('ok');
    expect(await codeOf(readOp({ storage, config }, c(AGENT)))).toBe('ok');
  });

  it('the account trail: the minted token is refused, the owner reads', async () => {
    expect(await codeOf(readOwnTrail(storage, c(MINTED), {}, NODE))).toBe('FORBIDDEN');
    expect(await codeOf(readOwnTrail(storage, c(OWNER), {}, NODE))).toBe('ok');
  });

  it('a TURN relay entry: none for the minted token, one for the owner', () => {
    const settings = { turnServer: 'turn:relay.test:3478', turnSecret: 's'.repeat(32), turnTtlSeconds: 600 } as never;
    expect(turnEntryFor(settings, c(MINTED), Date.now())).toBeNull();
    expect(turnEntryFor(settings, c(OWNER), Date.now())).not.toBeNull();
  });
});
